import { useEffect, useState } from 'react';
import { formatLocalDate } from './tasks';

/**
 * Returns the current local date (`YYYY-MM-DD`) and automatically updates
 * across midnight or when returning to an already-open tab — no page refresh needed.
 */
export function useTodayDate(): string {
  const [todayStr, setTodayStr] = useState(() => formatLocalDate(new Date()));

  useEffect(() => {
    const check = () => {
      const next = formatLocalDate(new Date());
      setTodayStr((prev) => (prev === next ? prev : next));
    };

    const interval = window.setInterval(check, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check();
    };

    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return todayStr;
}
