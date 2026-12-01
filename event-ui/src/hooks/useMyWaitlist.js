import { useCallback, useEffect, useState } from 'react';
import { listMyWaitlist } from '../api/api.js';

// loading -> ready | empty | error, matching useMyBookings.
export function useMyWaitlist() {
  const [state, setState] = useState({ entries: [], status: 'loading', error: '' });
  const [version, setVersion] = useState(0);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    listMyWaitlist()
      .then(({ entries }) => {
        if (!cancelled) setState({ entries, status: entries.length ? 'ready' : 'empty', error: '' });
      })
      .catch((err) => {
        if (!cancelled) setState({ entries: [], status: 'error', error: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  return { ...state, reload };
}
