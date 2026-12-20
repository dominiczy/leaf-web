import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Database, Search } from 'lucide-react';
import type { VaultEntry } from '../types';
import { buildNoteHref } from '../lib/markdown';
import { isModifiedClick } from '../lib/vaultUtils';

interface QuickSwitcherProps {
  entries: VaultEntry[];
  onSelect: (path: string) => void;
  onClose: () => void;
}

export function QuickSwitcher({ entries, onSelect, onClose }: QuickSwitcherProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const results = useMemo(() => {
    const files = entries.filter((e) => !e.isDir && (e.ext === 'md' || e.ext === 'base'));
    const q = query.trim().toLowerCase();
    if (!q) return files.slice(0, 40);
    const terms = q.split(/\s+/);
    const scored: { entry: VaultEntry; score: number }[] = [];
    for (const f of files) {
      const hay = f.path.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) continue;
      let score = 0;
      const nameLower = f.basename.toLowerCase();
      if (nameLower === q) score += 100;
      else if (nameLower.startsWith(q)) score += 60;
      else if (nameLower.includes(q)) score += 30;
      if (f.ext === 'base') score += 10;
      scored.push({ entry: f, score: score - f.path.length * 0.05 });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 40).map((s) => s.entry);
  }, [entries, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && results[activeIdx]) {
      e.preventDefault();
      onSelect(results[activeIdx].path);
      onClose();
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="quick-switcher"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="quick-switcher-input-row">
          <Search size={17} className="muted-icon" />
          <input
            ref={inputRef}
            type="text"
            placeholder="Jump to note or Base..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="quick-switcher-list">
          {results.length === 0 ? (
            <div className="empty-inline">No matching notes or bases.</div>
          ) : (
            results.map((item, idx) => (
              <a
                key={item.path}
                href={buildNoteHref(item.path)}
                className={`quick-switcher-item ${idx === activeIdx ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  onSelect(item.path);
                  onClose();
                }}
              >
                {item.ext === 'base' ? (
                  <Database size={15} className="item-icon base-icon" />
                ) : (
                  <FileText size={15} className="item-icon" />
                )}
                <div className="quick-switcher-text">
                  <span className="quick-switcher-title">{item.basename}</span>
                  {item.folder && <span className="quick-switcher-folder">{item.folder}</span>}
                </div>
                {item.ext === 'base' && <span className="badge-soft">Base</span>}
              </a>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
