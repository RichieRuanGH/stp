import { ConnectorRegistry, type ChannelConnector } from './channel-connector';
import type { ChannelAdaptor } from './channel-adaptor';
import { ManualConnector } from './connectors/manual.connector';
import { ManualAdaptor } from './adaptors/manual.adaptor';

const adaptor = (channelCode: string): ChannelAdaptor => ({
  channelCode,
  adaptorVersion: 'test-1',
  convert: () => ({ outcome: 'IGNORED', reason: 'test' }),
});

const connector = (channelCode: string): ChannelConnector => ({
  channelCode,
  sourceAddress: `${channelCode}_SRC`,
  rails: ['FIAT'],
  adaptor: adaptor(channelCode),
  authenticate: () => ({ ok: true }),
  eventId: () => 'e',
});

describe('ConnectorRegistry', () => {
  it('finds a connector by channel code and lists the adaptors', () => {
    const a = connector('AAA');
    const b = connector('BBB');
    const registry = new ConnectorRegistry([a, b]);
    expect(registry.get('AAA')).toBe(a);
    expect(registry.get('ZZZ')).toBeUndefined();
    expect(registry.adaptors()).toEqual([a.adaptor, b.adaptor]);
  });

  it('refuses two connectors for one channel', () => {
    expect(() => new ConnectorRegistry([connector('AAA'), connector('AAA')])).toThrow(/AAA/);
  });

  it('refuses a connector that declares no rail', () => {
    expect(() => new ConnectorRegistry([{ ...connector('AAA'), rails: [] }])).toThrow(/rail/);
  });

  it('refuses a connector whose adaptor is for another channel', () => {
    const wrong: ChannelConnector = { ...connector('AAA'), adaptor: adaptor('BBB') };
    expect(() => new ConnectorRegistry([wrong])).toThrow(/AAA/);
  });
});

describe('ManualConnector', () => {
  const manual = new ManualConnector(new ManualAdaptor());

  it('is the MANUAL channel from the CONSOLE source', () => {
    expect(manual.channelCode).toBe('MANUAL');
    expect(manual.sourceAddress).toBe('CONSOLE');
  });

  it('never authenticates a webhook: manual entries do not arrive that way', () => {
    const result = manual.authenticate();
    expect(result).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
  });
});
