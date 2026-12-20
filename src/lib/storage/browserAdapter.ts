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

const IGNORED_DIRS = new Set([
  '.git',
  '.obsidian',
  '.trash',
  'node_modules',
  '.playwright-cli',
  '.playwright-mcp',
  '.triage-backups',
  '.claude',
]);

function splitPath(filePath: string): { folder: string; name: string; basename: string; ext: string } {
  const clean = filePath.replace(/^\/+|\/+$/g, '');
  const idx = clean.lastIndexOf('/');
  const folder = idx >= 0 ? clean.slice(0, idx) : '';
  const name = idx >= 0 ? clean.slice(idx + 1) : clean;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const basename = dot > 0 ? name.slice(0, dot) : name;
  return { folder, name, basename, ext };
}

export class BrowserFSAdapter implements VaultAdapter {
  readonly mode = 'browser' as const;
  readonly vaultName: string;
  readonly vaultId: string;
  readonly canWrite = true;

  private root: FileSystemDirectoryHandle;
  private fileHandles = new Map<string, FileSystemFileHandle>();
  private dirHandles = new Map<string, FileSystemDirectoryHandle>();
  private assetUrls = new Map<string, string>();
  private memoryCache: Record<string, NoteMetadata> | null = null;

  constructor(root: FileSystemDirectoryHandle) {
    this.root = root;
    this.vaultName = root.name;
    this.vaultId = `fs:${root.name}`;
    this.dirHandles.set('', root);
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

  async listEntries(): Promise<VaultEntry[]> {
    this.fileHandles.clear();
    this.dirHandles.clear();
    this.dirHandles.set('', this.root);
    const entries: VaultEntry[] = [];

    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      const iterable = dir as FileSystemDirectoryHandle & {
        entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
      };
      for await (const [name, handle] of iterable.entries()) {
        if (name.startsWith('.') || IGNORED_DIRS.has(name)) continue;
        const fullPath = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'directory') {
          const subDir = handle as FileSystemDirectoryHandle;
          this.dirHandles.set(fullPath, subDir);
          const { folder } = splitPath(fullPath);
          entries.push({
            path: fullPath,
            name,
            basename: name,
            folder,
            ext: '',
            isDir: true,
            ctime: 0,
            mtime: 0,
            size: 0,
          });
          await walk(subDir, fullPath);
        } else {
          const fileHandle = handle as FileSystemFileHandle;
          this.fileHandles.set(fullPath, fileHandle);
          const { folder, basename, ext } = splitPath(fullPath);
          // Avoid calling getFile() on every attachment during initial tree scan;
          // stat is fetched lazily during indexing or file read.
          entries.push({
            path: fullPath,
            name,
            basename,
            folder,
            ext,
            isDir: false,
            ctime: 0,
            mtime: 0,
            size: 0,
          });
        }
      }
    };

    await walk(this.root, '');
    return entries;
  }

  private async resolveFileHandle(path: string, create = false): Promise<FileSystemFileHandle> {
    if (!create) {
      const cached = this.fileHandles.get(path);
      if (cached) return cached;
    }
    const parts = path.split('/').filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) throw new Error('Invalid file path');
    let dir = this.root;
    for (const part of parts) {
      dir = await dir.getDirectoryHandle(part, { create });
    }
    const handle = await dir.getFileHandle(fileName, { create });
    this.fileHandles.set(path, handle);
    return handle;
  }

  async readFile(path: string): Promise<FileReadResult> {
    const handle = await this.resolveFileHandle(path, false);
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
    const handle = await this.resolveFileHandle(path, false);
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
    const handle = await this.resolveFileHandle(path, true);
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
    const file = await handle.getFile();
    return { mtime: file.lastModified, size: file.size };
  }

  async createFolder(path: string): Promise<void> {
    const parts = path.split('/').filter(Boolean);
    let dir = this.root;
    let built = '';
    for (const part of parts) {
      dir = await dir.getDirectoryHandle(part, { create: true });
      built = built ? `${built}/${part}` : part;
      this.dirHandles.set(built, dir);
    }
  }

  async moveFile(fromPath: string, toPath: string): Promise<void> {
    const { content } = await this.readFile(fromPath);
    await this.createFile(toPath, content);
    await this.deleteFile(fromPath);
  }

  async deleteFile(path: string): Promise<void> {
    const parts = path.split('/').filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) return;
    let dir = this.root;
    for (const part of parts) {
      dir = await dir.getDirectoryHandle(part, { create: false });
    }
    await dir.removeEntry(fileName);
    this.fileHandles.delete(path);
  }

  async getAssetUrl(path: string): Promise<string | null> {
    const cached = this.assetUrls.get(path);
    if (cached) return cached;
    try {
      const handle = await this.resolveFileHandle(path, false);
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

    const results: NoteMetadata[] = [];
    let dirty = false;
    let lastEmit = performance.now();
    const CONCURRENCY = 16;

    for (let i = 0; i < targets.length; i += CONCURRENCY) {
      if (options?.signal?.aborted) break;
      const chunk = targets.slice(i, i + CONCURRENCY);
      const batch = await Promise.all(
        chunk.map(async (entry): Promise<NoteMetadata> => {
          try {
            const handle = await this.resolveFileHandle(entry.path, false);
            const file = await handle.getFile();
            const mtime = file.lastModified;
            const size = file.size;
            const cached = cache[entry.path];
            if (cached && cached.mtime === mtime && cached.size === size && Array.isArray(cached.tasks)) {
              return cached;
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
      const now = performance.now();
      if (options?.onProgress && (now - lastEmit > 200 || results.length === targets.length)) {
        lastEmit = now;
        options.onProgress(results.length, targets.length, [...results]);
      }
    }

    if (dirty) {
      await saveCachedIndex(this.vaultId, cache);
    }
    return results;
  }
}
