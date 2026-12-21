import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Minus, Plus } from 'lucide-react';
import type { VaultEntry } from '../types';
import {
  applySuggestionToText,
  detectSuggestTrigger,
  rankNoteSuggestions,
  rankTagSuggestions,
  type SuggestItem,
  type SuggestTrigger,
} from '../lib/editorSuggest';
import { EditorSuggestMenu } from './EditorSuggestMenu';

interface QuickCaptureWidgetProps {
  entries: VaultEntry[];
  suggestedTags: string[];
  onCapture: (text: string) => Promise<void>;
  onOpenTodayOpenLoops: () => void;
}

const COLLAPSED_KEY = 'leaf-web:quick-capture:collapsed';

/** Toggle `- [ ] ` checkbox prefix on the current line in a textarea, keeping caret after the checkbox. */
function toggleCheckboxInTextarea(
  value: string,
  selStart: number,
  selEnd: number,
): { nextValue: string; nextStart: number; nextEnd: number } {
  const lineStart = value.lastIndexOf('\n', selStart - 1) + 1;
  const lineEndIdx = value.indexOf('\n', selEnd);
  const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
  const line = value.slice(lineStart, lineEnd);

  let nextLine: string;
  let oldPrefixLen: number;
  let newPrefixLen: number;

  const taskM = /^([ \t]*(?:[-*+]|\d+\.)\s+\[.\]\s+)(.*)$/.exec(line);
  if (taskM) {
    // Toggle off checkbox back to plain text
    oldPrefixLen = taskM[1].length;
    newPrefixLen = 0;
    nextLine = taskM[2];
  } else {
    const bulletM = /^([ \t]*)(?:[-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (bulletM) {
      oldPrefixLen = line.length - bulletM[2].length;
      const head = `${bulletM[1]}- [ ] `;
      newPrefixLen = head.length;
      nextLine = `${head}${bulletM[2]}`;
    } else {
      const leadWs = line.match(/^[ \t]*/)?.[0] ?? '';
      oldPrefixLen = leadWs.length;
      const head = `${leadWs}- [ ] `;
      newPrefixLen = head.length;
      nextLine = `${head}${line.slice(leadWs.length)}`;
    }
  }

  const nextValue = value.slice(0, lineStart) + nextLine + value.slice(lineEnd);
  const mapOffset = (pos: number) => {
    const col = pos - lineStart;
    const offsetInRest = Math.max(0, col - oldPrefixLen);
    return lineStart + Math.min(nextLine.length, newPrefixLen + offsetInRest);
  };

  return {
    nextValue,
    nextStart: mapOffset(selStart),
    nextEnd: mapOffset(selEnd),
  };
}

/** Wrap or unwrap selection in a textarea with Markdown markers (e.g. `**` or `*`). */
function wrapSelectionInTextarea(
  value: string,
  selStart: number,
  selEnd: number,
  marker: string,
): { nextValue: string; nextStart: number; nextEnd: number } {
  const len = marker.length;
  const before = value.slice(Math.max(0, selStart - len), selStart);
  const after = value.slice(selEnd, selEnd + len);
  if (before === marker && after === marker) {
    return {
      nextValue: value.slice(0, selStart - len) + value.slice(selStart, selEnd) + value.slice(selEnd + len),
      nextStart: selStart - len,
      nextEnd: selEnd - len,
    };
  }
  const selected = value.slice(selStart, selEnd);
  return {
    nextValue: `${value.slice(0, selStart)}${marker}${selected}${marker}${value.slice(selEnd)}`,
    nextStart: selStart + len,
    nextEnd: selEnd + len,
  };
}

export function QuickCaptureWidget({
  entries,
  suggestedTags,
  onCapture,
  onOpenTodayOpenLoops,
}: QuickCaptureWidgetProps) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [flashMsg, setFlashMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [suggest, setSuggest] = useState<{
    trigger: SuggestTrigger;
    items: SuggestItem[];
    activeIndex: number;
  } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const flashTimerRef = useRef<number | null>(null);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;

  // Auto-focus the Open loops box on load and whenever returning to this browser tab
  useEffect(() => {
    const focusBox = () => {
      if (collapsedRef.current) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest('.modal-card, .quick-switcher-dialog, .task-inline-editor')) {
        return;
      }
      textareaRef.current?.focus({ preventScroll: true });
    };

    const raf = window.requestAnimationFrame(focusBox);
    const onFocus = () => focusBox();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') focusBox();
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const uniqueTags = useMemo(() => suggestedTags, [suggestedTags]);

  const toggleCollapsed = (next: boolean) => {
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    if (!next) {
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const autoResize = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, Math.max(24, el.scrollHeight))}px`;
  };

  const refreshSuggest = (text: string, cursorPos: number | null) => {
    if (cursorPos === null) {
      setSuggest(null);
      return;
    }
    const trigger = detectSuggestTrigger(text, cursorPos);
    if (!trigger) {
      setSuggest(null);
      return;
    }
    const items =
      trigger.kind === 'wikilink'
        ? rankNoteSuggestions(trigger.query, entries, 8)
        : rankTagSuggestions(trigger.query, uniqueTags, 8);
    if (items.length === 0) {
      setSuggest(null);
      return;
    }
    setSuggest((prev) => ({
      trigger,
      items,
      activeIndex:
        prev && prev.trigger.kind === trigger.kind
          ? Math.min(prev.activeIndex, items.length - 1)
          : 0,
    }));
  };

  const applySuggestion = (item: SuggestItem) => {
    if (!suggest) return;
    const { nextText, nextCursor } = applySuggestionToText(draft, suggest.trigger, item);
    setDraft(nextText);
    setSuggest(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      autoResize(el);
      el.focus();
      el.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setErrorMsg(null);
    setSuggest(null);
    try {
      await onCapture(trimmed);
      setDraft('');
      if (textareaRef.current) {
        textareaRef.current.style.height = '24px';
      }
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      setFlashMsg('Added to Open loops');
      flashTimerRef.current = window.setTimeout(() => setFlashMsg(null), 2000);
      requestAnimationFrame(() => textareaRef.current?.focus());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to capture note.');
    } finally {
      setBusy(false);
    }
  };

  if (collapsed) {
    return (
      <button
        type="button"
        className="quick-capture-pill"
        onClick={() => toggleCollapsed(false)}
        title="Open quick capture for today's Open loops"
      >
        <Plus size={14} />
        <span>Open loops</span>
      </button>
    );
  }

  return (
    <aside className="quick-capture-card" aria-label="Quick capture to today's Open loops">
      <div className="quick-capture-header">
        <button
          type="button"
          className="quick-capture-title"
          onClick={onOpenTodayOpenLoops}
          title="Open today's Open loops"
        >
          <span>Open loops</span>
        </button>
        <div className="quick-capture-header-right">
          {errorMsg ? (
            <span className="quick-capture-error" title={errorMsg}>
              Error
            </span>
          ) : flashMsg ? (
            <span className="quick-capture-ok" title={flashMsg}>
              <Check size={12} />
            </span>
          ) : null}
          <button
            type="button"
            className="icon-btn-xs"
            onClick={() => toggleCollapsed(true)}
            title="Minimize"
            aria-label="Minimize quick capture"
          >
            <Minus size={13} />
          </button>
        </div>
      </div>

      <div className="quick-capture-input-wrap">
        {suggest && (
          <EditorSuggestMenu
            kind={suggest.trigger.kind}
            items={suggest.items}
            activeIndex={suggest.activeIndex}
            className="quick-capture-suggest"
            onHoverIndex={(idx) =>
              setSuggest((prev) => (prev ? { ...prev, activeIndex: idx } : null))
            }
            onSelect={applySuggestion}
          />
        )}
        <textarea
          ref={textareaRef}
          rows={1}
          className="quick-capture-textarea"
          value={draft}
          disabled={busy}
          placeholder="Quick note…"
          onChange={(e) => {
            const val = e.target.value;
            setDraft(val);
            autoResize(e.target);
            refreshSuggest(val, e.target.selectionStart);
          }}
          onClick={(e) => {
            refreshSuggest(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onKeyUp={(e) => {
            if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) return;
            refreshSuggest(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onKeyDown={(e) => {
            if (!e.shiftKey && !e.altKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
              e.preventDefault();
              const el = e.currentTarget;
              const { nextValue, nextStart, nextEnd } = toggleCheckboxInTextarea(
                draft,
                el.selectionStart ?? draft.length,
                el.selectionEnd ?? draft.length,
              );
              setDraft(nextValue);
              requestAnimationFrame(() => {
                if (!textareaRef.current) return;
                autoResize(textareaRef.current);
                textareaRef.current.focus();
                textareaRef.current.setSelectionRange(nextStart, nextEnd);
                refreshSuggest(nextValue, nextEnd);
              });
              return;
            }

            if (
              !e.shiftKey &&
              !e.altKey &&
              (e.metaKey || e.ctrlKey) &&
              (e.key.toLowerCase() === 'b' || e.key.toLowerCase() === 'i')
            ) {
              e.preventDefault();
              const el = e.currentTarget;
              const marker = e.key.toLowerCase() === 'b' ? '**' : '*';
              const { nextValue, nextStart, nextEnd } = wrapSelectionInTextarea(
                draft,
                el.selectionStart ?? draft.length,
                el.selectionEnd ?? draft.length,
                marker,
              );
              setDraft(nextValue);
              requestAnimationFrame(() => {
                if (!textareaRef.current) return;
                autoResize(textareaRef.current);
                textareaRef.current.focus();
                textareaRef.current.setSelectionRange(nextStart, nextEnd);
              });
              return;
            }

            if (suggest && suggest.items.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSuggest((prev) =>
                  prev
                    ? { ...prev, activeIndex: (prev.activeIndex + 1) % prev.items.length }
                    : null,
                );
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSuggest((prev) =>
                  prev
                    ? {
                        ...prev,
                        activeIndex:
                          (prev.activeIndex - 1 + prev.items.length) % prev.items.length,
                      }
                    : null,
                );
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                const chosen = suggest.items[suggest.activeIndex];
                if (chosen) applySuggestion(chosen);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setSuggest(null);
                return;
              }
            }

            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
      </div>
    </aside>
  );
}
