/**
 * Escapes the characters PostgreSQL's LIKE and ILIKE treat as wildcards.
 *
 * Found by probing the running API: searching for `%` returned every deposit, and so did `_`.
 * The term goes into `%…%`, so an operator looking for an asset like `USDT_ERC20` or a
 * reference containing an underscore was matching far more than they asked for — and a search
 * for `%` quietly looked like "no filter at all", which is the worst kind of wrong because the
 * result looks plausible.
 *
 * Not a security hole: the term has always been a bound parameter, never string-built SQL. It
 * is a correctness one. `\` is escaped first, or escaping the other two would double back on
 * itself.
 */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}
