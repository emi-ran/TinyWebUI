/** Values shared by the library, document processing and the page. */
export const FILE_STATUSES = Object.freeze(['stored', 'processing', 'awaiting_choice', 'ready', 'partial', 'failed'] as const);
export const PAGE_STATUSES = Object.freeze(['pending', 'text', 'needs_read', 'read', 'failed'] as const);
export const READ_MODES = Object.freeze(['on_demand', 'all', 'paused'] as const);
export const FILE_SOURCES = Object.freeze(['upload', 'model'] as const);
export const FILE_KINDS = Object.freeze(['pdf', 'image', 'text', 'audio', 'document', 'other'] as const);
export const MEMORY_MODES = Object.freeze(['shared', 'isolated'] as const);
export const MAX_PAGES_PER_READ = 10;

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot) : '';
}

export function validUploadFileName(name: unknown): name is string {
  return typeof name === 'string' && !!name.trim() && name.trim().length <= 255 && !/[\x00-\x1f\x7f]/.test(name);
}

export function validFileName(name: unknown): name is string {
  return validUploadFileName(name) && !/[\\/\x80-\x9f]/.test(name);
}

export type FileStatus = typeof FILE_STATUSES[number];
export type PageStatus = typeof PAGE_STATUSES[number];
export type ReadMode = typeof READ_MODES[number];
export type FileSource = typeof FILE_SOURCES[number];
export type FileKind = typeof FILE_KINDS[number];
export type MemoryMode = typeof MEMORY_MODES[number];
export type FileAccess = 'shared' | 'isolated';

/** File types whose contents can be rebuilt as one UTF-8 text page. */
export function versionableText(file: { kind: FileKind; name: string }): boolean {
  return file.kind === 'text' || (file.kind === 'other' && /\.(?:json|xml|js|mjs|cjs|ts|tsx|jsx|css|py|sh|sql|yml|yaml|toml|ini|svg)$/i.test(file.name));
}

/** MIME takes precedence; the extension helps when the sender has no useful MIME. */
export function fileKind(mime: string, name: string): FileKind {
  const type = mime.split(';', 1)[0].trim().toLowerCase();
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('text/')) return 'text';
  if (type && type !== 'application/octet-stream') {
    if (/^(application\/(msword|rtf|vnd\.openxmlformats-officedocument|vnd\.oasis\.opendocument))/.test(type)) return 'document';
    return 'other';
  }
  const ext = name.includes('.') ? name.toLowerCase().split('.').pop() : undefined;
  if (ext === 'pdf') return 'pdf';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff'].includes(ext ?? '')) return 'image';
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'webm'].includes(ext ?? '')) return 'audio';
  if (['txt', 'md', 'csv', 'json', 'xml', 'html'].includes(ext ?? '')) return 'text';
  if (['doc', 'docx', 'odt', 'rtf'].includes(ext ?? '')) return 'document';
  return 'other';
}
