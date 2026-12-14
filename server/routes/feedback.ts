import { json, readJson } from '../http.ts';
import { FEATURE } from '../../shared/features.ts';
import { ownerOf } from '../store/scope.ts';
import type { FeedbackImage } from '../store/feedback.ts';
import type { Route, RouteDeps } from './types.ts';
import {
  FEEDBACK_DAILY_MAX, FEEDBACK_IMAGE_BYTES, FEEDBACK_IMAGE_TYPES, FEEDBACK_IMAGES_MAX, FEEDBACK_TEXT_MAX,
  type FeedbackKind, type FeedbackReply, type FeedbackUnreadReply
} from '../../shared/feedback.ts';

// The screenshots arrive base64 in the JSON body, a third larger than they are.
const BODY_MAX = Math.ceil(FEEDBACK_IMAGES_MAX * FEEDBACK_IMAGE_BYTES * 4 / 3) + 64 * 1024;

/** The type the bytes themselves say they are; the sender's word is not taken. */
function sniff(bytes: Buffer): (typeof FEEDBACK_IMAGE_TYPES)[number] | null {
  if (bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function decodeImages(value: unknown): FeedbackImage[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > FEEDBACK_IMAGES_MAX) return 'too many screenshots';
  const images: FeedbackImage[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return 'a screenshot is not a picture';
    const data = Buffer.from(item, 'base64');
    if (data.length > FEEDBACK_IMAGE_BYTES) return 'a screenshot is too large';
    const mime = sniff(data);
    if (!mime) return 'a screenshot is not a picture';
    images.push({ mime, data });
  }
  return images;
}

export function feedbackRoutes({ store }: Pick<RouteDeps, 'store'>): Route[] {
  return [
    { method: 'POST', path: /^\/api\/feedback$/, feature: FEATURE.CHAT, handle: async ({ req, res, auth }) => {
      const body = await readJson(req, BODY_MAX);
      const kind = body.kind as FeedbackKind;
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (kind !== 'bug' && kind !== 'request') return json(res, 400, { error: 'choose bug or request' });
      if (!text || text.length > FEEDBACK_TEXT_MAX) return json(res, 400, { error: 'write what happened or what you want' });
      const images = decodeImages(body.images);
      if (typeof images === 'string') return json(res, 400, { error: images });
      const owner = ownerOf(auth.userId);
      if (store.feedback.countSince(owner, Date.now() - 86_400_000) >= FEEDBACK_DAILY_MAX) return json(res, 429, { error: 'that is enough feedback for today' });
      store.feedback.add(owner, kind, text, images);
      return json(res, 200, { ok: true });
    } },
    { method: 'GET', path: /^\/api\/admin\/feedback$/, feature: FEATURE.ADMIN, handle: ({ res }) =>
      json(res, 200, { items: store.feedback.list(), unread: store.feedback.unread() } satisfies FeedbackReply) },
    { method: 'GET', path: /^\/api\/admin\/feedback\/unread$/, feature: FEATURE.ADMIN, handle: ({ res }) =>
      json(res, 200, { unread: store.feedback.unread() } satisfies FeedbackUnreadReply) },
    { method: 'POST', path: /^\/api\/admin\/feedback\/([\w-]+)\/read$/, feature: FEATURE.ADMIN, handle: ({ res, params }) => {
      if (!store.feedback.markRead(params[0]!)) return json(res, 404, { error: 'not found' });
      return json(res, 200, { unread: store.feedback.unread() } satisfies FeedbackUnreadReply);
    } },
    { method: 'DELETE', path: /^\/api\/admin\/feedback\/([\w-]+)$/, feature: FEATURE.ADMIN, handle: ({ res, params }) => {
      if (!store.feedback.remove(params[0]!)) return json(res, 404, { error: 'not found' });
      return json(res, 200, { unread: store.feedback.unread() } satisfies FeedbackUnreadReply);
    } },
    { method: 'GET', path: /^\/api\/admin\/feedback\/images\/([\w-]+)$/, feature: FEATURE.ADMIN, handle: ({ res, params }) => {
      const image = store.feedback.image(params[0]!);
      if (!image) return json(res, 404, { error: 'not found' });
      res.writeHead(200, {
        'Content-Type': image.mime, 'Content-Length': image.data.length,
        'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400'
      });
      res.end(image.data);
    } }
  ];
}
