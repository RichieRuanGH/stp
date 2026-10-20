import { randomInt } from 'node:crypto';

/**
 * A one-time password for a new account or a reset.
 *
 * Random from the operating system's source, 16 characters, and built to meet the password rule
 * itself (an upper-case letter, a lower-case letter, a digit and a special character, 10 to 20
 * long), so it never looks like a weaker password than the one the person is about to choose. The
 * alphabets leave out the look-alikes (0/O, 1/l/I) so it can be read out or typed from a screen
 * without a mistake. It is shown once, to the person who approved the request, stored only as a
 * hash, and must be changed at first sign-in — so it is never the password anyone keeps.
 */
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGIT = '23456789';
const SPECIAL = '!@#$%&*?+=-';
const ALL = UPPER + LOWER + DIGIT + SPECIAL;

const pick = (set: string): string => set[randomInt(set.length)] as string;

export function generateTempPassword(length = 16): string {
  // One of each class first, the rest from everything, then shuffled so the classes are not
  // always in the same places.
  const chars = [pick(UPPER), pick(LOWER), pick(DIGIT), pick(SPECIAL)];
  while (chars.length < length) chars.push(pick(ALL));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j] as string, chars[i] as string];
  }
  return chars.join('');
}
