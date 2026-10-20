import { useState } from 'react';

/** Rows per page. The API's own default, and well under its cap of 100. */
export const PAGE_SIZE = 50;

/**
 * Where a list is: the offset of its page, and the two moves.
 *
 * `resetKey` stands for "the filters": when it changes the list goes back to the first page,
 * because page 3 of a search that now has one page is an empty table. It is derived rather than
 * reset in an effect, so there is no frame that asks the API for a page that cannot exist.
 */
export function usePaging(resetKey: string) {
  const [at, setAt] = useState({ key: resetKey, offset: 0 });
  const offset = at.key === resetKey ? at.offset : 0;
  return {
    offset,
    limit: PAGE_SIZE,
    next: () => setAt({ key: resetKey, offset: offset + PAGE_SIZE }),
    prev: () => setAt({ key: resetKey, offset: Math.max(0, offset - PAGE_SIZE) }),
  };
}
