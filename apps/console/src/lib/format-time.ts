/** The zones the History Events page can show times in. `Australia/Sydney` is the console's "AU". */
export type DisplayTz = 'UTC' | 'Australia/Sydney';

/**
 * An instant (an ISO string from the API, always UTC) as `2026-07-20 15:51:53 AEST` in the chosen
 * zone. The zone's own abbreviation is part of the text, so a time read off the screen says which
 * clock it is on — and AEDT/AEST shows whether daylight saving applied that day.
 */
export function formatTime(iso: string, tz: DisplayTz): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).formatToParts(d);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} ${get('timeZoneName')}`;
}
