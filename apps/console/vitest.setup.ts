import '@testing-library/jest-dom/vitest';
import { beforeEach } from 'vitest';
import { installFakeApi } from './src/test/fake-api';

/**
 * Every test starts against an API that says "no session, no rows".
 *
 * Without this, a component test reaches the real `fetch`: in jsdom that is an actual network
 * call to whatever is listening on the API's port — slow when nothing is, and worse when
 * something is, because the suite would then depend on a developer's database. A test that
 * needs a session or rows installs its own routes.
 */
beforeEach(() => {
  installFakeApi();
});
