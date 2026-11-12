import { buildCsv } from './history-event-csv';
import type { HistoryEventRow } from './history-event.repository';
import { must } from '../../../test/must';

const BOM = '\uFEFF';

function row(over: Partial<HistoryEventRow> = {}): HistoryEventRow {
  return {
    transactionId: '3499446501',
    eventType: 'Deposit',
    externalTransactionId: '3499446500',
    ticket: null,
    notes: 'ROOROO',
    user: 'BrokerUser2',
    createdDate: new Date('2026-07-20T05:51:53Z'),
    amount: '500000.00',
    balance: '-500000.00',
    currency: 'USD',
    cptyOrg: 'ROOROO',
    cptyLe: 'ROOROO',
    sourceStp: false,
    refreshedAt: new Date('2026-11-12T01:00:00Z'),
    ...over,
  };
}

const lines = (csv: string) =>
  csv
    .slice(BOM.length)
    .split('\r\n')
    .filter((l) => l !== '');

describe('buildCsv', () => {
  it('writes a header and one line per row', () => {
    const out = lines(buildCsv([row(), row({ transactionId: '2' })], 'UTC'));
    expect(out).toHaveLength(3);
    expect(out[0]).toBe(
      'Transaction ID,Type,Customer org,Legal entity,Currency,Amount,Balance,External transaction ID,Ticket,Notes,User,Created (UTC),Source,Refreshed (UTC)',
    );
    expect(out[1]).toBe(
      '3499446501,Deposit,ROOROO,ROOROO,USD,500000.00,-500000.00,3499446500,,ROOROO,BrokerUser2,2026-07-20T05:51:53Z,External,2026-11-12T01:00:00Z',
    );
  });

  it('starts with a byte order mark so Excel reads UTF-8', () => {
    expect(buildCsv([], 'UTC').startsWith(BOM)).toBe(true);
  });

  it('quotes commas, quotes and newlines', () => {
    const out = buildCsv([row({ notes: 'a,b "c"\nd' })], 'UTC');
    expect(out).toContain('"a,b ""c""\nd"');
  });

  it('prefixes a leading = + - @ in free text with an apostrophe', () => {
    for (const evil of ['=1+1', '+1', '-1', '@SUM(A1)']) {
      const out = buildCsv([row({ notes: evil, ticket: evil })], 'UTC');
      expect(out).toContain(`,'${evil},`);
      expect(out).not.toContain(`,${evil},`);
    }
  });

  it('keeps amount and balance as stored, including a leading minus', () => {
    const out = must(lines(buildCsv([row({ amount: '-1.00', balance: '-0.50' })], 'UTC'))[1]);
    expect(out).toContain(',-1.00,-0.50,');
  });

  it('writes times in the chosen zone and names it in the header', () => {
    const out = lines(buildCsv([row()], 'Australia/Sydney'));
    expect(out[0]).toContain('Created (Australia/Sydney)');
    expect(out[0]).toContain('Refreshed (Australia/Sydney)');
    expect(out[1]).toContain('2026-07-20T15:51:53+10:00');
    expect(out[1]).toContain('2026-11-12T12:00:00+11:00');
  });

  it('marks the source', () => {
    expect(buildCsv([row({ sourceStp: true })], 'UTC')).toContain(',STP,');
  });
});
