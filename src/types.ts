export type VaultMode = 'server' | 'browser' | 'demo';

export interface VaultEntry {
  path: string;
  name: string;
  basename: string;
  folder: string;
  ext: string;
  isDir: boolean;
  ctime: number;
  mtime: number;
  size: number;
}

export interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  ext: string;
  children?: TreeNode[];
}

export type TaskStatusType = 'TODO' | 'DONE' | 'IN_PROGRESS' | 'CANCELLED' | 'NON_TASK';

export interface VaultTask {
  id: string;
  path: string;
  lineNumber: number;
  indent: number;
  parentLine: number | null;
  heading: string;
  statusSymbol: string;
  statusType: TaskStatusType;
  isDone: boolean;
  rawLine: string;
  description: string;
  tags: string[];
  due: string | null;
  scheduled: string | null;
  start: string | null;
  created: string | null;
  done: string | null;
  cancelled: string | null;
  priority: number; // 0=highest, 1=high, 2=medium, 3=normal, 4=low, 5=lowest
}

export interface NoteMetadata {
  path: string;
  name: string;
  basename: string;
  folder: string;
  ext: string;
  ctime: number;
  mtime: number;
  size: number;
  properties: Record<string, unknown>;
  tags: string[];
  propertyTags: string[];
  inlineTags: string[];
  links: string[];
  tasks: VaultTask[];
  title: string;
  created: string;
  problem?: string;
}

export interface DailyNotesConfig {
  folder: string;
  template: string;
  format: string;
}

export interface FileReadResult {
  path: string;
  content: string;
  mtime: number;
  ctime: number;
  size: number;
}

export interface WriteResult {
  mtime: number;
  size: number;
}

export interface PropertyTypesMap {
  [key: string]: string;
}

export interface VaultAdapter {
  readonly mode: VaultMode;
  readonly vaultName: string;
  readonly vaultId: string;
  readonly canWrite: boolean;
  listEntries(): Promise<VaultEntry[]>;
  listDir?(dirPath: string): Promise<VaultEntry[]>;
  listFolderRecursive?(
    dirPath: string,
    options?: { maxDepth?: number; signal?: AbortSignal; skipFolders?: Set<string> },
  ): Promise<VaultEntry[]>;
  loadCachedNotes?(): Promise<NoteMetadata[]>;
  readFile(path: string): Promise<FileReadResult>;
  writeFile(path: string, content: string, expectedMtime?: number): Promise<WriteResult>;
  createFile(path: string, content?: string): Promise<WriteResult>;
  createFolder(path: string): Promise<void>;
  moveFile(fromPath: string, toPath: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  getAssetUrl(path: string): Promise<string | null>;
  readPropertyTypes(): Promise<PropertyTypesMap>;
  readDailyNotesConfig(): Promise<DailyNotesConfig>;
  indexNotes(
    entries: VaultEntry[],
    options?: {
      folderPrefix?: string;
      onProgress?: (indexed: number, total: number, partial: NoteMetadata[]) => void;
      signal?: AbortSignal;
    },
  ): Promise<NoteMetadata[]>;
  updateCachedNote?(note: NoteMetadata): void;
}

export type ThemeMode = 'paper' | 'light' | 'dark';
export type FontFamily = 'serif' | 'sans' | 'mono';

export interface ReaderSettings {
  theme: ThemeMode;
  font: FontFamily;
  fontSize: number;
  lineWidth: number;
}

export interface ReadingProgress {
  percent: number;
  scrollTop: number;
  updatedAt: number;
}

export type SidebarTab = 'clippings' | 'files' | 'bases' | 'recent';

export interface HeadingItem {
  level: number;
  text: string;
  id: string;
}
