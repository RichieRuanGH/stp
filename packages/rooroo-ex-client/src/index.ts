/**
 * The RooRooEx (Integral) client's public surface.
 *
 * Callers get the `RooRooExClient` interface — `deposit`, `withdraw`, `newExternalTransactionId`, `accountBalances`, `customerOrgs` and `accountEvents` — its types, and the two
 * implementations to construct. Sign-in, OTP, session tokens, external transaction ids and the
 * answer parsing are internal to `http-client.ts` and `auth.ts`, and are not exported.
 */
export type {
  AccountBalances,
  AccountBalancesResult,
  AccountEvent,
  AccountEventsQuery,
  AccountEventsResult,
  CallRecord,
  ConfirmedTransfer,
  CurrencyBalance,
  CustomerOrgsResult,
  Ledger,
  NewExternalId,
  RooRooExClient,
  TransferHooks,
  TransferRequest,
  TransferResult,
} from './client';
export { EXTERNAL_TRANSACTION_ID, integralTicket, LEDGER_PART } from './client';
export type { TokenStore } from './auth';
export { HttpRooRooExClient, type HttpClientOptions } from './http-client';
export { MockRooRooExClient, MOCK_SCENARIOS, type MockScenario } from './mock-client';
export { isValidTotpSeed, TotpOtpProvider } from './totp';
