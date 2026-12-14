/** A quiz result is ordinary readable chat text, with a stable key for replay. */
export interface StudyResultQuestion { question: string; options: string[]; answer: number }
export interface StudyResultQuiz { title?: string; submitLabel?: string; questions: StudyResultQuestion[] }

// Two independent 32-bit hashes keep identities short without relying on Web
// Crypto (which is unavailable on plain HTTP). Include every quiz field.
export function studyQuizKey(key: string, quiz: StudyResultQuiz): string {
  const data = JSON.stringify(quiz);
  let a = 2166136261, b = 0x9e3779b9;
  for (let i = 0; i < data.length; i++) {
    a = Math.imul(a ^ data.charCodeAt(i), 16777619);
    b = Math.imul(b ^ data.charCodeAt(i), 2246822519);
  }
  return `${key}:${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

const MARKER = /^\[Study quiz [^\]\r\n]+; answers \d+(?:,\d+)*\]$/;
/** Remove only the machine-readable line, preserving the rest as readable text. */
export function stripStudyMarker(text: string): string {
  if (!text.includes('[Study quiz ')) return text;
  return text.split('\n').filter((line) => !MARKER.test(line)).join('\n');
}
/** Search snippets can contain a marker inline and surround matches with ‹›. */
export function stripStudySnippet(text: string): string {
  const plain = text.replace(/[‹›]/g, '');
  const marker = /\[Study quiz [^\]\r\n]+; answers \d+(?:,\d+)*\]/g;
  return marker.test(plain) ? plain.replace(marker, '') : text;
}
/** An edited result keeps its original identity and answers, hidden from the editor. */
export function preserveStudyMarker(text: string, original: string): string {
  if (!original.includes('[Study quiz ')) return text;
  const markers = original.split('\n').filter((line) => MARKER.test(line));
  return markers.length ? `${stripStudyMarker(text)}\n${markers.join('\n')}` : text;
}

export function writeStudyResult(key: string, quiz: StudyResultQuiz, answers: number[]): string {
  const score = quiz.questions.filter((q, i) => q.answer === answers[i]).length;
  const lines = [`Study quiz results: ${quiz.title || 'Quiz'}`, `Score: ${score} of ${quiz.questions.length}`,
    `[Study quiz ${encodeURIComponent(key)}; answers ${answers.join(',')}]`];
  quiz.questions.forEach((q, i) => {
    lines.push('', `${i + 1}. ${q.question}`, `Your answer: ${q.options[answers[i]]}`, `Correct answer: ${q.options[q.answer]}`);
  });
  if (quiz.submitLabel) lines.push('', quiz.submitLabel);
  return lines.join('\n');
}

export function readStudyResult(text: string, key: string, quiz: StudyResultQuiz): number[] | null {
  const marker = `[Study quiz ${encodeURIComponent(key)}; answers `;
  const line = text.split('\n').find((s) => s.startsWith(marker) && s.endsWith(']'));
  if (!line) return null;
  const raw = line.slice(marker.length, -1);
  if (!/^\d+(,\d+)*$/.test(raw)) return null;
  const answers = raw.split(',').map(Number);
  return answers.length === quiz.questions.length && answers.every((n, i) => Number.isSafeInteger(n) && n >= 0 && n < quiz.questions[i].options.length) ? answers : null;
}

export function findStudyResult(sent: string[], queued: string[], key: string, quiz: StudyResultQuiz): { status: 'sent' | 'queued'; answers: number[] } | null {
  for (const [status, messages] of [['sent', sent], ['queued', queued]] as const) {
    for (const message of messages) {
      const answers = readStudyResult(message, key, quiz);
      if (answers) return { status, answers };
    }
  }
  return null;
}
