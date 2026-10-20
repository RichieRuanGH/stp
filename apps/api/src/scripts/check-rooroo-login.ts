import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { SYSTEM_USER_ID } from '../common/db/db';
import { RooRooLoginCheckService } from '../modules/rooroo-ex/rooroo-login-check.service';

/**
 * `node dist/main.js --check-rooroo-login`: signs in to Integral with the connection saved on the
 * console, for real (user, password, then the OTP from the saved seed), and prints how it went.
 *
 * It prints Integral's own codes on failure and the session's expiry on success — never the
 * token, the password or a code. Moves no money. Run with `MATCH_ENGINE_ENABLED=false` so the
 * match engine's schedule does not start inside this one-off process.
 */
export async function checkRooRooLogin(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const result = await app
      .get(RooRooLoginCheckService)
      .check({ userId: SYSTEM_USER_ID, requestId: `cli-check-login-${Date.now()}` });
    if (result.ok) {
      console.log(`Signed in to Integral. The session token expires at ${result.expiresAt}.`);
      console.log('It is stored encrypted and will be reused by later calls.');
    } else {
      console.log(`Could not sign in: ${result.reason}`);
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}
