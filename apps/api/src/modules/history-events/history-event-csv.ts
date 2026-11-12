import { formatIsoInZone } from './history-event-time';
import type { HistoryEventRow, HistoryTz } from './history-event.repository';

/** So Excel reads the file as UTF-8 (notes can hold any language). */
const BOM = '﻿';

/**
 * A free-text cell that a spreadsheet would read as a formula starts with one of these; an
 * apostrophe in front makes it text. Only free text gets this: amounts and times are ours, and a
 * negative amount must stay a number.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

function text(value: string | null): string {
  if (value === null) return '';
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** `Created (UTC)`, `Created (Australia/Sydney)`. */
function header(tz: HistoryTz): string[] {
  return [
    'Transaction ID',
    'Type',
    'Customer org',
    'Legal entity',
    'Currency',
    'Amount',
    'Balance',
    'External transaction ID',
    'Ticket',
    'Notes',
    'User',
    `Created (${tz})`,
    'Source',
    `Refreshed (${tz})`,
  ];
}

/**
 * The history list as CSV: the columns of the page, in its order, times in the chosen zone, amounts
 * exactly as stored. Lines end with CRLF.
 */
export function buildCsv(rows: readonly HistoryEventRow[], tz: HistoryTz): string {
  const lines = [header(tz).join(',')];
  for (const r of rows) {
    lines.push(
      [
        text(r.transactionId),
        r.eventType,
        text(r.cptyOrg),
        text(r.cptyLe),
        text(r.currency),
        r.amount,
        r.balance,
        text(r.externalTransactionId),
        text(r.ticket),
        text(r.notes),
        text(r.user),
        formatIsoInZone(r.createdDate, tz),
        r.sourceStp ? 'STP' : 'External',
        formatIsoInZone(r.refreshedAt, tz),
      ].join(','),
    );
  }
  return `${BOM}${lines.join('\r\n')}\r\n`;
}
