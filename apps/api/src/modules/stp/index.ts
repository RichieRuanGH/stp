/**
 * The STP core's public surface.
 *
 * `StatusService` is the only code in the system allowed to change a deposit's status, so
 * every module that moves a deposit imports it from here. `MatchEngineService.runOnce` is the
 * whole of the engine: the scheduler and an admin-triggered run are the same code path.
 */
export { StpModule } from './stp.module';
export { StatusService } from './status.service';
export type { TransitionInput } from './status.service';
export { MatchEngineService } from './match-engine.service';
export type { MatchRunSummary, MatchRunOptions } from './match-engine.service';
export { decideMatch, WC_REASON_FOR } from './decide-match';
export type { MatchCandidate, MatchDecision, MatchResult } from './decide-match';
export { LedgerBalanceService } from './ledger-balance.service';
export type { BalanceRefreshSummary } from './ledger-balance.service';
