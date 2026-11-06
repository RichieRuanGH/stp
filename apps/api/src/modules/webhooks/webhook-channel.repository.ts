import type { Queryable } from '../../common/db/db';

/**
 * Is this channel, and this source of it, switched on?
 *
 * `stp.channel.status` and `stp.channel_source.status` are what an administrator flips to stop a
 * channel without a deploy. Checked after the signature, so an unauthenticated request cannot
 * make the database do work.
 */
export async function isChannelSourceActive(
  db: Queryable,
  channelCode: string,
  sourceAddress: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('stp.channel as c')
    .innerJoin('stp.channel_source as s', 's.channel_code', 'c.channel_code')
    .select('c.channel_code')
    .where('c.channel_code', '=', channelCode)
    .where('s.source_address', '=', sourceAddress)
    .where('c.status', '=', 'ACTIVE')
    .where('s.status', '=', 'ACTIVE')
    .executeTakeFirst();
  return row !== undefined;
}
