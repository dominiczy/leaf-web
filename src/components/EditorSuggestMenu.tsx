import { useEffect, useRef } from 'react';
import { FileText, Hash, Plus } from 'lucide-react';
import type { SuggestItem, SuggestKind } from '../lib/editorSuggest';

interface EditorSuggestMenuProps {
  kind: SuggestKind;
  items: SuggestItem[];
  activeIndex: number;
  style?: React.CSSProperties;
  className?: string;
  onHoverIndex: (index: number) => void;
  onSelect: (item: SuggestItem) => void;
}

export function EditorSuggestMenu({
  kind,
  items,
  activeIndex,
  style,
  className = '',
  onHoverIndex,
  onSelect,
}: EditorSuggestMenuProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const active = list.children[activeIndex] as HTMLElement | undefined;
    active?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  if (items.length === 0) return null;

  return (
    <div
      className={`editor-suggest-menu ${className}`}
      style={style}
      role="listbox"
      aria-label={kind === 'wikilink' ? 'Link to note' : 'Insert tag'}
      onMouseDown={(e) => {
        // Prevent stealing focus from CodeMirror or task textarea
        e.preventDefault();
      }}
    >
      <div className="editor-suggest-header">
        <span>{kind === 'wikilink' ? 'Link note' : 'Add tag'}</span>
        <span className="editor-suggest-hint">↑↓ · ↵ · Esc</span>
      </div>
      <div className="editor-suggest-list" ref={listRef}>
        {items.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={idx === activeIndex}
            className={`editor-suggest-item ${idx === activeIndex ? 'active' : ''}`}
            onMouseEnter={() => onHoverIndex(idx)}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSelect(item);
            }}
          >
            <span className="editor-suggest-icon">
              {item.isCreate ? (
                <Plus size={13} />
              ) : item.kind === 'wikilink' ? (
                <FileText size={13} />
              ) : (
                <Hash size={13} />
              )}
            </span>
            <span className="editor-suggest-main">
              <span className="editor-suggest-label">{item.label}</span>
              {item.detail && <span className="editor-suggest-detail">{item.detail}</span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
