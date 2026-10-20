/**
 * The rule a chosen password must meet. One definition, used by the API (which enforces it), the
 * console (which tells the person before they submit) and the admin command.
 *
 * Length is 10 to 20 characters. The lower bound is the security policy's `password_min_length`
 * (an administrator can raise it anywhere from 10 to 20; 10 is the floor); the upper bound, 20,
 * is fixed. It also needs an upper-case letter, a lower-case letter and a special character —
 * anything that is not a letter, a digit or a space.
 */
export const PASSWORD_MIN_LENGTH_FLOOR = 10;
export const PASSWORD_MAX_LENGTH = 20;

export type PasswordProblem = 'TOO_SHORT' | 'TOO_LONG' | 'NO_UPPER' | 'NO_LOWER' | 'NO_SPECIAL';

/** What is wrong with `password`, if anything. Empty = it meets the rule. */
export function passwordProblems(
  password: string,
  minLength: number = PASSWORD_MIN_LENGTH_FLOOR,
): PasswordProblem[] {
  const problems: PasswordProblem[] = [];
  // Counted in characters a person sees, not UTF-16 units.
  const length = [...password].length;
  if (length < Math.max(minLength, PASSWORD_MIN_LENGTH_FLOOR)) problems.push('TOO_SHORT');
  if (length > PASSWORD_MAX_LENGTH) problems.push('TOO_LONG');
  if (!/\p{Lu}/u.test(password)) problems.push('NO_UPPER');
  if (!/\p{Ll}/u.test(password)) problems.push('NO_LOWER');
  if (!/[^\p{L}\p{N}\s]/u.test(password)) problems.push('NO_SPECIAL');
  return problems;
}

/** The rule in words, for a message. */
export function describePasswordProblems(
  problems: readonly PasswordProblem[],
  minLength: number = PASSWORD_MIN_LENGTH_FLOOR,
): string {
  const text: Record<PasswordProblem, string> = {
    TOO_SHORT: `at least ${Math.max(minLength, PASSWORD_MIN_LENGTH_FLOOR)} characters`,
    TOO_LONG: `no more than ${PASSWORD_MAX_LENGTH} characters`,
    NO_UPPER: 'an upper-case letter',
    NO_LOWER: 'a lower-case letter',
    NO_SPECIAL: 'a special character (such as ! @ # $ %)',
  };
  return problems.map((p) => text[p]).join(', ');
}
