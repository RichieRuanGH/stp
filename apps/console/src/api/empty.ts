/**
 * The page shape every list in this folder returns.
 *
 * `wired` tells "no rows exist" apart from "this is not connected yet", so a page can show the
 * right thing for each. Deposits and Waiting Confirm now reach the API and report `wired: true`;
 * grep `NOT_IMPLEMENTED_EMPTY_PAGE` for what is still a stub — that grep is the remaining task
 * list for connecting `apps/api`.
 */
export type Page<T> = {
  readonly rows: readonly T[];
  readonly total: number;
  /** false until this call reaches a real endpoint. */
  readonly wired: boolean;
};

export const NOT_IMPLEMENTED_EMPTY_PAGE: Page<never> = Object.freeze({
  rows: Object.freeze([]) as readonly never[],
  total: 0,
  wired: false,
});

/** Narrowing helper for the typed list functions. */
export function emptyPage<T>(): Page<T> {
  return NOT_IMPLEMENTED_EMPTY_PAGE as Page<T>;
}
