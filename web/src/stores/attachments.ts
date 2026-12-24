/**
 * Attachments: files picked, dropped or pasted are only staged in the page --
 * nothing is uploaded, extracted or written to the store until the message is
 * actually sent. Removing one before then just drops it from the list.
 * Two lanes: the composer's, and the question being edited in place, so a
 * file added to one never rides along with the other.
 */
import { defineStore } from 'pinia';
import { reactive, ref } from 'vue';
import { api } from '../core/api.ts';
import { t } from '../i18n/i18n.ts';
import { newId } from '../core/id.ts';
import { FEATURE } from '../../../shared/features.ts';
import { useSession } from './session.ts';
import type { Doc, Img } from '../model/turn_model.ts';
import { imageName, processImageWithFallback, uploadOriginal } from '../core/image_processing.ts';
import type { ChatImageFileReply, FileLimitsReply } from '../../../shared/api.ts';

/** Which box a file is staged for: the composer, or the question being edited. */
export type Lane = 'compose' | 'edit';

export type Staged = {
  key: string,
  file?: File,
  filename?: string,
  /** A document uploaded in an earlier chat, copied into this one on send. */
  existing?: Doc,
  isImage?: boolean,
  normalized?: { mime: string, data: string } | null,
  error?: string | null,
  ready?: Promise<void>
};

// Some browsers report an empty type for HEIC/AVIF, so a name-based fallback
// keeps those on the image path instead of the text-extraction one.
const IMAGE_EXT = /\.(heic|heif|avif|jpe?g|png|webp|gif|svg)$/i;
const isImageFile = (file: File) => file.type.startsWith('image/') || (!file.type && IMAGE_EXT.test(file.name));

// Mirrors what server/files/documents.ts can extract. The server stays
// authoritative; this only flags an obviously unusable file on its chip and
// blocks sending, instead of finding out after the message went.
const DOC_EXT = new Set([
  '.pdf', '.docx',
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.log',
  '.js', '.ts', '.jsx', '.tsx', '.py', '.rb', '.go', '.rs', '.java', '.c', '.cpp', '.h',
  '.css', '.html', '.xml', '.yaml', '.yml', '.sh', '.sql',
  '.webm', '.mp4', '.mp3', '.wav', '.ogg', '.opus', '.flac', '.aac', '.m4a'
]);
/** For the document picker's `accept`, so it offers what can be read and nothing else. */
export const DOC_ACCEPT = [...DOC_EXT].join(',');

function unsupportedReason(file: File): string | null {
  const i = file.name.lastIndexOf('.');
  const ext = i === -1 ? '' : file.name.slice(i).toLowerCase();
  if (ext === '' || DOC_EXT.has(ext)) return null;
  if (ext === '.doc') return t('legacy .doc is not supported -- save it as .docx or .pdf');
  return t('unsupported file type "{ext}"', { ext });
}

function toBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export const stagedName = (a: Staged) => a.existing?.filename ?? a.file?.name ?? a.filename ?? '';

/** A turn is already accepted: associate originals by its exact image bytes. */
export async function saveChatOriginals(chatId: string, staged: Staged[], onError: (text: string) => void): Promise<void> {
  const images = staged.filter(a => a.file && a.isImage && a.normalized);
  if (!images.length || !useSession().can(FEATURE.ATTACHMENTS)) return;
  try {
    const limits = await api.get<FileLimitsReply>('/api/files/limits');
    if (!limits.keepOriginalImages) return;
    for (const image of images) {
      try {
        const { fileId } = await api.post<ChatImageFileReply>(`/api/chats/${encodeURIComponent(chatId)}/image-file`, { dataBase64: image.normalized!.data });
        await uploadOriginal(fileId, image.file!);
      } catch (err) { onError(t('Could not save original "{name}": {error}', { name: stagedName(image), error: err instanceof Error ? err.message : t('Upload failed') })); }
    }
  } catch (err) { onError(t('Could not check image settings: {error}', { error: err instanceof Error ? err.message : t('Request failed') })); }
}

const PASTED_NAME = t('Pasted text');
// A paste this long (or this many lines) becomes a .txt attachment instead of
// a wall of text in the box; the model reads it the same either way.
const PASTE_AS_FILE_CHARS = 2000;
const PASTE_AS_FILE_LINES = 40;
export const isLongPaste = (text: string) =>
  text.length >= PASTE_AS_FILE_CHARS || text.split('\n').length >= PASTE_AS_FILE_LINES;

export const useAttachments = defineStore('attachments', () => {
  const pending = ref<Staged[]>([]);
  const editing = ref<Staged[]>([]);
  const lane = (l: Lane) => (l === 'edit' ? editing : pending);
  /** Every document ever attached to the open chat, for the artifacts rail. */
  const chatDocuments = ref<Doc[]>([]);
  /** Every image ever attached to the open chat, derived from its history. */
  const chatImages = ref<Img[]>([]);
  // Uploads that succeeded during a send that was then aborted because a
  // sibling failed. Already in the store, so the retry reuses them.
  let carried: { docs: Doc[], images: Img[] } = { docs: [], images: [] };

  /** A chat switch: nothing staged or carried belongs to the next one. An edit's files stay with its edit. */
  function reset(docs: Doc[] = [], images: Img[] = []) {
    pending.value = [];
    setChatFiles(docs, images);
    carried = { docs: [], images: [] };
  }

  /** What the chat holds, refreshed without touching what is staged. */
  function setChatFiles(docs: Doc[], images: Img[]) {
    chatDocuments.value = docs;
    chatImages.value = images;
  }

  const remove = (a: Staged, l: Lane = 'compose') => { lane(l).value = lane(l).value.filter((x) => x.key !== a.key); };
  /** Leaving an edit: whatever was staged for it goes. */
  const clearEdit = () => { editing.value = []; };
  /** Restore the original composer chips after an unsuccessful queue request. */
  function restorePending(entries: Staged[]) { pending.value = [...entries, ...pending.value]; }
  function restoreEdit(entries: Staged[]) { editing.value = [...entries, ...editing.value]; }
  /** Restage already-normalized queue images without re-uploading their bytes. */
  function restoreImages(images: Img[]) {
    for (const image of images) {
      if (!image.dataBase64) continue;
      pending.value.push({ key: newId(), filename: image.filename || 'image', isImage: true, normalized: { mime: image.mime, data: image.dataBase64 } });
    }
  }

  /**
   * Queues a file client-side; no network yet, except that an image is
   * normalized at once, so the composer and the optimistic transcript show
   * real, decodable bytes instead of a HEIC/AVIF the browser cannot render.
   * Returns an error to show, if the file cannot go.
   */
  function stage(file: File, l: Lane = 'compose'): string | null {
    const session = useSession();
    const image = isImageFile(file);
    // Dropped and pasted files arrive here too, not only through the + menu.
    if (!session.can(image ? FEATURE.IMAGES : FEATURE.ATTACHMENTS)) {
      return image
        ? t('attach "{name}": images are turned off for your account', { name: file.name })
        : t('attach "{name}": attachments are turned off for your account', { name: file.name });
    }
    if (image && !session.modelAcceptsImages) return t('attach "{name}": the current model does not take images', { name: file.name });
    const entry = reactive<Staged>({ key: newId(), file });
    let problem: string | null = null;
    if (image) {
      entry.isImage = true;
      entry.ready = (async () => {
        try {
          if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) throw new Error(t('SVG images cannot be attached to chat.'));
          const image = await processImageWithFallback(file);
          // The chat endpoint rejects larger image parts; flag it before sending.
          if (image.size > 5 * 1024 * 1024) throw new Error(t('Processed image exceeds the 5 MiB chat limit.'));
          entry.normalized = { mime: image.type, data: await toBase64(image) };
        } catch (err) { entry.error = err.message; }
      })();
    } else {
      entry.error = unsupportedReason(file);
      if (entry.error) problem = t('attach "{name}": {reason}', { name: file.name, reason: entry.error });
    }
    lane(l).value.push(entry);
    return problem;
  }

  /** An edited picture takes the place of the staged one it was made from. */
  function replace(key: string, file: File, l: Lane = 'compose'): string | null {
    const before = lane(l).value.length;
    const problem = stage(file, l);
    const list = lane(l).value;
    const at = list.findIndex((e) => e.key === key);
    if (list.length > before && at >= 0 && !problem) list.splice(at, 1, list.pop()!);
    return problem;
  }

  /** A picture made here, ready to go out with a message, past what is staged. */
  async function prepare(file: File): Promise<Img & { dataBase64: string }> {
    const image = await processImageWithFallback(file);
    if (image.size > 5 * 1024 * 1024) throw new Error(t('Processed image exceeds the 5 MiB chat limit.'));
    return { filename: imageName(file.name, image.type), mime: image.type, dataBase64: await toBase64(image) };
  }

  /** A long paste as a text file, named so a second one in the same box is told apart. */
  function pastedFile(text: string, l: Lane = 'compose'): File {
    const n = lane(l).value.filter((e) => e.file?.name.startsWith(PASTED_NAME)).length;
    return new File([text], `${PASTED_NAME}${n ? ` ${n + 1}` : ''}.txt`, { type: 'text/plain' });
  }

  /** Queues a document uploaded in an earlier chat; the server copies it in on send. */
  function stageExisting(doc: Doc, l: Lane = 'compose') {
    if (lane(l).value.some((e) => e.existing?.id === doc.id)) return;
    lane(l).value.push({ key: newId(), existing: doc });
  }

  /** Staged entries that cannot be sent, once in-flight image normalizing has settled. */
  async function invalid(l: Lane = 'compose'): Promise<Staged[]> {
    await Promise.all(lane(l).value.map((e) => e.ready));
    return lane(l).value.filter((e) => e.error);
  }

  /**
   * Uploads every staged file now that the message is being sent -- the first
   * point any of it is extracted or stored. If any upload fails, nothing is
   * sent: the failed files go back on the composer, flagged.
   *
   * Images have no text for read_document to look up later, so they ride
   * straight into the message as base64 instead of going through the
   * documents endpoint first.
   * `here`: whether the chat is still on screen when the uploads end; `keep`:
   * whether files that failed still have a box to go back to.
   */
  async function commit(chatId: string, onError: (text: string) => void, l: Lane = 'compose', { here = () => true, keep = here }: { here?: () => boolean, keep?: () => boolean } = {}) {
    const staged = lane(l).value;
    lane(l).value = [];
    // Only the composer carries uploads over a failed send; an edit that
    // fails is redone whole, from the files still staged on it.
    const compose = l === 'compose';
    const docs = compose ? [...carried.docs] : [];
    const images = compose ? [...carried.images] : [];
    if (compose) carried = { docs: [], images: [] };
    const failed: Staged[] = [];
    for (const entry of staged) {
      const name = stagedName(entry);
      try {
        if (entry.existing) {
          const data = await api.post(`/api/chats/${chatId}/documents/attach`, { documentId: entry.existing.id });
          docs.push(data.document);
          continue;
        }
        const file = entry.file;
        if (entry.isImage) {
          await entry.ready;
          if (!entry.normalized) throw new Error(entry.error || t('could not process that image'));
          images.push({ filename: imageName(stagedName(entry), entry.normalized.mime), mime: entry.normalized.mime, dataBase64: entry.normalized.data });
          continue;
        }
        if (!file) throw new Error(t('missing file'));
        const dataBase64 = await toBase64(file);
        // The chat may not exist yet: the upload route creates it, as /api/chat would.
        const data = await api.post(`/api/chats/${chatId}/documents`, { filename: file.name, mime: file.type, dataBase64 });
        docs.push(data.document);
      } catch (err) {
        entry.error = err.message;
        failed.push(entry);
        onError(t('attach "{name}": {reason}', { name, reason: err.message }));
      }
    }
    if (failed.length) {
      if (keep()) {
        if (compose) carried = { docs, images };
        lane(l).value = [...(compose ? failed : staged), ...lane(l).value];
      }
      return { docs: [] as Doc[], images: [] as Img[], failed };
    }
    if (!here()) return { docs, images, failed };
    // A file the chat already had comes back as its existing document.
    chatDocuments.value.push(...docs.filter((d) => !chatDocuments.value.some((x) => x.id === d.id)));
    chatImages.value.push(...images.map((i) => ({ filename: i.filename, mime: i.mime, data: i.dataBase64 })));
    return { docs, images, failed };
  }

  return { pending, editing, chatDocuments, chatImages, reset, setChatFiles, remove, clearEdit, restorePending, restoreEdit, restoreImages, stage, replace, prepare, pastedFile, stageExisting, invalid, commit };
});
