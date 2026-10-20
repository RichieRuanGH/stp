/**
 * `localStorage` that never throws.
 *
 * Reading or writing it throws in a private window, with site data blocked, and in some
 * embedded webviews; the object can also be absent in a test environment. Every one of those
 * cases is a reason to fall back to a default, never to fail loading the console — so the
 * three UI-state modules and the navigation collapse state all go through here.
 *
 * This holds per-viewer conveniences only (language, theme, which nav groups are collapsed).
 * Nothing here is business state.
 */
export const safeStorage = {
  get(key: string): string | null {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // Ignored on purpose: a failed convenience write must not interrupt the user.
    }
  },
};
