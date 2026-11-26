import { diagnosticContext, httpReason, outageLogger, transportReason } from '../provider_diagnostics.ts';
import { IMAGE_SIZES, IMAGE_QUALITIES, IMAGE_BACKGROUNDS, IMAGE_DETAILS, IMAGE_FORMATS } from '../../shared/settings.ts';
import type { Config } from '../config/config.ts';
import type { Store } from '../store/index.ts';
import type { ToolArgs, ToolDef } from './types.ts';

const outage = outageLogger('image');
export const GENERATE_IMAGE = 'generate_image';
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const MAX_REFERENCES = 4;
const TIMEOUT_MS = 5 * 60 * 1000;

type ImageConfig = Pick<Config, 'imageModel' | 'imageBaseUrl' | 'imageApiKey' | 'imageSize' | 'imageQuality' | 'imageBackground' | 'imageDetail' | 'imageFormat'>;
type Image = { mime: string; data: string };

export function imageToolDef(): ToolDef {
  return {
    type: 'function',
    function: {
      name: GENERATE_IMAGE,
      description: 'Generate or edit an image and attach it to the conversation. When the user asks for an image to be generated, use this whatever it shows, diagrams included. It cannot make SVG: when they ask for SVG, or for a diagram or chart without asking for a generated image, draw it as an svg code fence in the reply instead. For an edit such as adding glasses to a cat, choose attached for the latest user message with images, or generated for the latest image generated in this chat. Use image_url only for a URL written by the user in this chat. References are sent to the image endpoint.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The image to generate.' },
          reference: { type: 'string', enum: ['none', 'attached', 'generated'], description: 'Image source: none (default), attached (latest user message with images), or generated (latest generated image).' },
          image_url: { type: 'string', description: 'Optional HTTP(S) image URL written by the user in this chat.' },
          size: { type: 'string', enum: [...IMAGE_SIZES] },
          quality: { type: 'string', enum: [...IMAGE_QUALITIES] },
          background: { type: 'string', enum: [...IMAGE_BACKGROUNDS] }
        },
        required: ['prompt']
      }
    }
  };
}

function choice(value: unknown, fallback: string, allowed: readonly string[], safeDefault: string): string {
  return typeof value === 'string' && allowed.includes(value) ? value : allowed.includes(fallback) ? fallback : safeDefault;
}

function imageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' && Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

async function readBounded(response: Response): Promise<Buffer> {
  const declared = response.headers.get('content-length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_RESPONSE_BYTES) throw new Error('Image response is too large.');
  if (!response.body) throw new Error('Image response was empty.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) throw new Error('Image response is too large.');
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

function decodeImage(body: Buffer): Image {
  let bytes = body;
  let mime = imageMime(bytes);
  if (!mime) {
    let parsed: unknown;
    try { parsed = JSON.parse(body.toString('utf8')); } catch { throw new Error('Image endpoint returned neither an image nor valid JSON.'); }
    const data = (parsed as { data?: { b64_json?: unknown }[] } | null)?.data;
    const encoded = Array.isArray(data) ? data[0]?.b64_json : null;
    if (typeof encoded !== 'string' || !encoded || encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      throw new Error('Image endpoint did not return valid base64 image data; image URLs are not fetched.');
    }
    bytes = Buffer.from(encoded, 'base64');
    mime = imageMime(bytes);
  }
  if (!mime) throw new Error('Image endpoint returned unsupported or invalid image bytes.');
  return { mime, data: bytes.toString('base64') };
}

/** The endpoint's contents and transport errors are never echoed: either may contain credentials. */
export async function callGenerateImage(args: ToolArgs, { config, attachImage, signal, store, chatId, userId, historyFromSeq }: {
  config: ImageConfig;
  attachImage?: ((image: Image) => void) | null;
  signal?: AbortSignal;
  store?: Store;
  chatId?: string;
  userId?: string | null;
  historyFromSeq?: number | null;
}): Promise<string> {
  if (typeof args.prompt !== 'string' || !args.prompt.trim()) return 'Image generation failed: a prompt is required.';
  if (!config.imageModel?.trim()) return 'Image generation failed: no image model is configured.';
  if (!attachImage) return 'Image generation failed: image attachments are unavailable for this run.';
  // Some models send every optional argument, blank or null when unused.
  const unused = (value: unknown) => value == null || (typeof value === 'string' && !value.trim());
  const reference = unused(args.reference) ? 'none' : args.reference;
  if (reference !== 'none' && reference !== 'attached' && reference !== 'generated') return 'Image generation failed: invalid reference selection.';
  const hasUrl = !unused(args.image_url);
  if (hasUrl && (typeof args.image_url !== 'string' || args.image_url.length > 8192)) return 'Image generation failed: image_url must be an HTTP(S) URL of at most 8192 characters.';
  if ((reference !== 'none' || hasUrl) && (!store || !chatId || userId === undefined)) return 'Image generation failed: reference access is unavailable for this run.';
  const references: string[] = [];
  if (reference !== 'none') {
    let images: unknown[] | null;
    try { images = store!.messages.imageReferences(chatId!, userId!, reference, historyFromSeq ?? 0); }
    catch { return 'Image generation failed: reference images exceed the 20 MiB total limit or could not be read.'; }
    if (!images?.length) return `Image generation failed: no ${reference} reference image was found in this chat.`;
    if (images.length > MAX_REFERENCES) return `Image generation failed: at most ${MAX_REFERENCES} reference images are allowed.`;
    let total = 0;
    for (const image of images) {
      if (!image || typeof image !== 'object') return 'Image generation failed: a stored reference image is invalid.';
      const { mime, data } = image as { mime?: unknown; data?: unknown };
      if (typeof mime !== 'string' || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime) || typeof data !== 'string' || !data || data.length % 4 !== 0) return 'Image generation failed: a stored reference image is invalid.';
      total += data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
      if (total > MAX_REFERENCE_BYTES) return 'Image generation failed: reference images exceed the 20 MiB total limit.';
      if (/[^A-Za-z0-9+/=]/.test(data) || /=/.test(data.slice(0, -2)) || (data.endsWith('=') && !/[A-Za-z0-9+/]={1,2}$/.test(data))) return 'Image generation failed: a stored reference image is invalid.';
      references.push(`data:${mime};base64,${data}`);
    }
  }
  if (hasUrl) {
    try {
      const parsed = new URL(args.image_url);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error();
    } catch { return 'Image generation failed: image_url must be an HTTP(S) URL without credentials.'; }
    if (!store!.messages.userMessageHasUrl(chatId!, userId!, args.image_url, historyFromSeq ?? 0)) return 'Image generation failed: image_url was not written by the user in this chat.';
    if (references.length >= MAX_REFERENCES) return `Image generation failed: at most ${MAX_REFERENCES} reference images are allowed.`;
    references.push(args.image_url);
  }
  const base = config.imageBaseUrl?.trim();
  const key = config.imageApiKey;
  let url: URL;
  try {
    url = new URL(`${base?.replace(/\/+$/, '')}/images/generations`);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
    url.searchParams.set('response_format', 'binary');
  } catch { return 'Image generation failed: the image endpoint URL is invalid.'; }

  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'image/*, application/json' };
    if (key) headers.Authorization = `Bearer ${key}`;
    const response = await fetch(url, {
      method: 'POST', headers, redirect: 'manual', signal: controller.signal,
      body: JSON.stringify({
        model: config.imageModel, prompt: args.prompt, n: 1,
        size: choice(args.size, config.imageSize, IMAGE_SIZES, 'auto'),
        quality: choice(args.quality, config.imageQuality, IMAGE_QUALITIES, 'auto'),
        background: choice(args.background, config.imageBackground, IMAGE_BACKGROUNDS, 'auto'),
        image_detail: choice(config.imageDetail, 'high', IMAGE_DETAILS, 'high'),
        output_format: choice(config.imageFormat, 'png', IMAGE_FORMATS, 'png'),
        ...(references.length === 1 ? { image: references[0] } : references.length > 1 ? { images: references } : {})
      })
    });
    if (!response.ok) {
      const reason = await httpReason(response, [key, args.prompt, ...references]);
      outage.failure(`Image provider failed; ${diagnosticContext(url, config.imageModel, [key])}: ${reason}`);
      if (response.status >= 300 && response.status < 400) return 'Image generation failed: endpoint redirects are not allowed.';
      return `Image generation failed: endpoint returned HTTP ${response.status}.`;
    }
    const image = decodeImage(await readBounded(response));
    if (controller.signal.aborted) throw new Error('aborted');
    outage.recovery();
    attachImage(image);
    return 'Image generated and attached to the conversation.';
  } catch (error) {
    const known = error instanceof Error && /^Image (response|endpoint)/.test(error.message) ? error.message : transportReason(error);
    if (!signal?.aborted || timedOut) outage.failure(`Image provider failed; ${diagnosticContext(url, config.imageModel, [key])}: ${timedOut ? 'timeout' : known}`);
    if (timedOut) return 'Image generation failed: the request timed out.';
    if (signal?.aborted) return 'Image generation cancelled.';
    if (error instanceof Error && ['Image response is too large.', 'Image response was empty.', 'Image endpoint returned neither an image nor valid JSON.', 'Image endpoint did not return valid base64 image data; image URLs are not fetched.', 'Image endpoint returned unsupported or invalid image bytes.'].includes(error.message)) return `Image generation failed: ${error.message}`;
    return 'Image generation failed: the image endpoint could not be reached or its response could not be read.';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
