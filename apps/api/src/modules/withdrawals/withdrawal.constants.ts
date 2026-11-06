/** How long a lock lasts without being renewed. The page renews every 30 seconds. */
export const LOCK_LEASE_SECONDS = 120;
/** The longest a lock can be held, however often it is renewed. */
export const LOCK_HARD_CAP_SECONDS = 600;
/** As crediting's lease: a send claimed this long ago with no answer is abandoned, not resent. */
export const SEND_LEASE_MINUTES = 15;
/** A PENDING order older than this was left by a process that stopped before sending. */
export const PENDING_STALE_SECONDS = 60;
/** Statuses whose amount counts against what a customer can still withdraw. */
export const RESERVING_STATUSES = ['PENDING', 'PROCESSING', 'NEEDS_REVIEW'] as const;
