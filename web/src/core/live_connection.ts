import { api } from './api.ts';
import { t } from '../i18n/i18n.ts';
import { delegationContextMessages, sessionContextMessages } from './live_messages.ts';

export type LiveReply = { id: string; chatId: string; sdp: string; expiresAt: number };
export type LiveEvent = { type?: string; turn?: { role?: string; transcript?: string }; item?: { id?: string; text?: string; content?: { text?: string }[] }; [key: string]: unknown };

// Longer than a provider takes to hang up, or to give up on it.
const LINGER_MS = 12_000;

/** Two soft rising notes, so a connected call can be told without looking at the screen. */
function chime(context: AudioContext) {
  const start = context.currentTime + 0.02;
  [[659.25, 0], [987.77, 0.12]].forEach(([freq, offset]) => {
    const osc = context.createOscillator(), gain = context.createGain();
    osc.type = 'sine'; osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start + offset);
    gain.gain.exponentialRampToValueAtTime(0.18, start + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.28);
    osc.connect(gain).connect(context.destination);
    osc.start(start + offset); osc.stop(start + offset + 0.3);
  });
}

export function createLiveConnection(onEvent: (event: LiveEvent) => void, onFailure: () => void) {
  let pc: RTCPeerConnection | null = null, stream: MediaStream | null = null, audio: HTMLAudioElement | null = null;
  let context: AudioContext | null = null, input: AnalyserNode | null = null, output: AnalyserNode | null = null;
  let channel: RTCDataChannel | null = null, callId: string | null = null, stopped = false;
  let linger: ReturnType<typeof setTimeout> | undefined;
  const abort = new AbortController();
  const sample = (analyser: AnalyserNode | null) => {
    if (!analyser) return 0;
    const samples = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(samples);
    let total = 0; for (const value of samples) total += value * value;
    return Math.min(1, Math.sqrt(total / samples.length) * 2);
  };
  function silence() {
    stream?.getTracks().forEach((track) => track.stop()); stream = null;
    if (audio) { audio.pause(); audio.srcObject = null; audio = null; }
    context?.close().catch(() => {}); context = null; input = null; output = null;
  }
  function cleanup() {
    clearTimeout(linger);
    silence();
    channel?.close(); channel = null;
    pc?.close(); pc = null;
  }
  function send(messages: object[]) {
    if (!channel || channel.readyState !== 'open') throw new Error(t('Voice connection is not ready.'));
    for (const message of messages) channel.send(JSON.stringify(message));
  }
  return {
    async start(chatId: string | null): Promise<LiveReply> {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error(t('Microphone access requires HTTPS or localhost.'));
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (stopped) { cleanup(); throw new DOMException('Stopped', 'AbortError'); }
        context = new AudioContext();
        // The permission prompt can outlast the click that would let it start.
        context.resume().catch(() => {});
        input = context.createAnalyser(); input.fftSize = 1024;
        context.createMediaStreamSource(stream).connect(input);
        pc = new RTCPeerConnection();
        for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
        pc.ontrack = (event) => {
          if (stopped || !context) return;
          const remote = event.streams[0] || new MediaStream([event.track]);
          audio = new Audio(); audio.autoplay = true; audio.srcObject = remote;
          audio.play().catch(() => {});
          output = context.createAnalyser(); output.fftSize = 1024;
          context.createMediaStreamSource(remote).connect(output);
        };
        pc.onconnectionstatechange = () => { if (!stopped && pc?.connectionState === 'failed') onFailure(); };
        channel = pc.createDataChannel('oai-events');
        channel.onopen = () => { if (!stopped && context) chime(context); };
        channel.onmessage = (event) => {
          try {
            const message = JSON.parse(String(event.data)) as LiveEvent;
            // A call being ended is only waited on to say it is closed.
            if (stopped) { if (message.type === 'session.closed') cleanup(); return; }
            onEvent(message);
          } catch { /* Ignore malformed provider events. */ }
        };
        const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
        await new Promise<void>((resolve) => {
          if (!pc || pc.iceGatheringState === 'complete') return resolve();
          const peer = pc;
          const done = () => { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange', change); resolve(); };
          const change = () => { if (peer.iceGatheringState === 'complete') done(); };
          const timer = setTimeout(done, 3000); peer.addEventListener('icegatheringstatechange', change);
        });
        if (stopped || !pc?.localDescription?.sdp) throw new DOMException('Stopped', 'AbortError');
        const result = await api.post<LiveReply>('/api/live', { chatId, sdp: pc.localDescription.sdp }, { signal: abort.signal });
        callId = result.id;
        if (stopped || !pc) { await api.del(`/api/live/${encodeURIComponent(result.id)}`).catch(() => {}); callId = null; throw new DOMException('Stopped', 'AbortError'); }
        await pc.setRemoteDescription({ type: 'answer', sdp: result.sdp });
        return result;
      } catch (error) { cleanup(); throw error; }
    },
    sendText(text: string) { send(sessionContextMessages(text)); },
    sendDelegation(id: string, text: string) { if (!stopped) send(delegationContextMessages(id, text)); },
    mute(muted: boolean) { for (const track of stream?.getAudioTracks() || []) track.enabled = !muted; },
    levels: () => ({ input: sample(input), output: sample(output) }),
    async stop(keepalive = false) {
      stopped = true; abort.abort();
      const id = callId;
      // A provider may be unable to hang up a call whose peer has already left. So the
      // mic and the sound stop now, and the peer goes once the provider says the call
      // is closed, or after a while if it never does.
      if (id && !keepalive && channel?.readyState === 'open') { silence(); linger = setTimeout(cleanup, LINGER_MS); }
      else cleanup();
      if (!id) return;
      if (keepalive) { callId = null; fetch(`/api/live/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true }).catch(() => {}); return; }
      try { await api.del(`/api/live/${encodeURIComponent(id)}`); }
      catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
      callId = null;
    }
  };
}
