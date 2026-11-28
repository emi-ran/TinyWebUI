import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { useLive } from '../web/src/stores/live.ts';
import { useChat } from '../web/src/stores/chat.ts';

test('voice delegations stream through chat, return results, and defer transcript saves past hangup', async () => {
  const sent = [], saves = [], streams = [];
  let channel;
  const track = { enabled: true, stop() {} };
  Object.assign(globalThis, {
    window: globalThis, document: { hidden: true }, isSecureContext: true,
    cancelAnimationFrame() {}, requestAnimationFrame: fn => setTimeout(fn, 0),
    AudioContext: class { resume() { return Promise.resolve(); } close() { return Promise.resolve(); } createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData() {} }; } createMediaStreamSource() { return { connect() {} }; } },
    RTCPeerConnection: class {
      iceGatheringState = 'complete'; localDescription = { sdp: 'v=0 offer' };
      addTrack() {} createOffer() { return Promise.resolve({}); } setLocalDescription() { return Promise.resolve(); }
      setRemoteDescription() { return Promise.resolve(); } close() {}
      createDataChannel() { channel = { readyState: 'open', send: data => sent.push(JSON.parse(data)), close() {} }; return channel; }
    }
  });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } } });
  globalThis.fetch = async (url, options = {}) => {
    if (url === '/api/live') return Response.json({ id: 'call', chatId: 'chat', sdp: 'v=0 answer', expiresAt: Date.now() / 1000 + 300 });
    if (String(url).endsWith('/live-delegation')) {
      if (JSON.parse(options.body).text === 'broken') return Response.json({ error: 'refused' }, { status: 409 });
      return new Response(new ReadableStream({ start(controller) { streams.push(controller); } }), { status: 200 });
    }
    if (String(url).endsWith('/live-transcript')) { saves.push(JSON.parse(options.body).text); return Response.json({ seq: saves.length }); }
    if (url === '/api/chats/chat') return Response.json({ id: 'chat', title: 'Chat', messages: [], queued: [], documents: [] });
    if (String(url).endsWith('/questions')) return Response.json({ seqs: [] });
    return Response.json({ chats: [], folders: [], projects: [] });
  };
  const wait = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(check()); };
  const event = value => channel.onmessage({ data: JSON.stringify(value) });
  const finish = (controller, answer) => {
    const enc = new TextEncoder();
    for (const value of [{ type: 'text', delta: answer }, { type: 'done' }]) controller.enqueue(enc.encode(`data: ${JSON.stringify(value)}\n\n`));
    controller.close();
  };
  setActivePinia(createPinia());
  const chat = useChat(); chat.model.chat.id = 'chat';
  const live = useLive(); await live.start('chat');
  event({ type: 'input_transcript.added', item: { text: 'first spoken line' } });
  event({ type: 'delegation.created', item: { id: 'one', content: [{ text: 'look up' }] } });
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(streams.length, 0);
  event({ type: 'turn.done', turn: { role: 'user', transcript: 'first spoken line' } });
  await wait(() => streams.length === 1);
  assert.deepEqual(saves, ['first spoken line']);
  event({ type: 'delegation.created', item: { id: 'failed', content: [{ text: 'broken' }] } });
  event({ type: 'delegation.created', item: { id: 'two', content: [{ text: 'another lookup' }] } });
  event({ type: 'turn.done', turn: { role: 'assistant', transcript: 'between requests' } });
  assert.equal(streams.length, 1);
  finish(streams[0], 'Result one');
  await wait(() => sent.some(message => message.delegation_item_id === 'one'));
  assert.equal(sent.find(message => message.delegation_item_id === 'one').content[0].text, 'Result one');
  await wait(() => sent.some(message => message.delegation_item_id === 'failed'));
  assert.match(sent.find(message => message.delegation_item_id === 'failed').content[0].text, /could not complete/i);
  await wait(() => streams.length === 2);
  assert.deepEqual(saves, ['first spoken line', 'between requests']);
  event({ type: 'turn.done', turn: { role: 'user', transcript: 'held one' } });
  event({ type: 'turn.done', turn: { role: 'assistant', transcript: 'held two' } });
  live.end();
  event({ type: 'session.closed' });
  assert.deepEqual(saves, ['first spoken line', 'between requests']);
  finish(streams[1], 'Result two');
  await wait(() => saves.length === 4);
  assert.deepEqual(saves, ['first spoken line', 'between requests', 'held one', 'held two']);
  assert.ok(!sent.some(message => message.delegation_item_id === 'two'));
});
