import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { HISTORY_TIME_ZONES, type HistoryTz } from './history-event.repository';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What the Update button sends. Nothing at all is an ordinary update. */
export class RefreshHistoryEventsBody {
  /** True: read every account's whole history again, not just today's events. */
  @IsOptional() @IsBoolean() full?: boolean;
}

/** The filters of the history page; the export takes exactly these and no paging. */
export class ExportHistoryEventsQuery {
  /** Contains, case-insensitive; equal when `exact` is true. */
  @IsOptional() @IsString() @MaxLength(200) cptyOrg?: string;
  /** Contains, case-insensitive; equal when `exact` is true. */
  @IsOptional() @IsString() @MaxLength(200) cptyLe?: string;
  /** Contains, case-insensitive. */
  @IsOptional() @IsString() @MaxLength(200) externalTransactionId?: string;
  /** Exactly equal: the provider of the account. */
  @IsOptional() @IsString() @MaxLength(200) provider?: string;
  /** `true`: `cptyOrg` and `cptyLe` must be equal, not just contained. Default false. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === 'true' || value === true)
  @IsBoolean()
  exact?: boolean;
  /** One or more currency codes, comma-separated (`USD,ETH`); none for every currency. */
  @IsOptional() @IsString() @MaxLength(500) currency?: string;
  /** `yyyy-MM-dd`, inclusive, a day in `tz`. */
  @IsOptional() @Matches(DAY) fromDate?: string;
  /** `yyyy-MM-dd`, inclusive, a day in `tz`. */
  @IsOptional() @Matches(DAY) toDate?: string;
  /** The zone the days are counted in and times are written in. Default `UTC`. */
  @IsOptional() @IsIn(HISTORY_TIME_ZONES) tz?: HistoryTz;
}

export class ListHistoryEventsQuery extends ExportHistoryEventsQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}
