import type { RouteDeps } from './types.ts';
import type { SignedIn } from '../access/auth_gate.ts';
import type { ChatRow } from '../store/chats.ts';

/** The same attended run configuration is used by typed and delegated turns. */
export function startSend(deps: Pick<RouteDeps, 'runs' | 'toolsFor' | 'instructionsFor'>, auth: SignedIn, chat: ChatRow, model: string, options: { thinking?: string | null; titleFrom?: string | null; voiceRequest?: boolean } = {}) {
  return deps.runs.start({ chat, tools: deps.toolsFor(auth.features), model, instructions: deps.instructionsFor(auth.user?.id), role: auth.role, ...options });
}
