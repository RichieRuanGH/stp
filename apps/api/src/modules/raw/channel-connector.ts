import type { ChannelAdaptor } from './channel-adaptor';

/** A webhook request as the connector sees it: the bytes, the headers, and when it landed. */
export interface WebhookRequest {
  /** Exactly as received. The signature covers these bytes, and so does the evidence we keep. */
  readonly rawBody: Buffer;
  /** Header names in lower case, as Node delivers them. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The moment the request arrived, taken before any database work. */
  readonly receivedAt: Date;
}

/** Why a request was not accepted as coming from the channel. */
export type AuthFailure = 'NOT_CONFIGURED' | 'BAD_SIGNATURE' | 'STALE' | 'MALFORMED';

export type AuthResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: AuthFailure };

export type Rail = 'FIAT' | 'CRYPTO';

/**
 * Everything one channel contributes, in one object.
 *
 * The three parts used to be separate registrations, which allows an adaptor with no
 * authentication in front of it. Here a channel cannot be registered without all three, and the
 * rest of the system (match engine, crediting, console) never learns which channel it was.
 *
 * `authenticate` and `eventId` never throw, for the reason `ChannelAdaptor.convert` never does:
 * a throw becomes a 500, the provider retries, and a forged request costs a retry loop.
 */
export interface ChannelConnector {
  /** Must match a `stp.channel.channel_code` row. */
  readonly channelCode: string;
  /** The `stp.channel_source` row this channel's messages are stored under. */
  readonly sourceAddress: string;
  /**
   * The rails the adaptor may produce, which must be the channel's `stp.channel_rail` rows. The
   * comparison is made when the API starts (`ChannelCatalogCheck`), so a migration that forgot a
   * rail is reported then and not when the first deposit is refused.
   */
  readonly rails: readonly Rail[];
  readonly adaptor: ChannelAdaptor;
  /** Is this request really from the channel? Called before anything is stored. */
  authenticate(req: WebhookRequest): AuthResult;
  /**
   * The dedupe key, with `sourceAddress`: the same event delivered again must give the same
   * string. Providers that send no event id derive one from the payload.
   */
  eventId(payload: unknown, rawBody: Buffer): string;
}

/** Injection token for the list of connectors; a new channel is one more entry. */
export const CHANNEL_CONNECTORS = 'CHANNEL_CONNECTORS';

/** The one place channels are looked up. */
export class ConnectorRegistry {
  private readonly byChannel: ReadonlyMap<string, ChannelConnector>;

  constructor(connectors: readonly ChannelConnector[]) {
    const map = new Map<string, ChannelConnector>();
    for (const c of connectors) {
      if (map.has(c.channelCode)) {
        throw new Error(`two connectors are registered for channel ${c.channelCode}`);
      }
      if (c.adaptor.channelCode !== c.channelCode) {
        throw new Error(
          `connector ${c.channelCode} carries the adaptor for ${c.adaptor.channelCode}`,
        );
      }
      if (c.rails.length === 0) {
        throw new Error(`connector ${c.channelCode} declares no rail`);
      }
      map.set(c.channelCode, c);
    }
    this.byChannel = map;
  }

  get(channelCode: string): ChannelConnector | undefined {
    return this.byChannel.get(channelCode);
  }

  /** Every connector, for the start-up comparison with the database. */
  all(): readonly ChannelConnector[] {
    return [...this.byChannel.values()];
  }

  /** The adaptors, for `IntakeService`, which only converts. */
  adaptors(): readonly ChannelAdaptor[] {
    return [...this.byChannel.values()].map((c) => c.adaptor);
  }
}
