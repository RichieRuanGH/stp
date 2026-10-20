/**
 * Integration tests open real connections and run real triggers. Jest's 5-second default is
 * enough for a single statement but not for a suite that connects, truncates and commits, and
 * a timeout there reads as a mysterious failure rather than a slow machine.
 */
jest.setTimeout(30_000);
