/** How the admin panel words roles, features and times. */
import { FEATURE } from '../../../../shared/features.ts';
import { ROLE_SETTINGS, type RoleSettingKey } from '../../../../shared/settings.ts';
import { locale, t } from '../../i18n/i18n.ts';

/** 'team-lead' -> 'Team lead': role names are handles, this is how they read. */
export const roleLabel = (name: string) => {
  const words = String(name).replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function ago(ts: number | null | undefined) {
  if (!ts) return t('never');
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return t('just now');
  if (s < 3600) return t('{n} min ago', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} h ago', { n: Math.floor(s / 3600) });
  if (s < 86400 * 30) {
    const d = Math.floor(s / 86400);
    return d === 1 ? t('1 day ago') : t('{n} days ago', { n: d });
  }
  return new Date(ts).toLocaleDateString(locale);
}
export const when = (ts: number | null | undefined) => (ts ? new Date(ts).toLocaleString(locale) : t('never'));

// The features a role can be given, in the words the Roles tab uses. The
// admin feature is not among them: it belongs to the admin role alone.
export const FEATURE_INFO: Record<string, [string, string]> = {
  [FEATURE.CHAT]: [t('Chat'), t('Talk to the models')],
  [FEATURE.DEEP_RESEARCH]: [t('Deep Research'), t('Run multi-step web and academic research with cited reports')],
  [FEATURE.ATTACHMENTS]: [t('Attach files'), t('Add documents to a chat')],
  [FEATURE.IMAGES]: [t('Images'), t('Send pictures to models that can see')],
  [FEATURE.TRANSCRIPTION]: [t('Voice transcription'), t('Transcribe voice messages and audio attachments')],
  [FEATURE.READ_ALOUD]: [t('Read aloud'), t('Speak assistant answers')],
  [FEATURE.LIVE_VOICE]: [t('Live voice'), t('Talk with the live voice model')],
  [FEATURE.SEARCH]: [t('Search'), t('Search their past chats')],
  [FEATURE.FOLDERS]: [t('Folders'), t('Sort chats into folders')],
  [FEATURE.MODEL_PICKER]: [t('Pick a model'), t('Choose among the models allowed below')],
  [FEATURE.TOOLS]: [t('Tools menu'), t('Turn tools on and off from the composer')],
  [FEATURE.AUTOMATIONS]: [t('Automations'), t('Schedule prompts that run on their own')],
  [FEATURE.STATISTICS]: [t('Usage'), t('See their own usage and cost')],
  [FEATURE.MEMORY]: [t('Memory'), t('Use and manage their own memories')],
  [FEATURE.INTEGRATIONS]: [t('MCP pages'), t('Use the management pages MCP servers offer: their own data in connected services')],
  [FEATURE.SETTINGS]: [t('Settings'), t('Change shared settings (never keys or endpoints)')],
  [FEATURE.MCP]: [t('Manage MCP servers'), t('Add and edit tool servers and their tools for everyone')],
  [FEATURE.OVERSIGHT]: [t('Oversight'), t("Read other people's chats; every look is audited")]
};
export const FEATURE_GROUPS: [string, string[]][] = [
  [t('In a chat'), [FEATURE.CHAT, FEATURE.DEEP_RESEARCH, FEATURE.ATTACHMENTS, FEATURE.IMAGES, FEATURE.TRANSCRIPTION, FEATURE.SEARCH, FEATURE.FOLDERS, FEATURE.MODEL_PICKER, FEATURE.TOOLS]],
  [t('Their own space'), [FEATURE.AUTOMATIONS, FEATURE.STATISTICS, FEATURE.MEMORY, FEATURE.INTEGRATIONS]],
  [t('Running the place'), [FEATURE.SETTINGS, FEATURE.MCP, FEATURE.OVERSIGHT]]
];
export const CUSTOMIZE_INFO: Record<string, [string, string]> = { theme: [t('Theme'), t('Pick or import their own look instead of the default')], instructions: [t('Personal instructions'), t('Add their own instructions for the model')] };
export const featureName = (f: string) => FEATURE_INFO[f]?.[0] || f;

/**
 * What a role may set for its people, in the words the role editor uses.
 * Typed against ROLE_SETTINGS, so a key added there does not compile here
 * until it reads as something.
 */
export const ROLE_SETTING_INFO: Record<RoleSettingKey, [string, string]> = {
  systemPrompt: [t('Prompt'), t("Replaces the system prompt (and any model's own) for this role. Blank: use the system prompt.")],
  model: [t('Default model'), t("What new chats start with. A person's own pick still wins.")],
  temperature: [t('Temperature'), t("Over the global value and any model's own.")],
  maxTokens: [t('Max output tokens'), t("Over the global value and any model's own.")],
  maxToolRounds: [t('Max tool turns'), t('Tool calls allowed per reply.')],
  askUserTimeoutSeconds: [t('Question timeout (seconds)'), t('How long a question from the model waits. 0: until answered.')],
  toolApproval: [t('Ask before running'), t('Whether their MCP tool calls wait for approval.')]
};

/** "own prompt · default: fast · temperature: 0.3 · own settings on smart": what a role sets, for its card. */
export function roleSettingsSummary(settings: Partial<Record<RoleSettingKey, unknown>> | undefined, perModel?: Record<string, unknown>): string {
  const parts: string[] = [];
  const models = Object.keys(perModel || {});
  if (!settings) return models.length ? t('own settings on {models}', { models: models.join(', ') }) : '';
  for (const k of ROLE_SETTINGS) {
    const v = settings[k];
    if (v === undefined || v === null || v === '') continue;
    if (k === 'systemPrompt') parts.push(t('own prompt'));
    else if (k === 'model') parts.push(t('default: {model}', { model: String(v) }));
    else parts.push(`${ROLE_SETTING_INFO[k][0].toLocaleLowerCase(locale)}: ${v}`);
  }
  if (models.length) parts.push(t('own settings on {models}', { models: models.join(', ') }));
  return parts.join(' · ');
}
