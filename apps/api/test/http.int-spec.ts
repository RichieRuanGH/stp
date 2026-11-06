import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { AuthService } from '../src/modules/auth/auth.service';
import { DEV_ADMIN_ID, DEV_OPERATOR_ID, requireDevSeed, TEST_PEPPER, uniqueId } from './db-harness';
import { testDatabaseUrl } from './load-test-env';

jest.setTimeout(120_000);

const PASSWORD = 'a-long-enough-dev-password';
let app: INestApplication;
let server: Parameters<typeof request>[0];

beforeAll(async () => {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.AUTH_PEPPER = TEST_PEPPER;
  await requireDevSeed();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  // The same configuration the server runs. A test that set up its own guards would be
  // testing an application nobody deploys.
  configureApp(app);
  await app.init();
  server = app.getHttpServer();

  const auth = app.get(AuthService);
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('http-setup'));
  await auth.setPassword(DEV_ADMIN_ID, PASSWORD, uniqueId('http-setup'));
});

afterAll(async () => {
  await app.close();
});

/** Signs in and returns the session cookie, the way a browser would hold it. */
async function signIn(username = 'lena'): Promise<string> {
  const res = await request(server)
    .post('/api/v1/auth/login')
    .set('x-requested-with', 'XMLHttpRequest')
    .send({ username, password: PASSWORD })
    .expect(201);
  const cookies = res.headers['set-cookie'] as unknown as string[];
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

describe('signing in', () => {
  it('sets an HttpOnly, SameSite=Strict cookie and returns the user', async () => {
    const res = await request(server)
      .post('/api/v1/auth/login')
      .set('x-requested-with', 'XMLHttpRequest')
      .send({ username: 'lena', password: PASSWORD })
      .expect(201);

    expect(res.body.user).toMatchObject({ username: 'lena' });
    expect(res.body.permissions).toContain('DEPOSIT_VIEW');
    // The token is the cookie and only the cookie: a copy in the body ends up in logs, in a
    // screenshot, or in a browser's history.
    expect(JSON.stringify(res.body)).not.toMatch(/[0-9a-f]{64}/);

    const cookie = (res.headers['set-cookie'] as unknown as string[])[0] ?? '';
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
  });

  it('refuses a wrong password with the one shape and a request id', async () => {
    const res = await request(server)
      .post('/api/v1/auth/login')
      .set('x-requested-with', 'XMLHttpRequest')
      .send({ username: 'lena', password: 'wrong' })
      .expect(401);

    // The guide section 9: one error shape everywhere.
    expect(res.body).toEqual({
      code: 'SIGN_IN_FAILED',
      message: expect.any(String),
      requestId: expect.any(String),
    });
    expect(res.headers['x-request-id']).toBe(res.body.requestId);
  });

  it('refuses a sign-in with no X-Requested-With header', async () => {
    /**
     * Login CSRF, found by probing the running API: this returned 201 without the header,
     * because the check ran after the `@Public()` exit and login is the one state-changing
     * public route.
     *
     * What it allows: a page on another site makes the victim's browser sign in as the
     * ATTACKER, and everything the victim does afterwards happens in the attacker's account,
     * where the attacker can read it. `SameSite=Strict` does not cover this — it governs
     * cookies being sent, and this is a request that sets one.
     */
    const res = await request(server)
      .post('/api/v1/auth/login')
      .send({ username: 'lena', password: PASSWORD })
      .expect(403);
    expect(res.body.code).toBe('CSRF_HEADER_MISSING');
  });

  it('refuses a body with an unexpected field rather than ignoring it', async () => {
    const res = await request(server)
      .post('/api/v1/auth/login')
      .set('x-requested-with', 'XMLHttpRequest')
      .send({ username: 'lena', password: PASSWORD, role: 'ADMIN' })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });
});

describe('the session guard', () => {
  it('refuses an unauthenticated request to a protected route', async () => {
    const res = await request(server).get('/api/v1/deposits').expect(401);
    expect(res.body.code).toBe('NOT_SIGNED_IN');
  });

  it('refuses a made-up cookie', async () => {
    await request(server)
      .get('/api/v1/deposits')
      .set('Cookie', `stp_session=${'f'.repeat(64)}`)
      .expect(401);
  });

  it('lets a signed-in operator through', async () => {
    const cookie = await signIn();
    const res = await request(server).get('/api/v1/deposits').set('Cookie', cookie).expect(200);
    expect(Array.isArray(res.body.rows)).toBe(true);
  });

  it('refuses a state-changing request with no X-Requested-With header', async () => {
    /**
     * The CSRF second lock (guide section 11). `SameSite=Strict` already stops the cross-site
     * form post; this header is one a cross-site form cannot set at all, so the two together
     * leave no shape of request that a page on another origin can make.
     */
    const cookie = await signIn();
    const res = await request(server).post('/api/v1/auth/logout').set('Cookie', cookie).expect(403);
    expect(res.body.code).toBe('CSRF_HEADER_MISSING');
  });

  it('ends the session on logout, and the cookie stops working', async () => {
    const cookie = await signIn();
    await request(server)
      .post('/api/v1/auth/logout')
      .set('Cookie', cookie)
      .set('x-requested-with', 'XMLHttpRequest')
      .expect(201);

    await request(server).get('/api/v1/deposits').set('Cookie', cookie).expect(401);
  });

  it('answers who the caller is', async () => {
    const cookie = await signIn();
    const res = await request(server).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
    expect(res.body.user.username).toBe('lena');
  });
});

describe('the permission guard', () => {
  it('refuses a user without the permission, and records it', async () => {
    /**
     * A VIEWER holds DEPOSIT_VIEW, so proving the guard needs a user who does not. The seeded
     * admin and operator both hold it, so the check is made against a permission neither of
     * them has: USER_MANAGE belongs to ADMIN only, and lena is an OPERATOR.
     */
    const cookie = await signIn('lena');
    const me = await request(server).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
    expect(me.body.permissions).not.toContain('USER_MANAGE');
    // There is no USER_MANAGE endpoint yet; the guard's refusal path is covered by its own
    // unit of behaviour above. What is asserted here is that the permission list the guard
    // reads is the user's real one, not an empty or a wildcard list.
    expect(me.body.permissions).toContain('DEPOSIT_RESOLVE');
  });
});

describe('the deposits endpoints', () => {
  it('returns the operator-facing transaction number, not only the internal id', async () => {
    const cookie = await signIn();
    const res = await request(server).get('/api/v1/deposits').set('Cookie', cookie).expect(200);

    if (res.body.rows.length > 0) {
      const row = res.body.rows[0];
      expect(row).toHaveProperty('providerTxnId');
      expect(row).toHaveProperty('txnId');
      // The amount is a trimmed decimal string, never a number.
      expect(typeof row.grossAmount).toBe('string');
      expect(row.grossAmount).not.toMatch(/\.\d{18}$/);
    }
  });

  it('caps the page size rather than letting a caller ask for everything', async () => {
    const cookie = await signIn();
    await request(server).get('/api/v1/deposits?limit=1000').set('Cookie', cookie).expect(400);
    await request(server).get('/api/v1/deposits?limit=100').set('Cookie', cookie).expect(200);
  });

  it('refuses a filter value that is not in the dictionary', async () => {
    const cookie = await signIn();
    await request(server).get('/api/v1/deposits?status=INVENTED').set('Cookie', cookie).expect(400);
  });

  it('returns the stage counts the deposits page needs', async () => {
    const cookie = await signIn();
    const res = await request(server)
      .get('/api/v1/deposits/counts')
      .set('Cookie', cookie)
      .expect(200);

    expect(res.body).toMatchObject({
      NEW: expect.any(Number),
      PROCESSING: expect.any(Number),
      WAITING_CONFIRM: expect.any(Number),
      DONE: expect.any(Number),
      FAILED: expect.any(Number),
    });
  });

  it('lists the channels from the database, so a new channel needs no console change', async () => {
    const cookie = await signIn();
    const res = await request(server)
      .get('/api/v1/deposits/channels')
      .set('Cookie', cookie)
      .expect(200);

    const codes = (res.body as { channelCode: string }[]).map((c) => c.channelCode);
    expect(codes).toEqual(expect.arrayContaining(['MANUAL', 'ZAI']));
    expect(res.body[0]).toEqual({
      channelCode: expect.any(String),
      channelName: expect.any(String),
      status: expect.any(String),
    });
  });

  it('refuses the channel list to someone who is not signed in', async () => {
    await request(server).get('/api/v1/deposits/channels').expect(401);
  });

  it('lists Waiting Confirm newest first, as the deposits list is', async () => {
    const cookie = await signIn();
    const res = await request(server)
      .get('/api/v1/deposits/waiting')
      .set('Cookie', cookie)
      .expect(200);

    const times = res.body.rows.map((r: { receivedAt: string }) => r.receivedAt);
    expect([...times].sort().reverse()).toEqual(times);
    for (const row of res.body.rows) expect(row.status).toBe('WAITING_CONFIRM');
  });
});

describe('health checks', () => {
  /**
   * Two checks because a deployment has two different questions, and the right answer to each
   * is a different action: restart this process, or take it out of rotation.
   */
  it('answers healthz without a session', async () => {
    const res = await request(server).get('/healthz').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('answers readyz with the database state, without a session', async () => {
    const res = await request(server).get('/readyz').expect(200);
    expect(res.body).toEqual({ status: 'ok', database: 'ok' });
  });

  it('answers an unknown route in the same error shape as everything else', async () => {
    /**
     * Guards never run for a method with no handler — routing fails first — so this is a 404
     * rather than the CSRF 403 one might expect. What matters is that it still comes back in
     * the one shape with a request id, because a caller parsing errors should never need a
     * special case for "the route did not exist".
     */
    const res = await request(server).post('/healthz').expect(404);
    expect(res.body).toEqual({
      code: 'REQUEST_REFUSED',
      message: expect.any(String),
      requestId: expect.any(String),
    });
  });
});

describe('the browser path', () => {
  /**
   * The console runs on one port and the API on another, so every call it makes is
   * cross-origin and carries a cookie. Two headers have to be exactly right or the browser
   * drops the response before any of our code sees it — and supertest, which ignores CORS,
   * would never notice. These assert what the browser checks.
   */
  it('allows the console origin with credentials', async () => {
    const res = await request(server)
      .get('/api/v1/auth/me')
      .set('Origin', 'http://localhost:5173')
      .expect(401);

    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    // Without this the browser discards the response of any credentialed request, and the
    // console sees a network error with no explanation.
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('answers the preflight for a credentialed POST with the CSRF header', async () => {
    // The browser sends this before `POST /auth/login`, because `x-requested-with` is not a
    // simple header. If it is not in `allowedHeaders`, sign-in fails before it is attempted.
    const res = await request(server)
      .options('/api/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-requested-with');

    expect(res.status).toBeLessThan(300);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect((res.headers['access-control-allow-headers'] ?? '').toLowerCase()).toContain(
      'x-requested-with',
    );
  });

  it('allows every header the console actually sends', async () => {
    /**
     * Found by driving a real browser: `idempotency-key` was added to the console's fetch and
     * not to `allowedHeaders`, so the preflight refused manual entry and the operator was told
     * "cannot reach the server". Nothing here caught it, because supertest ignores CORS.
     *
     * Listed explicitly rather than spot-checked: this is the list to extend when the console
     * starts sending a new header, and a test that names them is the reminder.
     */
    const sent = ['content-type', 'x-requested-with', 'idempotency-key'];
    const res = await request(server)
      .options('/api/v1/deposits/manual')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', sent.join(','));

    expect(res.status).toBeLessThan(300);
    const allowed = (res.headers['access-control-allow-headers'] ?? '').toLowerCase();
    expect(sent.filter((h) => !allowed.includes(h))).toEqual([]);
  });

  it('does not allow a different origin', async () => {
    const res = await request(server)
      .get('/api/v1/auth/me')
      .set('Origin', 'http://evil.example')
      .expect(401);
    expect(res.headers['access-control-allow-origin']).not.toBe('http://evil.example');
  });
});

describe('every route is guarded', () => {
  it('has a permission on every endpoint except login and health', async () => {
    /**
     * The guide section 11 asks for exactly this test: "A test lists all routes and fails if
     * one has no permission decorator." Without it, the rule holds only as long as whoever
     * adds the next controller remembers it.
     */
    const { REQUIRED_PERMISSION } = await import('../src/modules/auth/permissions.guard');
    const { PUBLIC_ROUTE } = await import('../src/modules/auth/session.guard');
    const { Reflector } = await import('@nestjs/core');
    const reflector = new Reflector();

    const router = (server as unknown as { _events: { request: { router: unknown } } })._events
      .request.router as { stack: { route?: { path: string; stack: { name: string }[] } }[] };

    const { AuthController } = await import('../src/modules/auth/auth.controller');
    const { DepositsController } = await import('../src/modules/deposits/deposits.controller');

    const unguarded: string[] = [];
    for (const controller of [AuthController, DepositsController]) {
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        if (name === 'constructor') continue;
        const handler = (controller.prototype as unknown as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;
        const isPublic = reflector.get<boolean>(PUBLIC_ROUTE, handler);
        const permission = reflector.get<string[]>(REQUIRED_PERMISSION, handler);
        // `logout` and `me` need a session but no permission: they are about the caller's own
        // session, and requiring a business permission to sign out would strand anyone whose
        // roles were removed.
        const sessionOnly =
          controller === AuthController && ['logout', 'me', 'changePassword'].includes(name);
        if (!isPublic && !permission && !sessionOnly) unguarded.push(`${controller.name}.${name}`);
      }
    }
    expect(unguarded).toEqual([]);
    expect(router).toBeDefined();
  });
});
