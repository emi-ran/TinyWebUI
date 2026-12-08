/**
 * The words a message carries when files were sent without any: the model needs
 * something to read. The person never typed them, so they are not shown.
 */
export const IMAGE_ONLY = '(attached image)';
export const DOCUMENT_ONLY = '(attached document)';

export const isAttachmentOnly = (text: string): boolean => text === IMAGE_ONLY || text === DOCUMENT_ONLY;
