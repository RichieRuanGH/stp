import {
  HttpRooRooExClient,
  TotpOtpProvider,
  type AccountBalancesResult,
  type AccountEventsQuery,
  type AccountEventsResult,
  type CustomerOrgsResult,
  type NewExternalId,
  type RooRooExClient,
  type TransferHooks,
  type TransferRequest,
  type TransferResult,
} from '@stp/rooroo-ex-client';
import type { OpenConnection, RooRooConnectionService } from './rooroo-connection.service';
import type { RooRooSessionStore } from './rooroo-session.store';

/**
 * The RooRooEx client the rest of the API uses in `http` mode: the Integral client, built from
 * the connection saved on the console.
 *
 * The connection is read at every transfer, so a change on the page takes effect at once and a
 * switched-off connection stops the next credit. With none usable it answers `NOT_SENT` — nothing
 * was sent, so crediting treats it as safe to retry — and says why.
 *
 * The Integral client holds a session token and the authenticator's last time step, which a new
 * one for every transfer would throw away (a fresh sign-in each time, and a repeated OTP step), so
 * one is kept for as long as the credentials are unchanged. The token itself is also kept, sealed,
 * in the database (`RooRooSessionStore`), so a restart does not cost an OTP either.
 */
export class ConfiguredRooRooExClient implements RooRooExClient {
  private current: { readonly version: string; readonly client: HttpRooRooExClient } | null = null;

  constructor(
    private readonly connections: Pick<RooRooConnectionService, 'open'>,
    private readonly sessions: Pick<RooRooSessionStore, 'forConnection'>,
    private readonly timeoutMs: number,
  ) {}

  /**
   * Signs in to Integral for real with the saved connection, switched on or not, and reports how
   * it went. Uses the same client as the credits, so the authenticator's time steps are shared
   * and a check never reuses a code a credit has just spent.
   */
  async verifyLogin(): Promise<
    | { readonly ok: true; readonly expiresAt: Date }
    | { readonly ok: false; readonly reason: string }
  > {
    const found = await this.connections.open({ requireEnabled: false });
    if (!found.ok) return { ok: false, reason: found.reason };
    return this.clientFor(found.connection).checkLogin();
  }

  /**
   * A new external transaction id from Integral, for the console's "generate ID" button. It needs
   * a connection that is set up, and signs in if there is no token yet; switched on or not does
   * not matter, because nothing is credited.
   */
  async newExternalTransactionId(): Promise<NewExternalId> {
    const found = await this.connections.open({ requireEnabled: false });
    if (!found.ok) return { ok: false, reason: found.reason };
    return this.clientFor(found.connection).newExternalTransactionId();
  }

  /**
   * One organisation's balances, for the Customers page's refresh. Read-only, so a connection that
   * is set up is enough, switched on or not — as for the external-id button.
   */
  async accountBalances(provider: string, cptyOrg: string): Promise<AccountBalancesResult> {
    const found = await this.connections.open({ requireEnabled: false });
    if (!found.ok) return { ok: false, reason: found.reason };
    return this.clientFor(found.connection).accountBalances(provider, cptyOrg);
  }

  /** The customer organisations Integral lists; read-only, so a connection set up is enough. */
  async customerOrgs(): Promise<CustomerOrgsResult> {
    const found = await this.connections.open({ requireEnabled: false });
    if (!found.ok) return { ok: false, reason: found.reason };
    return this.clientFor(found.connection).customerOrgs();
  }

  /**
   * The deposit and withdrawal events Integral holds for one account, all pages. Read-only, so a
   * connection that is set up is enough, switched on or not. Use it through `AccountEventsService`.
   */
  async accountEvents(query: AccountEventsQuery): Promise<AccountEventsResult> {
    const found = await this.connections.open({ requireEnabled: false });
    if (!found.ok) return { ok: false, reason: found.reason };
    return this.clientFor(found.connection).accountEvents(query);
  }

  deposit(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult> {
    return this.run('deposit', request, hooks);
  }

  withdraw(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult> {
    return this.run('withdraw', request, hooks);
  }

  private async run(
    kind: 'deposit' | 'withdraw',
    request: TransferRequest,
    hooks?: TransferHooks,
  ): Promise<TransferResult> {
    const found = await this.connections.open();
    if (!found.ok) {
      return {
        outcome: 'NOT_SENT',
        externalTransactionId: null,
        calls: [],
        reason: found.reason,
      };
    }
    return this.clientFor(found.connection)[kind](request, hooks);
  }

  private clientFor(connection: OpenConnection): HttpRooRooExClient {
    if (this.current?.version === connection.version) return this.current.client;
    const client = new HttpRooRooExClient({
      baseUrl: connection.baseUrl,
      credentials: {
        org: connection.loginOrg,
        user: connection.username,
        password: connection.password,
      },
      otp: new TotpOtpProvider(connection.totpSecret),
      tokenStore: this.sessions.forConnection(connection.version),
      timeoutMs: this.timeoutMs,
    });
    this.current = { version: connection.version, client };
    return client;
  }
}
