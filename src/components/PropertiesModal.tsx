import { useState } from 'react';
import { Plus, X, Check } from 'lucide-react';
import type { PropertyTypesMap } from '../types';
import {
  formatDateValue,
  getNumericValue,
  getRatingKey,
  hasTag,
  isUnreadTag,
  normalizeTagList,
  parseMarkdownNote,
  patchFrontmatter,
} from '../lib/frontmatter';

type FieldKind = 'text' | 'list' | 'number' | 'checkbox' | 'date';

interface FieldState {
  key: string;
  kind: FieldKind;
  value: unknown;
  initial: unknown;
}

interface PropertiesModalProps {
  notePath: string;
  noteName: string;
  source: string;
  propertyTypes: PropertyTypesMap;
  suggestedTags?: string[];
  onSave: (
    changes: Record<string, unknown>,
    deletions: string[],
  ) => Promise<void>;
  onClose: () => void;
}

function inferKind(value: unknown, configured?: string): FieldKind {
  if (configured) {
    if (configured === 'number') return 'number';
    if (configured === 'checkbox') return 'checkbox';
    if (configured === 'date' || configured === 'datetime') return 'date';
    if (configured === 'multitext' || configured === 'aliases' || configured === 'tags') return 'list';
  }
  if (typeof value === 'boolean') return 'checkbox';
  if (typeof value === 'number') return 'number';
  if (Array.isArray(value)) return 'list';
  if (value instanceof Date) return 'date';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return 'date';
  return 'text';
}

export function PropertiesModal({
  noteName,
  source,
  propertyTypes,
  suggestedTags = [],
  onSave,
  onClose,
}: PropertiesModalProps) {
  const parsed = parseMarkdownNote(source, noteName);
  const inlineUnread = hasTag(parsed.inlineTags, 'unread');
  const ratingKey = getRatingKey(parsed.properties);

  const [tags, setTags] = useState<string[]>(() => normalizeTagList(parsed.properties.tags));
  const [newTagInput, setNewTagInput] = useState('');
  const [rating, setRating] = useState<string>(() => {
    const n = getNumericValue(parsed.properties[ratingKey]);
    return n === null ? '' : String(n);
  });

  const [fields, setFields] = useState<FieldState[]>(() => {
    const list: FieldState[] = [];
    for (const [k, v] of Object.entries(parsed.properties)) {
      if (k === 'tags' || k === ratingKey) continue;
      const kind = inferKind(v, propertyTypes[k]);
      const normalized =
        kind === 'date'
          ? formatDateValue(v)
          : kind === 'list'
            ? Array.isArray(v)
              ? v.map(String)
              : v == null
                ? []
                : [String(v)]
            : kind === 'checkbox'
              ? Boolean(v)
              : v == null
                ? ''
                : String(v);
      list.push({ key: k, kind, value: normalized, initial: normalized });
    }
    return list;
  });

  const [newKey, setNewKey] = useState('');
  const [newKind, setNewKind] = useState<FieldKind>('text');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isUnreadChecked = inlineUnread || tags.some(isUnreadTag);

  const handleToggleUnread = () => {
    if (inlineUnread) return;
    if (isUnreadChecked) {
      setTags((prev) => prev.filter((t) => !isUnreadTag(t)));
    } else {
      setTags((prev) => [...prev, 'unread']);
    }
  };

  const handleAddTag = () => {
    const clean = newTagInput.replace(/^#/, '').trim();
    if (!clean) return;
    if (!tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTags((prev) => [...prev, clean]);
    }
    setNewTagInput('');
  };

  const handleRemoveTag = (tag: string) => {
    setTags((prev) => prev.filter((t) => t.toLowerCase() !== tag.toLowerCase()));
  };

  const handleAddProperty = () => {
    const key = newKey.trim();
    if (!key) {
      setError('Enter a property name.');
      return;
    }
    if (key === 'tags' || key === ratingKey || fields.some((f) => f.key === key)) {
      setError(`Property "${key}" already exists.`);
      return;
    }
    setError(null);
    const initialVal = newKind === 'checkbox' ? false : newKind === 'list' ? [] : '';
    setFields((prev) => [...prev, { key, kind: newKind, value: initialVal, initial: undefined }]);
    setNewKey('');
  };

  const handleFieldChange = (key: string, value: unknown) => {
    setFields((prev) => prev.map((f) => (f.key === key ? { ...f, value } : f)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const changes: Record<string, unknown> = {};

    const initialTags = normalizeTagList(parsed.properties.tags);
    if (
      tags.length !== initialTags.length ||
      tags.some((t, i) => t !== initialTags[i])
    ) {
      changes.tags = tags;
    }

    const initialRating = getNumericValue(parsed.properties[ratingKey]);
    const trimmedRating = rating.trim();
    const nextRating = trimmedRating === '' ? null : Number(trimmedRating);
    if (trimmedRating !== '' && !Number.isFinite(nextRating)) {
      setError(`"${ratingKey}" must be a number.`);
      return;
    }
    if (nextRating !== initialRating) {
      changes[ratingKey] = nextRating;
    }

    for (const f of fields) {
      if (JSON.stringify(f.value) === JSON.stringify(f.initial)) continue;
      if (f.kind === 'number') {
        const s = String(f.value ?? '').trim();
        if (s === '') {
          changes[f.key] = null;
        } else {
          const n = Number(s);
          if (!Number.isFinite(n)) {
            setError(`"${f.key}" must be a number.`);
            return;
          }
          changes[f.key] = n;
        }
      } else if (f.kind === 'list') {
        changes[f.key] = Array.isArray(f.value) ? f.value : [];
      } else if (f.kind === 'checkbox') {
        changes[f.key] = Boolean(f.value);
      } else {
        const s = String(f.value ?? '');
        changes[f.key] = s === '' ? null : s;
      }
    }

    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }

    // Validate patch before touching disk
    try {
      patchFrontmatter(source, changes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not patch frontmatter safely.');
      return;
    }

    setSaving(true);
    try {
      await onSave(changes, []);
      onClose();
    } catch (err) {
      setSaving(false);
      setError(err instanceof Error ? err.message : 'Failed to save properties.');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-panel properties-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="modal-header">
          <div>
            <h2>Properties</h2>
            <p className="modal-subtitle">{noteName}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {error && <div className="alert-error">{error}</div>}

          {/* Unread toggle (synced with tags, matching Leaf Reader) */}
          <label className="prop-checkbox-row">
            <input
              type="checkbox"
              checked={isUnreadChecked}
              disabled={inlineUnread || saving}
              onChange={handleToggleUnread}
            />
            <span>{inlineUnread ? 'Unread (inline #unread in note body)' : 'Unread'}</span>
          </label>

          {/* Quick 1–7 Rating bar */}
          <div className="prop-field">
            <label className="prop-label">{ratingKey}</label>
            <div className="rating-picker">
              {[1, 2, 3, 4, 5, 6, 7].map((n) => {
                const active = rating === String(n);
                return (
                  <button
                    key={n}
                    type="button"
                    className={`rating-pill ${active ? 'active' : ''}`}
                    onClick={() => setRating(active ? '' : String(n))}
                    disabled={saving}
                  >
                    {n}
                  </button>
                );
              })}
              {rating !== '' && (
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => setRating('')}
                  disabled={saving}
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Tags */}
          <div className="prop-field">
            <label className="prop-label">tags</label>
            <div className="tags-editor">
              <div className="tags-editor-chips">
                {tags.map((t) => (
                  <span key={t} className="tag-chip editable">
                    #{t}
                    <button
                      type="button"
                      className="tag-chip-remove"
                      onClick={() => handleRemoveTag(t)}
                      aria-label={`Remove #${t}`}
                      disabled={saving}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {parsed.inlineTags
                  .filter((t) => !tags.some((pt) => pt.toLowerCase() === t.toLowerCase()))
                  .map((t) => (
                    <span
                      key={`inline-${t}`}
                      className="tag-chip readonly"
                      title="Inline tag in note text"
                    >
                      #{t}
                    </span>
                  ))}
              </div>
              <div className="tags-add-row">
                <input
                  type="text"
                  className="text-input"
                  placeholder="Add tag and press Enter..."
                  value={newTagInput}
                  disabled={saving}
                  onChange={(e) => setNewTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddTag();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleAddTag}
                  disabled={saving}
                >
                  Add
                </button>
              </div>
              {suggestedTags.length > 0 && (
                <div className="tag-picker-chips" style={{ marginTop: 4 }}>
                  {suggestedTags.slice(0, 14).map((sTag) => {
                    const isActive = tags.some((t) => t.toLowerCase() === sTag.toLowerCase());
                    return (
                      <button
                        key={sTag}
                        type="button"
                        disabled={saving}
                        className={`tag-picker-option ${isActive ? 'active' : ''}`}
                        onClick={() =>
                          isActive
                            ? handleRemoveTag(sTag)
                            : setTags((prev) => [...prev, sTag])
                        }
                      >
                        {isActive && <Check size={11} />}
                        <span>#{sTag}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Remaining frontmatter properties */}
          {fields.map((field) => (
            <div key={field.key} className="prop-field">
              <label className="prop-label">{field.key}</label>
              {field.kind === 'checkbox' ? (
                <label className="prop-checkbox-row compact">
                  <input
                    type="checkbox"
                    checked={Boolean(field.value)}
                    disabled={saving}
                    onChange={(e) => handleFieldChange(field.key, e.target.checked)}
                  />
                  <span>{Boolean(field.value) ? 'Yes' : 'No'}</span>
                </label>
              ) : field.kind === 'date' ? (
                <input
                  type="date"
                  className="text-input"
                  value={String(field.value ?? '')}
                  disabled={saving}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              ) : field.kind === 'number' ? (
                <input
                  type="number"
                  step="any"
                  className="text-input"
                  value={String(field.value ?? '')}
                  disabled={saving}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              ) : field.kind === 'list' ? (
                <input
                  type="text"
                  className="text-input"
                  placeholder="Comma-separated items"
                  value={Array.isArray(field.value) ? field.value.join(', ') : String(field.value ?? '')}
                  disabled={saving}
                  onChange={(e) =>
                    handleFieldChange(
                      field.key,
                      e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    )
                  }
                />
              ) : (
                <input
                  type="text"
                  className="text-input"
                  value={String(field.value ?? '')}
                  disabled={saving}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              )}
            </div>
          ))}

          {/* Add new property */}
          <div className="prop-add-section">
            <label className="prop-label">Add new property</label>
            <div className="prop-add-row">
              <input
                type="text"
                className="text-input"
                placeholder="Property name"
                value={newKey}
                disabled={saving}
                onChange={(e) => setNewKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddProperty();
                  }
                }}
              />
              <select
                className="select-input"
                value={newKind}
                disabled={saving}
                onChange={(e) => setNewKind(e.target.value as FieldKind)}
              >
                <option value="text">Text</option>
                <option value="list">List</option>
                <option value="number">Number</option>
                <option value="checkbox">Checkbox</option>
                <option value="date">Date</option>
              </select>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleAddProperty}
                disabled={saving}
              >
                <Plus size={14} /> Add
              </button>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <span className="modal-footnote">
            Only changed YAML keys are patched; note body stays verbatim.
          </span>
          <div className="modal-footer-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Check size={15} /> {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
