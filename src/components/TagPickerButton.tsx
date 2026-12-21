import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Plus } from 'lucide-react';

interface TagPickerButtonProps {
  activeTags: string[];
  suggestedTags: string[];
  disabled?: boolean;
  compact?: boolean;
  label?: string;
  onAddTag: (tag: string) => void | Promise<void>;
  onRemoveTag?: (tag: string) => void | Promise<void>;
}

/**
 * Reusable `+ Tag` button with a click-friendly popover:
 * - Click any suggested vault tag to toggle it on/off with one click
 * - Or type to filter / create a brand-new tag and press Enter or click Add
 */
export function TagPickerButton({
  activeTags,
  suggestedTags,
  disabled,
  compact = false,
  label = 'Tag',
  onAddTag,
  onRemoveTag,
}: TagPickerButtonProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onDocMouseDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeLower = useMemo(
    () => new Set(activeTags.map((t) => t.replace(/^#/, '').toLowerCase())),
    [activeTags],
  );

  const cleanQuery = query.replace(/^#/, '').trim();

  const filteredSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const raw of [...suggestedTags, ...activeTags]) {
      const t = raw.replace(/^#/, '').trim();
      if (!t) continue;
      const low = t.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      if (!cleanQuery || low.includes(cleanQuery.toLowerCase())) {
        combined.push(t);
      }
    }
    return combined.slice(0, 24);
  }, [suggestedTags, activeTags, cleanQuery]);

  const exactMatchExists = useMemo(() => {
    if (!cleanQuery) return true;
    const low = cleanQuery.toLowerCase();
    return filteredSuggestions.some((t) => t.toLowerCase() === low);
  }, [cleanQuery, filteredSuggestions]);

  const handleToggle = (tag: string) => {
    const clean = tag.replace(/^#/, '').trim();
    if (!clean) return;
    if (activeLower.has(clean.toLowerCase())) {
      onRemoveTag?.(clean);
    } else {
      onAddTag(clean);
    }
  };

  const handleCreate = () => {
    if (!cleanQuery) return;
    if (!activeLower.has(cleanQuery.toLowerCase())) {
      onAddTag(cleanQuery);
    }
    setQuery('');
  };

  return (
    <span className="tag-picker-anchor" ref={wrapRef} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`tag-add-trigger ${compact ? 'compact' : ''} ${open ? 'active' : ''}`}
        disabled={disabled}
        title="Add or toggle tags"
        aria-label="Add tag"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <Plus size={compact ? 11 : 12} />
        {!compact && <span>{label}</span>}
      </button>

      {open && (
        <div
          className="popover-card tag-picker-popover"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="tag-picker-search-row">
            <input
              ref={inputRef}
              type="text"
              className="text-input compact tag-picker-input"
              placeholder="Filter or create #tag…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (cleanQuery) {
                    handleCreate();
                  } else if (filteredSuggestions[0]) {
                    handleToggle(filteredSuggestions[0]);
                  }
                }
              }}
            />
            {cleanQuery && !exactMatchExists && (
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={handleCreate}
              >
                Add
              </button>
            )}
          </div>

          <div className="tag-picker-chips">
            {filteredSuggestions.length === 0 && !cleanQuery ? (
              <span className="muted" style={{ fontSize: 12 }}>
                Type a tag name and press Enter
              </span>
            ) : (
              filteredSuggestions.map((tag) => {
                const isActive = activeLower.has(tag.toLowerCase());
                return (
                  <button
                    key={tag}
                    type="button"
                    className={`tag-picker-option ${isActive ? 'active' : ''}`}
                    onClick={() => handleToggle(tag)}
                  >
                    {isActive && <Check size={11} />}
                    <span>#{tag}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </span>
  );
}
