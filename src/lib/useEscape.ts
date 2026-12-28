import { useEffect, useRef } from 'react';

/**
 * Runs onEscape when Escape is not needed by something else: an open menu or dialog,
 * text being composed, or a field other than the message box or the note.
 */
export function useEscape(onEscape: (() => void) | null) {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  const active = !!onEscape;
  useEffect(() => {
    if (!active) return;
    let taken = false;
    const before = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const field = (e.target as Element).closest?.('input, textarea, select, [contenteditable="true"]');
      taken =
        e.isComposing ||
        e.keyCode === 229 ||
        !!document.querySelector('.popover-card, .modal-backdrop, dialog[open]') ||
        (!!field && !field.closest('.msg-composer, .cm-editor'));
    };
    const after = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !taken && !e.defaultPrevented) latest.current?.();
    };
    window.addEventListener('keydown', before, true);
    window.addEventListener('keydown', after);
    return () => {
      window.removeEventListener('keydown', before, true);
      window.removeEventListener('keydown', after);
    };
  }, [active]);
}
