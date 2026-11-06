import type { Type } from '@nestjs/common';
import { ManualAdaptor } from '../adaptors/manual.adaptor';
import type { ChannelAdaptor } from '../channel-adaptor';
import type { ChannelConnector } from '../channel-connector';
import { ManualConnector } from './manual.connector';
import { ZaiAdaptor } from './zai/zai.adaptor';
import { ZaiConnector } from './zai/zai.connector';

/**
 * THE list of channels. A new channel is one new directory next to this file and ONE LINE below:
 * `RawModule` registers whatever is listed, so nothing else needs to learn the channel exists.
 * (The database half, the `stp.channel` rows, is a migration; `ChannelCatalogCheck` reports at
 * start-up if it is missing.)
 *
 * Classes, not instances: they are Nest providers, so a connector may inject its own settings.
 */
export interface RegisteredChannel {
  readonly adaptor: Type<ChannelAdaptor>;
  readonly connector: Type<ChannelConnector>;
}

export const REGISTERED_CHANNELS: readonly RegisteredChannel[] = [
  { adaptor: ManualAdaptor, connector: ManualConnector },
  { adaptor: ZaiAdaptor, connector: ZaiConnector },
  // New channels go above this line (see docs/integrations/adding-a-channel.md).
];
