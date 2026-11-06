import { findCatalogProblems, type CatalogRows } from './channel-catalog';

const connector = (channelCode: string, rails: ('FIAT' | 'CRYPTO')[] = ['FIAT']) => ({
  channelCode,
  sourceAddress: `${channelCode}_WEBHOOK`,
  rails,
});

const rows = (over: Partial<CatalogRows> = {}): CatalogRows => ({
  channels: [{ code: 'BCB', status: 'ACTIVE' }],
  rails: [{ code: 'BCB', rail: 'FIAT' }],
  sources: [{ code: 'BCB', source: 'BCB_WEBHOOK' }],
  ...over,
});

describe('findCatalogProblems', () => {
  it('finds nothing when code and database agree', () => {
    expect(findCatalogProblems([connector('BCB')], rows())).toEqual([]);
  });

  it('names a connector with no stp.channel row, once', () => {
    const problems = findCatalogProblems([connector('NEW')], rows());
    expect(problems.filter((p) => p.startsWith('NEW:'))).toHaveLength(1);
    expect(problems[0]).toMatch(/NEW.*no stp\.channel row/);
  });

  it('names a missing source', () => {
    const problems = findCatalogProblems([connector('BCB')], rows({ sources: [] }));
    expect(problems).toEqual(['BCB: no stp.channel_source row for BCB_WEBHOOK']);
  });

  it('names a rail the connector produces that the database does not allow', () => {
    const problems = findCatalogProblems([connector('BCB', ['FIAT', 'CRYPTO'])], rows());
    expect(problems).toEqual(['BCB: no stp.channel_rail row for CRYPTO']);
  });

  it('names an ACTIVE channel that has no connector, but not an inactive one', () => {
    const db = rows({
      channels: [
        { code: 'BCB', status: 'ACTIVE' },
        { code: 'OLD', status: 'ACTIVE' },
        { code: 'GONE', status: 'INACTIVE' },
      ],
    });
    expect(findCatalogProblems([connector('BCB')], db)).toEqual([
      'OLD: ACTIVE in stp.channel but no connector is registered',
    ]);
  });
});
