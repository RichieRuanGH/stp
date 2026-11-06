/**
 * A whole number typed into a form: minutes, hours, days, a count.
 *
 * The api and pages layers may not turn text into a number at all (`amount-safety.test.ts`
 * and the ESLint rule), because an amount that goes through a float loses digits. A policy
 * setting is not an amount, and the API takes it as a JSON number, so the one conversion lives
 * here, outside the guarded folders, where it can be read in full: digits only, as many as a
 * setting can have, and anything else is `NaN` for the API to refuse by name.
 *
 * Never use this for money.
 */
export function wholeNumber(text: string): number {
  const digits = text.trim();
  if (!/^\d{1,9}$/.test(digits)) return Number.NaN;
  return Number.parseInt(digits, 10);
}
