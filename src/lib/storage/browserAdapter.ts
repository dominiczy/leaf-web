import type {
  DailyNotesConfig,
  FileReadResult,
  NoteMetadata,
  PropertyTypesMap,
  VaultAdapter,
  VaultEntry,
  WriteResult,
} from '../../types';
import { buildNoteMetadata } from '../frontmatter';
import { loadCachedIndex, saveCachedIndex } from './idb';

const IGNORED_NAMES = new Set([
  '.DS_Store',
  '.git',
  '.obsidian',
  '.trash',
  'node_modules',
  '.playwright-cli',
  '.playwright-mcp',
  '.triage-backups',
  '.claude',
]);

function splitPath(filePath: string): {
  folder: string;
  name: string;
  basename: string;
  ext: string;
} {
  const clean = filePath.replace(/^\/+|\/+$/g, '');
  const idx = clean.lastIndexOf('/');
  const folder = idx >= 0 ? clean.slice(0, idx) : '';
  const name = idx >= 0 ? clean.slice(idx + 1) : clean;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const basename = dot > 0 ? name.slice(0, dot) : name;
  return { folder, name, basename, ext };
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Browsidian-style File System Access API adapter.
 *
 * Crucial browser safety rules (learned from blamouche/browsidian & Leaf Reader):
 * 1. NEVER retain thousands of FileSystemFileHandle/DirectoryHandle objects in memory
 *    (each holds a Chromium IPC pipe). Resolve handles on demand via getDirHandleByPath /
 *    getFileHandleByPath and let GC release them immediately.
 * 2. NEVER crawl the entire vault on startup. List only the single directory requested
 *    (`listDir("")` on boot, then `listDir(dir)` lazily on folder expand).
 * 3. Read/index notes gently in small batches (concurrency 3, yielding between batches)
 *    with IndexedDB (mtime, size) caching so repeat visits perform 0 file reads.
 */
export class BrowserFSAdapter implements VaultAdapter {
  readonly mode = 'browser' as const;
  readonly vaultName: string;
  readonly vaultId: string;
  readonly canWrite = true;

  private root: FileSystemDirectoryHandle;
  private assetUrls = new Map<string, string>();
  private memoryCache: Record<string, NoteMetadata> | null = null;

  constructor(root: FileSystemDirectoryHandle) {
    this.root = root;
    this.vaultName = root.name;
    this.vaultId = `fs:${root.name}`;
  }

  static isSupported(): boolean {
    return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
  }

  static async verifyPermission(
    handle: FileSystemDirectoryHandle,
    write = true,
  ): Promise<boolean> {
    const opts = { mode: write ? ('readwrite' as const) : ('read' as const) };
    const h = handle as FileSystemDirectoryHandle & {
      queryPermission?: (o: { mode: string }) => Promise<string>;
      requestPermission?: (o: { mode: string }) => Promise<string>;
    };
    if (h.queryPermission && (await h.queryPermission(opts)) === 'granted') {
      return true;
    }
    if (h.requestPermission && (await h.requestPermission(opts)) === 'granted') {
      return true;
    }
    return false;
  }

  private async getDirHandleByPath(
    dirPath: string,
    create = false,
  ): Promise<FileSystemDirectoryHandle> {
    const clean = dirPath.replace(/^\/+|\/+$/g, '');
    let current = this.root;
    if (!clean) return current;
    for (const part of clean.split('/').filter(Boolean)) {
      current = await current.getDirectoryHandle(part, { create });
    }
    return current;
  }

  private async getFileHandleByPath(
    filePath: string,
    create = false,
  ): Promise<FileSystemFileHandle> {
    const parts = filePath.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) throw new Error('Invalid file path');
    const dir = await this.getDirHandleByPath(parts.join('/'), create);
    return await dir.getFileHandle(fileName, { create });
  }

  /** Lists ONE directory only (exact Browsidian pattern — fast and never leaks handles). */
  async listDir(dirPath: string): Promise<VaultEntry[]> {
    const clean = dirPath.replace(/^\/+|\/+$/g, '');
    const dirHandle = await this.getDirHandleByPath(clean, false);
    const iterable = dirHandle as FileSystemDirectoryHandle & {
      entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
    };
    const entries: VaultEntry[] = [];
    for await (const [name, handle] of iterable.entries()) {
      if (!name || name.startsWith('.') || IGNORED_NAMES.has(name)) continue;
      const fullPath = clean ? `${clean}/${name}` : name;
      if (handle.kind === 'directory') {
        entries.push({
          path: fullPath,
          name,
          basename: name,
          folder: clean,
          ext: '',
          isDir: true,
          ctime: 0,
          mtime: 0,
          size: 0,
        });
      } else {
        const { basename, ext } = splitPath(fullPath);
        entries.push({
          path: fullPath,
          name,
          basename,
          folder: clean,
          ext,
          isDir: false,
          ctime: 0,
          mtime: 0,
          size: 0,
        });
      }
    }
    return entries;
  }

  /**
   * Lists ONLY root directory immediately (Browsidian-fast: 1 directory call).
   * Subdirectories are loaded lazily on expand or scoped on demand.
   */
  async listEntries(): Promise<VaultEntry[]> {
    return this.listDir('');
  }

  /**
   * Gently lists `.md` and `.base` files inside specific folders (e.g. `Resources/Clippings`
   * or `Areas/Journal`), skipping heavy folders like `attachments` and `Resources/Chats`.
   */
  async listFolderRecursive(
    dirPath: string,
    options?: { maxDepth?: number; signal?: AbortSignal; skipFolders?: Set<string> },
  ): Promise<VaultEntry[]> {
    const maxDepth = options?.maxDepth ?? 3;
    const skip = options?.skipFolders ?? new Set(['attachments', 'resources/chats']);
    const collected: VaultEntry[] = [];

    const walk = async (cur: string, depth: number) => {
      if (options?.signal?.aborted) return;
      let children: VaultEntry[];
      try {
        children = await this.listDir(cur);
      } catch {
        return;
      }
      for (const child of children) {
        if (options?.signal?.aborted) return;
        collected.push(child);
        if (child.isDir && depth < maxDepth) {
          if (skip.has(child.path.toLowerCase())) continue;
          await yieldToMain();
          await walk(child.path, depth + 1);
        }
      }
    };

    await walk(dirPath.replace(/^\/+|\/+$/g, ''), 0);
    return collected;
  }

  async readFile(path: string): Promise<FileReadResult> {
    const handle = await this.getFileHandleByPath(path, false);
    const file = await handle.getFile();
    const content = await file.text();
    return {
      path,
      content,
      mtime: file.lastModified,
      ctime: file.lastModified,
      size: file.size,
    };
  }

  async writeFile(path: string, content: string, expectedMtime?: number): Promise<WriteResult> {
    const handle = await this.getFileHandleByPath(path, false);
    if (expectedMtime !== undefined) {
      const current = await handle.getFile();
      if (Math.abs(current.lastModified - expectedMtime) > 1000) {
        throw new Error(
          'This note was modified outside Leaf Web since you opened it. Reload before saving.',
        );
      }
    }
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
    const updated = await handle.getFile();
    return { mtime: updated.lastModified, size: updated.size };
  }

  async createFile(path: string, content = ''): Promise<WriteResult> {
    const handle = await this.getFileHandleByPath(path, true);
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
    const file = await handle.getFile();
    return { mtime: file.lastModified, size: file.size };
  }

  async createFolder(path: string): Promise<void> {
    await this.getDirHandleByPath(path, true);
  }

  async moveFile(fromPath: string, toPath: string): Promise<void> {
    const { content } = await this.readFile(fromPath);
    await this.createFile(toPath, content);
    await this.deleteFile(fromPath);
  }

  async deleteFile(path: string): Promise<void> {
    const parts = path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) return;
    const dir = await this.getDirHandleByPath(parts.join('/'), false);
    await dir.removeEntry(fileName);
  }

  async getAssetUrl(path: string): Promise<string | null> {
    const cached = this.assetUrls.get(path);
    if (cached) return cached;
    try {
      const handle = await this.getFileHandleByPath(path, false);
      const file = await handle.getFile();
      const url = URL.createObjectURL(file);
      this.assetUrls.set(path, url);
      return url;
    } catch {
      return null;
    }
  }

  async readPropertyTypes(): Promise<PropertyTypesMap> {
    try {
      const obsDir = await this.root.getDirectoryHandle('.obsidian', { create: false });
      const typesFile = await obsDir.getFileHandle('types.json', { create: false });
      const file = await typesFile.getFile();
      const parsed = JSON.parse(await file.text()) as { types?: PropertyTypesMap };
      return parsed.types ?? {};
    } catch {
      return {};
    }
  }

  async readDailyNotesConfig(): Promise<DailyNotesConfig> {
    try {
      const obsDir = await this.root.getDirectoryHandle('.obsidian', { create: false });
      const dailyFile = await obsDir.getFileHandle('daily-notes.json', { create: false });
      const file = await dailyFile.getFile();
      const parsed = JSON.parse(await file.text()) as Partial<DailyNotesConfig>;
      return {
        folder: parsed.folder ?? '',
        template: parsed.template ?? '',
        format: parsed.format ?? 'YYYY-MM-DD',
      };
    } catch {
      return { folder: '', template: '', format: 'YYYY-MM-DD' };
    }
  }

  updateCachedNote(note: NoteMetadata): void {
    if (!this.memoryCache) this.memoryCache = {};
    this.memoryCache[note.path] = note;
    void saveCachedIndex(this.vaultId, this.memoryCache);
  }

  async loadCachedNotes(): Promise<NoteMetadata[]> {
    if (!this.memoryCache) {
      this.memoryCache = await loadCachedIndex(this.vaultId);
    }
    return Object.values(this.memoryCache).filter((n) => Array.isArray(n.tasks));
  }

  /**
   * Gently indexes a bounded set of Markdown notes (e.g. a single folder like Resources/Clippings)
   * with low concurrency (3) + main-thread yields so the browser NEVER stalls.
   */
  async indexNotes(
    entries: VaultEntry[],
    options?: {
      folderPrefix?: string;
      onProgress?: (indexed: number, total: number, partial: NoteMetadata[]) => void;
      signal?: AbortSignal;
    },
  ): Promise<NoteMetadata[]> {
    if (!this.memoryCache) {
      this.memoryCache = await loadCachedIndex(this.vaultId);
    }
    const cache = this.memoryCache;
    const prefix = options?.folderPrefix?.replace(/^\/+|\/+$/g, '') ?? '';

    const targets = entries.filter((e) => {
      if (e.isDir || e.ext !== 'md') return false;
      if (!prefix) return true;
      return e.folder === prefix || e.folder.startsWith(`${prefix}/`);
    });

    // Publish any cached notes immediately so the shelf populates right away
    const preCached: NoteMetadata[] = [];
    for (const entry of targets) {
      const c = cache[entry.path];
      if (c && Array.isArray(c.tasks)) preCached.push(c);
    }
    if (preCached.length > 0 && options?.onProgress && !options.signal?.aborted) {
      options.onProgress(preCached.length, targets.length, preCached);
    }

    const results: NoteMetadata[] = [];
    let dirty = false;
    let lastEmit = performance.now();
    // Low concurrency (3) + yield between batches keeps Chromium's FS IPC responsive
    const CONCURRENCY = 3;

    try {
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        if (options?.signal?.aborted) break;
        const chunk = targets.slice(i, i + CONCURRENCY);
        const batch = await Promise.all(
          chunk.map(async (entry): Promise<NoteMetadata> => {
            try {
              const handle = await this.getFileHandleByPath(entry.path, false);
              const file = await handle.getFile();
              const mtime = file.lastModified;
              const size = file.size;
              const cached = cache[entry.path];
              if (
                cached &&
                cached.mtime === mtime &&
                cached.size === size &&
                Array.isArray(cached.tasks)
              ) {
                return cached;
              }
              // Guard against multi-megabyte generated files stalling the renderer
              if (size > 2 * 1024 * 1024) {
                const meta: NoteMetadata = {
                  ...entry,
                  ctime: mtime,
                  mtime,
                  size,
                  properties: {},
                  tags: [],
                  propertyTags: [],
                  inlineTags: [],
                  links: [],
                  tasks: [],
                  title: entry.basename,
                  created: '',
                };
                cache[entry.path] = meta;
                dirty = true;
                return meta;
              }
              const text = await file.text();
              const meta = buildNoteMetadata(
                { ...entry, ctime: mtime, mtime, size },
                text,
              );
              cache[entry.path] = meta;
              dirty = true;
              return meta;
            } catch {
              return {
                ...entry,
                properties: {},
                tags: [],
                propertyTags: [],
                inlineTags: [],
                links: [],
                tasks: [],
                title: entry.basename,
                created: '',
                problem: 'Cannot read file',
              };
            }
          }),
        );
        results.push(...batch);
        await yieldToMain();
        const now = performance.now();
        if (options?.onProgress && (now - lastEmit > 350 || results.length === targets.length)) {
          lastEmit = now;
          options.onProgress(results.length, targets.length, [...results]);
        }
      }
    } finally {
      // Save completed work even if aborted (Leaf Reader pattern)
      if (dirty) {
        void saveCachedIndex(this.vaultId, cache);
      }
    }
    return results;
  }
}
