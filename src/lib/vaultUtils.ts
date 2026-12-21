import type { ReadingProgress, ReaderSettings, TreeNode, VaultEntry } from '../types';
import { compareNatural } from './bases';

export function buildFileTree(entries: VaultEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  const sorted = [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return compareNatural(a.path, b.path);
  });

  const ensureDir = (dirPath: string): TreeNode => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split('/');
    const name = parts[parts.length - 1];
    const node: TreeNode = {
      name,
      path: dirPath,
      isDir: true,
      ext: '',
      children: [],
    };
    dirMap.set(dirPath, node);
    if (parts.length === 1) {
      root.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join('/'));
      parent.children!.push(node);
    }
    return node;
  };

  for (const entry of sorted) {
    if (entry.isDir) {
      ensureDir(entry.path);
      continue;
    }
    const node: TreeNode = {
      name: entry.name,
      path: entry.path,
      isDir: false,
      ext: entry.ext,
    };
    if (!entry.folder) {
      root.push(node);
    } else {
      const parent = ensureDir(entry.folder);
      parent.children!.push(node);
    }
  }

  const sortChildren = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return compareNatural(a.name, b.name);
    });
    for (const n of nodes) {
      if (n.children) sortChildren(n.children);
    }
  };
  sortChildren(root);
  return root;
}

export function filterFileTree(nodes: TreeNode[], query: string): TreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const result: TreeNode[] = [];
  for (const node of nodes) {
    if (node.isDir) {
      const children = filterFileTree(node.children ?? [], q);
      if (children.length > 0 || node.path.toLowerCase().includes(q)) {
        result.push({ ...node, children });
      }
    } else if (node.path.toLowerCase().includes(q) || node.name.toLowerCase().includes(q)) {
      result.push(node);
    }
  }
  return result;
}

/** Resolves an Obsidian wikilink or asset reference (e.g. `[[Home]]`, `[[Clippings.base]]`, `image.png`) to a vault path. */
export function resolveVaultTarget(
  rawTarget: string,
  entries: VaultEntry[],
  currentFolder = '',
): { path: string | null; heading: string | null } {
  const [targetPart, headingPart] = rawTarget.split('#');
  const clean = targetPart.trim().replace(/^\/+/, '');
  const heading = headingPart?.trim() || null;
  if (!clean) return { path: null, heading };

  const files = entries.filter((e) => !e.isDir);
  const lower = clean.toLowerCase();
  const hasExt = /\.[a-z0-9]{1,8}$/i.test(clean);

  // 1. Exact full path match
  const exact = files.find(
    (f) => f.path.toLowerCase() === lower || (!hasExt && f.path.toLowerCase() === `${lower}.md`),
  );
  if (exact) return { path: exact.path, heading };

  // 2. Relative to current folder
  if (currentFolder) {
    const rel = `${currentFolder}/${clean}`.toLowerCase();
    const relMatch = files.find(
      (f) => f.path.toLowerCase() === rel || (!hasExt && f.path.toLowerCase() === `${rel}.md`),
    );
    if (relMatch) return { path: relMatch.path, heading };
  }

  // 3. Basename or filename match anywhere in vault (Obsidian shortest-path resolution)
  const candidates = files.filter((f) => {
    if (hasExt) return f.name.toLowerCase() === lower || f.path.toLowerCase().endsWith(`/${lower}`);
    return (
      f.basename.toLowerCase() === lower ||
      f.name.toLowerCase() === `${lower}.md` ||
      f.path.toLowerCase().endsWith(`/${lower}.md`)
    );
  });

  if (candidates.length > 0) {
    // Prefer .md / .base files, or attachments folder for images, and shorter paths
    candidates.sort((a, b) => a.path.length - b.path.length);
    return { path: candidates[0].path, heading };
  }

  return { path: null, heading };
}

/** Finds the primary Clippings.base, Rated.base, and Clippings folder in the vault. */
export function detectClippingsLayout(entries: VaultEntry[]): {
  clippingsBasePath: string | null;
  ratedBasePath: string | null;
  clippingsFolder: string | null;
} {
  const files = entries.filter((e) => !e.isDir);
  const baseFiles = files.filter((f) => f.ext === 'base');

  const clippingsBase =
    baseFiles.find((f) => f.path.toLowerCase() === 'areas/tasks/clippings.base') ??
    baseFiles.find((f) => f.name.toLowerCase() === 'clippings.base') ??
    null;

  const ratedBase =
    baseFiles.find((f) => f.path.toLowerCase() === 'rated.base') ??
    baseFiles.find((f) => f.name.toLowerCase() === 'rated.base') ??
    null;

  const dirs = entries.filter((e) => e.isDir);
  const clippingsDir =
    dirs.find((d) => d.path.toLowerCase() === 'resources/clippings') ??
    dirs.find((d) => d.name.toLowerCase() === 'clippings') ??
    null;

  return {
    clippingsBasePath: clippingsBase?.path ?? null,
    ratedBasePath: ratedBase?.path ?? null,
    clippingsFolder: clippingsDir?.path ?? null,
  };
}

// --- Local Preferences, Reading Progress & Recents ---

const SETTINGS_KEY = 'leaf-web:settings:v2';
const LEGACY_SETTINGS_KEY = 'leaf-web:settings:v1';
const PROGRESS_PREFIX = 'leaf-web:progress:v1:';
const RECENT_PREFIX = 'leaf-web:recent:v1:';

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'paper',
  font: 'sans',
  fontSize: 16,
  lineWidth: 700,
};

export function loadReaderSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      return { ...DEFAULT_READER_SETTINGS, ...JSON.parse(raw) };
    }
    const legacyRaw = localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as Partial<ReaderSettings>;
      return {
        ...DEFAULT_READER_SETTINGS,
        theme: legacy.theme ?? DEFAULT_READER_SETTINGS.theme,
        lineWidth: legacy.lineWidth ?? DEFAULT_READER_SETTINGS.lineWidth,
      };
    }
    return DEFAULT_READER_SETTINGS;
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}

export function saveReaderSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota errors
  }
}

export function loadProgressMap(vaultId: string): Record<string, ReadingProgress> {
  try {
    const raw = localStorage.getItem(PROGRESS_PREFIX + vaultId);
    return raw ? (JSON.parse(raw) as Record<string, ReadingProgress>) : {};
  } catch {
    return {};
  }
}

export function saveNoteProgress(
  vaultId: string,
  path: string,
  percent: number,
  scrollTop: number,
): Record<string, ReadingProgress> {
  const map = loadProgressMap(vaultId);
  map[path] = {
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    scrollTop: Math.max(0, Math.round(scrollTop)),
    updatedAt: Date.now(),
  };
  try {
    localStorage.setItem(PROGRESS_PREFIX + vaultId, JSON.stringify(map));
  } catch {
    // ignore
  }
  return map;
}

export function loadRecentPaths(vaultId: string): string[] {
  try {
    const raw = localStorage.getItem(RECENT_PREFIX + vaultId);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

export function recordRecentPath(vaultId: string, path: string): string[] {
  const list = loadRecentPaths(vaultId).filter((p) => p !== path);
  list.unshift(path);
  const trimmed = list.slice(0, 50);
  try {
    localStorage.setItem(RECENT_PREFIX + vaultId, JSON.stringify(trimmed));
  } catch {
    // ignore
  }
  return trimmed;
}

export function extractDomain(url: unknown): string {
  if (typeof url !== 'string' || !url.trim()) return '';
  try {
    const u = new URL(url.trim());
    return u.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function stripWikilinkBrackets(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(stripWikilinkBrackets).filter(Boolean).join(', ');
  }
  if (value == null) return '';
  return String(value).replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target, alias) => alias || target);
}

/** Returns true if a click event should let the browser open the link in a new tab/window. */
export function isModifiedClick(e: {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
}): boolean {
  return Boolean(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.button !== undefined && e.button !== 0));
}

