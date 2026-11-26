/**
 * One thing a person attached in a chat, as the Space page lists it next to the
 * library. A document is stored once and listed under its library file (see
 * `fileId`); an image lives on the message that sent it, which holds no id of a
 * library copy.
 * The page builds these from its own rows, so LibraryTable never reads the
 * document or image routes itself.
 */
export type ChatAttachment = {
  key: string;
  name: string;        // what the page shows
  matchName: string;   // the name a library copy would have: documents -> filename; images -> filename || 'image'
  mime: string | null;
  chatId: string;
  chatTitle: string;
  createdAt: number | null;
  fileId: string | null; // documents: the library file it was stored as; images: null
  documentId?: string;
  rename?: (stem: string, name: string) => void;
  open: () => void;
  use: () => void;
  useBlocked: string;    // why "Use in chat" is off, or '' when it is on
};
