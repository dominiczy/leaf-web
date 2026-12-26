import { useLayoutEffect } from 'react';

const shown = new Map<string, unknown>();

/**
 * What the conversation on screen is showing. Going full screen or back to the panel
 * mounts a new pane in the same update that removes the old one, so the new pane can
 * read this while rendering and carry on. Once the old pane is gone, so is its entry.
 */
export const alreadyShown = <T,>(key: string) => shown.get(key) as T | undefined;

export function useShown<T>(key: string, value: T) {
  useLayoutEffect(() => {
    shown.set(key, value);
  });
  useLayoutEffect(() => () => void shown.delete(key), [key]);
}
