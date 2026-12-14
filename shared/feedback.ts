/** User feedback: what a signed-in person sends, and what an admin reads. */
export type FeedbackKind = 'bug' | 'request';

export const FEEDBACK_TEXT_MAX = 4000;
export const FEEDBACK_IMAGES_MAX = 4;
/** Per screenshot, decoded. The page scales pictures down well below this before sending. */
export const FEEDBACK_IMAGE_BYTES = 2 * 1024 * 1024;
export const FEEDBACK_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** What one person may send in a day. */
export const FEEDBACK_DAILY_MAX = 20;

export interface FeedbackItem {
  id: string;
  kind: FeedbackKind;
  text: string;
  createdAt: number;
  unread: boolean;
  /** Who sent it; null when auth is off. */
  from: string | null;
  email: string | null;
  images: string[];
}

export interface FeedbackReply { items: FeedbackItem[]; unread: number }
export interface FeedbackUnreadReply { unread: number }
