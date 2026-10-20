/**
 * Prints a new `SECRET_BOX_KEY`: base64 of 32 random bytes.
 *
 * The key seals the RooRooEx password and authenticator seed that the console stores. Put it in
 * the environment (`STP_SECRET_BOX_KEY` in the repo-root `.env`), keep a copy in a secret manager,
 * and do not change it casually: values sealed under the old key cannot be opened under a new
 * one, and have to be entered again on the RooRooEx page.
 */
import { randomBytes } from 'node:crypto';

process.stdout.write(`${randomBytes(32).toString('base64')}\n`);
