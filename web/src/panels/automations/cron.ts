/**
 * Automation schedules: a few presets that read back from the cron they
 * produce, so the editor shows "Weekdays at 09:00" instead of five fields.
 * Anything else stays custom (raw cron).
 */
import { locale, t } from '../../i18n/i18n.ts';
export const DAYS = [t('Sunday'), t('Monday'), t('Tuesday'), t('Wednesday'), t('Thursday'), t('Friday'), t('Saturday')];
const SHORT_DAYS = [t('Sun'), t('Mon'), t('Tue'), t('Wed'), t('Thu'), t('Fri'), t('Sat')];
export const WEEK = [1, 2, 3, 4, 5, 6, 0]; // Monday first, the way the week reads
const pad = (n: number | string) => String(n).padStart(2, '0');
const isInt = (v: string) => /^\d+$/.test(v);

export type Parsed =
  | { preset: 'hourly', minute: number }
  | { preset: 'daily', time: string }
  | { preset: 'days', time: string, days: number[] }
  | { preset: 'monthly', time: string, dom: number }
  | { preset: 'custom' };

function parseDays(dow: string): number[] | null {
  if (dow === '1-5') return [1, 2, 3, 4, 5];
  if (/^[0-6](,[0-6])*$/.test(dow)) return [...new Set(dow.split(',').map(Number))];
  return null;
}

export function parseCron(cron: string): Parsed {
  const f = String(cron || '').trim().split(/\s+/);
  if (f.length !== 5) return { preset: 'custom' };
  const [m, h, dom, mon, dow] = f as [string, string, string, string, string];
  if (!isInt(m)) return { preset: 'custom' };
  if (h === '*' && dom === '*' && mon === '*' && dow === '*') return { preset: 'hourly', minute: +m };
  if (!isInt(h) || mon !== '*') return { preset: 'custom' };
  const time = `${pad(h)}:${pad(m)}`;
  if (dom === '*' && dow === '*') return { preset: 'daily', time };
  const days = dom === '*' ? parseDays(dow) : null;
  if (days) return { preset: 'days', time, days };
  if (isInt(dom) && dow === '*') return { preset: 'monthly', time, dom: +dom };
  return { preset: 'custom' };
}

export function buildCron(preset: string, { time = '09:00', days = [1, 2, 3, 4, 5], dom = 1, minute = 0 } = {}): string | null {
  const [h, m] = time.split(':').map(Number);
  switch (preset) {
    case 'hourly': return `${minute} * * * *`;
    case 'daily': return `${m} ${h} * * *`;
    case 'days': {
      const sorted = [...days].sort((a, b) => a - b);
      if (sorted.length === 7) return `${m} ${h} * * *`;
      const dow = sorted.join(',') === '1,2,3,4,5' ? '1-5' : sorted.join(',');
      return `${m} ${h} * * ${dow}`;
    }
    case 'monthly': return `${m} ${h} ${dom} * *`;
    default: return null;
  }
}

function describeDays(days: number[]) {
  const key = [...days].sort((a, b) => a - b).join(',');
  if (key === '1,2,3,4,5') return t('Weekdays');
  if (key === '0,6') return t('Weekends');
  if (days.length === 1) return t('Every {day}', { day: DAYS[days[0] as number] });
  return WEEK.filter((d) => days.includes(d)).map((d) => SHORT_DAYS[d] as string).join(', ');
}

export function describeCron(cron: string) {
  const p = parseCron(cron);
  switch (p.preset) {
    case 'hourly': return t('Every hour at :{minute}', { minute: pad(p.minute) });
    case 'daily': return t('Every day at {time}', { time: p.time });
    case 'days': return t('{days} at {time}', { days: describeDays(p.days), time: p.time });
    case 'monthly': return t('Monthly on day {dom} at {time}', { dom: p.dom, time: p.time });
    default: return t('Cron {cron}', { cron });
  }
}

const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
export function relative(iso: string | number | null | undefined) {
  if (!iso) return null;
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const [value, unit]: [number, Intl.RelativeTimeFormatUnit] = abs < 60 ? [diff, 'second'] : abs < 3600 ? [diff / 60, 'minute']
    : abs < 86400 ? [diff / 3600, 'hour'] : [diff / 86400, 'day'];
  return rtf.format(Math.round(value), unit);
}
export const absolute = (iso: string | number) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
