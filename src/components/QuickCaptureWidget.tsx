import { useMemo, useRef, useState } from 'react';
import { Check, CheckSquare, CornerDownLeft, List, Minus, Plus, Sparkles } from 'lucide-react';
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
  onCapture: (text: string, asTask: boolean) => Promise<void>;
  onOpenTodayOpenLoops: () => void;
}

const COLLAPSED_KEY = 'leaf-web:quick-capture:collapsed';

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
  const [asTask, setAsTask] = useState(true);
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
    el.style.height = `${Math.min(140, Math.max(40, el.scrollHeight))}px`;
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
      await onCapture(trimmed, asTask);
      setDraft('');
      if (textareaRef.current) {
        textareaRef.current.style.height = '40px';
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
          title="Jump to today's Open loops"
        >
          <Sparkles size={12} />
          <span>Open loops · Today</span>
        </button>
        <button
          type="button"
          className="icon-btn-xs"
          onClick={() => toggleCollapsed(true)}
          title="Minimize quick capture"
          aria-label="Minimize quick capture"
        >
          <Minus size={13} />
        </button>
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
          placeholder="Quick note to Open loops… ([[ link, # tag)"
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

      <div className="quick-capture-footer">
        <button
          type="button"
          className={`quick-capture-mode-btn ${asTask ? 'active' : ''}`}
          onClick={() => setAsTask((v) => !v)}
          title={asTask ? 'Adding as checkbox task (- [ ]). Click for bullet.' : 'Adding as bullet (-). Click for task.'}
        >
          {asTask ? <CheckSquare size={12} /> : <List size={12} />}
          <span>{asTask ? 'Task' : 'Bullet'}</span>
        </button>

        <div className="quick-capture-status">
          {errorMsg ? (
            <span className="quick-capture-error" title={errorMsg}>
              Error
            </span>
          ) : flashMsg ? (
            <span className="quick-capture-ok">
              <Check size={12} /> {flashMsg}
            </span>
          ) : (
            <span className="quick-capture-hint">↵ Send</span>
          )}
          <button
            type="button"
            className="btn btn-primary btn-xs quick-capture-send"
            disabled={busy || !draft.trim()}
            onClick={() => void handleSend()}
            title="Add to today's Open loops (Enter)"
          >
            <CornerDownLeft size={12} />
          </button>
        </div>
      </div>
    </aside>
  );
}
