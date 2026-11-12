import type { HistoryTz } from './history-event.repository';

/**
 * An instant as ISO 8601 in the given zone, with its offset: `2026-07-20T05:51:53Z` in UTC,
 * `2026-07-20T15:51:53+10:00` in Sydney (+11:00 in the summer). The offset is part of the text so
 * a file written in one zone is still unambiguous.
 */
export function formatIsoInZone(d: Date, tz: HistoryTz): string {
  if (tz === 'UTC') return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  }).formatToParts(d);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  // `longOffset` is "GMT+10:00" ("GMT" alone for zero).
  const offset = get('timeZoneName').replace('GMT', '') || 'Z';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${offset}`;
}
