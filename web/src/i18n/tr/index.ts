import chat from './chat.ts';
import panels from './panels.ts';
import shell from './shell.ts';

const tr: Record<string, string> = { ...shell, ...panels, ...chat };
export default tr;
