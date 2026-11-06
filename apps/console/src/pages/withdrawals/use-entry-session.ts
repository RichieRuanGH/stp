import { useCallback, useEffect, useRef, useState } from 'react';
import { isApiError, type ApiError } from '../../api/errors';
import type { EntrySession } from '../../api/types';
import {
  endEntrySession,
  refreshEntrySession,
  renewEntrySession,
  startEntrySession,
} from '../../api/withdrawals';

/** The page renews every 30 seconds; the API lets a lock lapse after two minutes without it. */
const RENEW_EVERY_MS = 30_000;

/**
 * idle      no customer chosen
 * starting  the lock and the live balance are being fetched
 * active    this operator holds the lock and the figures are on screen
 * lost      the lock lapsed, or someone took it over
 * error     the lock could not be taken, or the balance could not be read (no lock is held)
 */
export type SessionPhase = 'idle' | 'starting' | 'active' | 'lost' | 'error';

/**
 * One operator's visit to one customer: the entry lock and the balance that goes with it.
 *
 * Holds the lock for as long as the page is open on that customer: renews it, and lets it go when
 * the customer is changed, the page is left, or the tab is closed (best effort; the lease running
 * out is what really frees it). A start that is overtaken by a newer one is released at once, so
 * clicking through customers quickly never leaves locks behind.
 */
export function useEntrySession() {
  const [phase, setPhase] = useState<SessionPhase>('idle');
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [session, setSession] = useState<EntrySession | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<ApiError | null>(null);

  const token = useRef<string | null>(null);
  const generation = useRef(0);

  const release = useCallback(() => {
    const held = token.current;
    token.current = null;
    if (held) void endEntrySession(held, { keepalive: true }).catch(() => undefined);
  }, []);

  const start = useCallback(
    async (id: string, takeOver = false) => {
      release();
      const mine = ++generation.current;
      setCustomerId(id);
      setPhase('starting');
      setError(null);
      setRefreshError(null);
      setSession(null);
      try {
        const s = await startEntrySession(id, takeOver);
        if (mine !== generation.current) {
          // Overtaken while waiting: this lock is nobody's now.
          void endEntrySession(s.sessionToken, { keepalive: true }).catch(() => undefined);
          return;
        }
        token.current = s.sessionToken;
        setSession(s);
        setPhase('active');
      } catch (e) {
        if (mine !== generation.current) return;
        setError(e as ApiError);
        setPhase('error');
      }
    },
    [release],
  );

  /** Reads the balance again. A failed read keeps the lock and the old figures, and says so. */
  const refresh = useCallback(async () => {
    const held = token.current;
    if (!held) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const s = await refreshEntrySession(held);
      if (token.current === held) setSession(s);
    } catch (e) {
      if (isApiError(e, 'ENTRY_LOCK_LOST')) {
        token.current = null;
        setPhase('lost');
      } else {
        setRefreshError(e as ApiError);
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  /** The server says the lock is not ours any more (a save or a renewal was refused). */
  const lose = useCallback(() => {
    token.current = null;
    setPhase('lost');
  }, []);

  /** After a save: the server released the lock in the same transaction, so nothing to release. */
  const finish = useCallback(() => {
    generation.current += 1;
    token.current = null;
    setCustomerId(null);
    setSession(null);
    setPhase('idle');
  }, []);

  /** The operator leaves the customer. */
  const leave = useCallback(() => {
    generation.current += 1;
    release();
    setCustomerId(null);
    setSession(null);
    setError(null);
    setPhase('idle');
  }, [release]);

  useEffect(() => {
    if (phase !== 'active') return;
    const timer = setInterval(() => {
      const held = token.current;
      if (!held) return;
      renewEntrySession(held).catch((e: unknown) => {
        if (isApiError(e, 'ENTRY_LOCK_LOST') && token.current === held) {
          token.current = null;
          setPhase('lost');
        }
      });
    }, RENEW_EVERY_MS);
    return () => clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    window.addEventListener('pagehide', release);
    return () => {
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [release]);

  return {
    phase,
    customerId,
    session,
    error,
    refreshing,
    refreshError,
    start,
    refresh,
    lose,
    finish,
    leave,
  };
}
