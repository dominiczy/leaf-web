import type {
  DailyNotesConfig,
  FileReadResult,
  NoteMetadata,
  PropertyTypesMap,
  VaultAdapter,
  VaultEntry,
  WriteResult,
} from '../../types';

export interface ServerConfig {
  mode: 'server';
  vaultName: string;
  version: string;
  /** The server also provides messages and the calendar. */
  dashboard?: boolean;
}

export async function probeServerConfig(): Promise<ServerConfig | null> {
  try {
    const res = await fetch('./api/config', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<ServerConfig>;
    if (data.mode === 'server' && data.vaultName) {
      return data as ServerConfig;
    }
    return null;
  } catch {
    return null;
  }
}

export class ServerAdapter implements VaultAdapter {
  readonly mode = 'server' as const;
  readonly vaultName: string;
  readonly vaultId: string;
  readonly canWrite = true;

  constructor(config: ServerConfig) {
    this.vaultName = config.vaultName;
    this.vaultId = `server:${config.vaultName}`;
  }

  async listEntries(): Promise<VaultEntry[]> {
    const res = await fetch('./api/tree', { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to load vault files from local server.');
    const data = (await res.json()) as { entries: VaultEntry[] };
    return data.entries;
  }

  async readFile(path: string): Promise<FileReadResult> {
    const res = await fetch(`./api/file?path=${encodeURIComponent(path)}`, { cache: 'no-store' });
    if (!res.ok) {
      const msg = await res.text().catch(() => 'Failed to read file');
      throw new Error(msg || 'Failed to read file');
    }
    return (await res.json()) as FileReadResult;
  }

  async writeFile(path: string, content: string, expectedMtime?: number): Promise<WriteResult> {
    const res = await fetch(`./api/file?path=${encodeURIComponent(path)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, expectedMtime }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || 'Failed to save file');
    }
    return (await res.json()) as WriteResult;
  }

  async createFile(path: string, content = ''): Promise<WriteResult> {
    const res = await fetch('./api/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || 'Failed to create file');
    }
    return (await res.json()) as WriteResult;
  }

  async createFolder(path: string): Promise<void> {
    const res = await fetch('./api/mkdir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || 'Failed to create folder');
    }
  }

  async moveFile(fromPath: string, toPath: string): Promise<void> {
    const res = await fetch('./api/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromPath, to: toPath }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || 'Failed to move file');
    }
  }

  async deleteFile(path: string): Promise<void> {
    const res = await fetch(`./api/file?path=${encodeURIComponent(path)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || 'Failed to delete file');
    }
  }

  async getAssetUrl(path: string): Promise<string | null> {
    return `./api/asset?path=${encodeURIComponent(path)}`;
  }

  async readPropertyTypes(): Promise<PropertyTypesMap> {
    try {
      const res = await fetch('./api/types', { cache: 'no-store' });
      if (!res.ok) return {};
      const data = (await res.json()) as { types?: PropertyTypesMap };
      return data.types ?? {};
    } catch {
      return {};
    }
  }

  async readDailyNotesConfig(): Promise<DailyNotesConfig> {
    try {
      const res = await fetch('./api/daily-config', { cache: 'no-store' });
      if (!res.ok) return { folder: '', template: '', format: 'YYYY-MM-DD' };
      const data = (await res.json()) as Partial<DailyNotesConfig>;
      return {
        folder: data.folder ?? '',
        template: data.template ?? '',
        format: data.format ?? 'YYYY-MM-DD',
      };
    } catch {
      return { folder: '', template: '', format: 'YYYY-MM-DD' };
    }
  }

  async indexNotes(
    _entries: VaultEntry[],
    options?: {
      folderPrefix?: string;
      onProgress?: (indexed: number, total: number, partial: NoteMetadata[]) => void;
      signal?: AbortSignal;
    },
  ): Promise<NoteMetadata[]> {
    const qs = options?.folderPrefix
      ? `?folder=${encodeURIComponent(options.folderPrefix)}`
      : '';
    const res = await fetch(`./api/index${qs}`, {
      cache: 'no-store',
      signal: options?.signal,
    });
    if (!res.ok) throw new Error('Failed to index vault notes.');
    const data = (await res.json()) as { notes: NoteMetadata[] };
    options?.onProgress?.(data.notes.length, data.notes.length, data.notes);
    return data.notes;
  }
}
