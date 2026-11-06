/**
 * The raw intake layer's code lists, mirroring `raw.dict_adaptor_result` and
 * `raw.dict_error_resolution`.
 *
 * The developer guide, section 4: "Use the dictionary tables (`dict_*`) for codes; mirror them
 * as TypeScript string unions in `packages/shared`; a unit test checks the union matches the DB
 * rows." That check lives in `apps/api/src/common/db/dictionaries.int-spec.ts`, against the
 * real database — a union that drifts from the dictionary is a foreign-key error at write
 * time, which is a bad way to find out.
 */

/**
 * What the adaptor made of a stored message.
 *
 * `RECEIVED` is the state every message starts in, set by the column default. The other three
 * are terminal and set `processed_at`, which `ck_raw_message_processed` ties to them.
 *
 * There is no `DISCARDED`: the adaptor spec's fourth outcome stores nothing at all, so it is a
 * return value rather than a row state. See `StoreResult` in the API's raw module.
 */
export const ADAPTOR_RESULTS = ['RECEIVED', 'CONVERTED', 'PARSE_FAILED', 'IGNORED'] as const;
export type AdaptorResult = (typeof ADAPTOR_RESULTS)[number];

/** What an operator did about a message the adaptor could not parse. */
export const ERROR_RESOLUTIONS = ['OPEN', 'REPROCESSED', 'IGNORED'] as const;
export type ErrorResolution = (typeof ERROR_RESOLUTIONS)[number];

/** The only channel in this sprint. `CLAUDE.md`: webhook channels come later. */
export const MANUAL_CHANNEL = 'MANUAL';

/** `stp.channel_source` for deposits an operator types into the console. */
export const CONSOLE_SOURCE = 'CONSOLE';

/** The Zai channel and its one webhook source (`stp.channel`, `stp.channel_source`). */
export const ZAI_CHANNEL = 'ZAI';
export const ZAI_WEBHOOK_SOURCE = 'ZAI_WEBHOOK';
