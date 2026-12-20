import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Database,
  File,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Search,
  X,
} from 'lucide-react';
import type { TreeNode, VaultEntry } from '../types';
import { buildFileTree, filterFileTree, isModifiedClick } from '../lib/vaultUtils';
import { buildNoteHref } from '../lib/markdown';

interface FileTreePaneProps {
  entries: VaultEntry[];
  activePath: string | null;
  scanning?: boolean;
  onSelectFile: (path: string) => void;
  onExpandFolder?: (dirPath: string) => void;
  onCreateFile: (path: string) => Promise<void>;
  onCreateFolder: (path: string) => Promise<void>;
  onMoveFile: (fromPath: string, toPath: string) => Promise<void>;
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);

export function FileTreePane({
  entries,
  activePath,
  scanning,
  onSelectFile,
  onExpandFolder,
  onCreateFile,
  onCreateFolder,
  onMoveFile,
}: FileTreePaneProps) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [loadingDir, setLoadingDir] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string>('');
  const [creating, setCreating] = useState<'file' | 'folder' | null>(null);
  const [createName, setCreateName] = useState('');
  const [draggedPath, setDraggedPath] = useState<string | null>(null);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);

  const tree = useMemo(() => buildFileTree(entries), [entries]);
  const visibleTree = useMemo(() => filterFileTree(tree, query), [tree, query]);

  const toggleDir = (dirPath: string) => {
    setSelectedFolder(dirPath);
    const willExpand = !expanded.has(dirPath);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
    if (willExpand && onExpandFolder) {
      setLoadingDir(dirPath);
      Promise.resolve(onExpandFolder(dirPath)).finally(() => {
        setLoadingDir((cur) => (cur === dirPath ? null : cur));
      });
    }
  };

  const startCreate = (kind: 'file' | 'folder') => {
    setCreating(kind);
    setCreateName(selectedFolder ? `${selectedFolder}/` : '');
  };

  const confirmCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = createName.trim().replace(/^\/+|\/+$/g, '');
    if (!raw) {
      setCreating(null);
      return;
    }
    if (creating === 'file') {
      const finalPath = /\.[a-z0-9]+$/i.test(raw) ? raw : `${raw}.md`;
      await onCreateFile(finalPath);
    } else if (creating === 'folder') {
      await onCreateFolder(raw);
    }
    setCreating(null);
    setCreateName('');
  };

  const handleDropOnFolder = async (folderPath: string) => {
    setDropTargetFolder(null);
    if (!draggedPath) return;
    const fileName = draggedPath.split('/').pop();
    if (!fileName) return;
    const targetPath = folderPath ? `${folderPath}/${fileName}` : fileName;
    if (targetPath === draggedPath) return;
    setDraggedPath(null);
    await onMoveFile(draggedPath, targetPath);
  };

  const renderNode = (node: TreeNode, depth: number) => {
    const isExpanded = query.trim().length > 0 || expanded.has(node.path);

    if (node.isDir) {
      const isSelected = selectedFolder === node.path;
      const isDropOver = dropTargetFolder === node.path;
      return (
        <div key={node.path}>
          <div
            className={`tree-row dir ${isSelected ? 'selected-folder' : ''} ${isDropOver ? 'drop-over' : ''}`}
            style={{ paddingLeft: 10 + depth * 14 }}
            onClick={() => toggleDir(node.path)}
            onDragOver={(e) => {
              if (!draggedPath) return;
              e.preventDefault();
              setDropTargetFolder(node.path);
            }}
            onDragLeave={() => {
              if (dropTargetFolder === node.path) setDropTargetFolder(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              void handleDropOnFolder(node.path);
            }}
          >
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {isExpanded ? (
              <FolderOpen size={14} className="tree-icon folder-icon" />
            ) : (
              <Folder size={14} className="tree-icon folder-icon" />
            )}
            <span className="tree-label">{node.name}</span>
            {loadingDir === node.path && <span className="muted" style={{ fontSize: 11 }}>…</span>}
          </div>
          {isExpanded && node.children?.map((child) => renderNode(child, depth + 1))}
        </div>
      );
    }

    const isActive = activePath === node.path;
    const isBase = node.ext === 'base';
    const isMd = node.ext === 'md';
    const isImg = IMAGE_EXTS.has(node.ext);
    const label = isMd ? node.name.slice(0, -3) : node.name;
    const href = buildNoteHref(node.path);

    return (
      <a
        key={node.path}
        href={href}
        draggable
        className={`tree-row file ${isActive ? 'active' : ''}`}
        style={{ paddingLeft: 24 + depth * 14 }}
        onDragStart={() => setDraggedPath(node.path)}
        onDragEnd={() => {
          setDraggedPath(null);
          setDropTargetFolder(null);
        }}
        onClick={(e) => {
          if (isModifiedClick(e)) return;
          e.preventDefault();
          onSelectFile(node.path);
        }}
        title={node.path}
      >
        {isBase ? (
          <Database size={14} className="tree-icon base-icon" />
        ) : isMd ? (
          <FileText size={14} className="tree-icon" />
        ) : isImg ? (
          <ImageIcon size={14} className="tree-icon muted-icon" />
        ) : (
          <File size={14} className="tree-icon muted-icon" />
        )}
        <span className="tree-label">{label}</span>
      </a>
    );
  };

  return (
    <div className="sidebar-pane">
      <div className="tree-toolbar">
        <div className="search-input-wrap grow">
          <Search size={14} className="muted-icon" />
          <input
            type="text"
            placeholder="Filter files…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="icon-btn-xs"
              onClick={() => setQuery('')}
              aria-label="Clear filter"
            >
              <X size={13} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="icon-btn"
          title="New Markdown note"
          onClick={() => startCreate('file')}
        >
          <FilePlus size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="New folder"
          onClick={() => startCreate('folder')}
        >
          <FolderPlus size={15} />
        </button>
      </div>

      {creating && (
        <form className="inline-create-form" onSubmit={confirmCreate}>
          <input
            autoFocus
            type="text"
            className="text-input compact"
            placeholder={creating === 'file' ? 'Folder/Note name.md' : 'Folder name'}
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setCreating(null);
            }}
          />
          <button type="submit" className="btn btn-primary btn-xs">
            Create
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => setCreating(null)}
          >
            Cancel
          </button>
        </form>
      )}

      {scanning && (
        <div className="pane-meta-row">
          <span>Scanning vault folders… ({entries.length} items)</span>
        </div>
      )}

      <div
        className="file-tree-scroll"
        onDragOver={(e) => {
          if (draggedPath) e.preventDefault();
        }}
        onDrop={(e) => {
          if (e.target === e.currentTarget && draggedPath) {
            e.preventDefault();
            void handleDropOnFolder('');
          }
        }}
      >
        {visibleTree.length === 0 ? (
          <div className="empty-inline">
            {scanning ? 'Loading vault files…' : 'No matching files.'}
          </div>
        ) : (
          visibleTree.map((node) => renderNode(node, 0))
        )}
      </div>
    </div>
  );
}
