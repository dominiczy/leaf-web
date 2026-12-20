import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  Clock,
  Database,
  FolderKanban,
  FolderTree,
  Home,
  Menu,
  Moon,
  RefreshCw,
  Search,
  Sun,
  Type,
  X,
} from 'lucide-react';
import type {
  DailyNotesConfig,
  NoteMetadata,
  PropertyTypesMap,
  ReaderSettings,
  ReadingProgress,
  SidebarTab,
  VaultAdapter,
  VaultEntry,
  VaultTask,
} from './types';
import {
  buildNoteMetadata,
  getRatingKey,
  isUnreadTag,
  normalizeTagList,
  parseMarkdownNote,
  patchFrontmatter,
} from './lib/frontmatter';
import { buildNoteHref } from './lib/markdown';
import { formatLocalDate, toggleTaskAtLine } from './lib/tasks';
import { BrowserFSAdapter } from './lib/storage/browserAdapter';
import { DemoAdapter } from './lib/storage/demoAdapter';
import { loadDirectoryHandle, saveDirectoryHandle } from './lib/storage/idb';
import { probeServerConfig, ServerAdapter } from './lib/storage/serverAdapter';
import {
  detectClippingsLayout,
  isModifiedClick,
  loadProgressMap,
  loadReaderSettings,
  loadRecentPaths,
  recordRecentPath,
  resolveVaultTarget,
  saveNoteProgress,
  saveReaderSettings,
} from './lib/vaultUtils';
import { BaseView } from './components/BaseView';
import { ClippingsPane } from './components/ClippingsPane';
import { buildDailyDatePath, DailyCalendar } from './components/DailyCalendar';
import { FileTreePane } from './components/FileTreePane';
import { NoteReader } from './components/NoteReader';
import { ProgressRing } from './components/ProgressRing';
import { PropertiesModal } from './components/PropertiesModal';
import { QuickSwitcher } from './components/QuickSwitcher';
import { VaultPicker } from './components/VaultPicker';

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);

function parseUrlIntent(): {
  note: string | null;
  target: string | null;
  daily: string | null;
  heading: string | null;
} {
  const params = new URLSearchParams(window.location.search);
  return {
    note: params.get('note'),
    target: params.get('target'),
    daily: params.get('daily'),
    heading: params.get('heading'),
  };
}

export function App() {
  const [adapter, setAdapter] = useState<VaultAdapter | null>(null);
  const [savedHandle, setSavedHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [showVaultPicker, setShowVaultPicker] = useState(false);
  const [booting, setBooting] = useState(true);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

  // Vault state
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [propertyTypes, setPropertyTypes] = useState<PropertyTypesMap>({});
  const [dailyConfig, setDailyConfig] = useState<DailyNotesConfig>({
    folder: '',
    template: '',
    format: 'YYYY-MM-DD',
  });
  const [clippingsBaseSource, setClippingsBaseSource] = useState<string | null>(null);
  const [ratedBaseSource, setRatedBaseSource] = useState<string | null>(null);
  const [notesByPath, setNotesByPath] = useState<Map<string, NoteMetadata>>(new Map());
  const [clippingsIndexing, setClippingsIndexing] = useState({ active: false, done: 0, total: 0 });
  const [vaultIndexing, setVaultIndexing] = useState({ active: false, done: 0, total: 0 });

  // Active document state
  const [activePath, setActivePath] = useState<string | null>(null);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const [activeContent, setActiveContent] = useState<string>('');
  const [activeMtime, setActiveMtime] = useState<number | undefined>(undefined);
  const [activeAssetUrl, setActiveAssetUrl] = useState<string | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'dirty' | 'error'>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);

  // UI state
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('clippings');
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 900);
  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());
  const [showSettings, setShowSettings] = useState(false);
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  const [propertiesTarget, setPropertiesTarget] = useState<{
    path: string;
    name: string;
    source: string;
    mtime?: number;
  } | null>(null);
  const [savingPaths, setSavingPaths] = useState<Set<string>>(new Set());
  const [progressMap, setProgressMap] = useState<Record<string, ReadingProgress>>({});
  const [recentPaths, setRecentPaths] = useState<string[]>([]);

  const saveTimerRef = useRef<number | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const indexAbortRef = useRef<AbortController | null>(null);

  // Apply theme attribute to root
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    saveReaderSettings(settings);
  }, [settings]);

  // Global keyboard shortcuts (Cmd/Ctrl+K quick switcher)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowQuickSwitcher((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Update browser tab title dynamically to match the currently open document!
  useEffect(() => {
    if (!activePath) {
      document.title = adapter ? `${adapter.vaultName} — Leaf Web` : 'Leaf Web';
      return;
    }
    const fileName = activePath.split('/').pop() ?? activePath;
    if (activePath.toLowerCase().endsWith('.base')) {
      document.title = `${fileName.replace(/\.base$/i, '')} — Leaf Web`;
      return;
    }
    if (activePath.toLowerCase().endsWith('.md')) {
      const basename = fileName.replace(/\.md$/i, '');
      const meta = notesByPath.get(activePath);
      const parsedTitle = activeContent ? parseMarkdownNote(activeContent, basename).title : '';
      const displayTitle = parsedTitle || meta?.title || basename;
      document.title = `${displayTitle} — Leaf Web`;
      return;
    }
    document.title = `${fileName} — Leaf Web`;
  }, [activePath, activeContent, notesByPath, adapter]);

  const clippingsLayout = useMemo(() => detectClippingsLayout(entries), [entries]);
  const allNotes = useMemo(() => Array.from(notesByPath.values()), [notesByPath]);

  const clippingsNotes = useMemo(() => {
    const folder = clippingsLayout.clippingsFolder?.toLowerCase();
    if (!folder) return allNotes;
    return allNotes.filter((n) => {
      const nf = n.folder.toLowerCase();
      return nf === folder || nf.startsWith(`${folder}/`);
    });
  }, [allNotes, clippingsLayout.clippingsFolder]);

  const allTasks = useMemo<VaultTask[]>(() => {
    const list: VaultTask[] = [];
    for (const n of allNotes) {
      if (n.tasks && n.tasks.length > 0) {
        for (const t of n.tasks) list.push(t);
      }
    }
    return list;
  }, [allNotes]);

  const baseFiles = useMemo(
    () =>
      entries
        .filter((e) => !e.isDir && e.ext === 'base')
        .sort((a, b) => a.basename.localeCompare(b.basename)),
    [entries],
  );

  // Open any file path in the active vault
  const openPath = useCallback(
    async (
      path: string,
      options?: {
        heading?: string | null;
        pushUrl?: boolean;
        vaultAdapter?: VaultAdapter;
      },
    ) => {
      const activeAdapter = options?.vaultAdapter ?? adapter;
      if (!activeAdapter) return;

      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      setActivePath(path);
      setActiveHeading(options?.heading ?? null);
      setDocError(null);
      setSaveStatus('saved');
      setSaveError(null);
      setActiveAssetUrl(null);

      if (options?.pushUrl !== false) {
        const href = buildNoteHref(path, options?.heading ?? null);
        if (window.location.search !== href) {
          window.history.pushState({ path, heading: options?.heading ?? null }, '', href);
        }
      }

      // Close mobile sidebar drawer on selection
      if (window.innerWidth < 900) setSidebarOpen(false);

      const ext = path.split('.').pop()?.toLowerCase() ?? '';
      if (IMAGE_EXTS.has(ext) || ext === 'pdf') {
        setDocLoading(true);
        try {
          const url = await activeAdapter.getAssetUrl(path);
          setActiveAssetUrl(url);
          setActiveContent('');
          setActiveMtime(undefined);
        } catch (err) {
          setDocError(err instanceof Error ? err.message : 'Failed to open file.');
        } finally {
          setDocLoading(false);
        }
        return;
      }

      setDocLoading(true);
      try {
        const res = await activeAdapter.readFile(path);
        setActiveContent(res.content);
        setActiveMtime(res.mtime);
        setRecentPaths(recordRecentPath(activeAdapter.vaultId, path));

        // Keep metadata index fresh for the opened markdown file
        if (ext === 'md') {
          const parts = path.split('/');
          const name = parts[parts.length - 1];
          const folder = parts.slice(0, -1).join('/');
          const entry: VaultEntry = {
            path,
            name,
            basename: name.replace(/\.md$/i, ''),
            folder,
            ext: 'md',
            isDir: false,
            ctime: res.ctime,
            mtime: res.mtime,
            size: res.size,
          };
          const meta = buildNoteMetadata(entry, res.content);
          setNotesByPath((prev) => {
            const next = new Map(prev);
            next.set(path, meta);
            return next;
          });
          activeAdapter.updateCachedNote?.(meta);
        }
      } catch (err) {
        setDocError(err instanceof Error ? err.message : 'Failed to read file.');
      } finally {
        setDocLoading(false);
      }
    },
    [adapter],
  );

  // Open or create a daily note for YYYY-MM-DD (or "today")
  const openDailyDate = useCallback(
    async (
      rawDate: string,
      override?: {
        vaultAdapter?: VaultAdapter;
        vaultEntries?: VaultEntry[];
        config?: DailyNotesConfig;
      },
    ) => {
      const activeAdapter = override?.vaultAdapter ?? adapter;
      const activeEntries = override?.vaultEntries ?? entries;
      const activeCfg = override?.config ?? dailyConfig;
      if (!activeAdapter) return;

      const dateStr =
        rawDate.toLowerCase() === 'today' ? formatLocalDate(new Date()) : rawDate;
      const targetPath = buildDailyDatePath(dateStr, activeEntries, activeCfg);
      const exists = activeEntries.some(
        (e) => !e.isDir && e.path.toLowerCase() === targetPath.toLowerCase(),
      );

      if (exists) {
        await openPath(targetPath, { vaultAdapter: activeAdapter });
        return;
      }

      // Create daily note from Obsidian's configured template if available
      let initialContent = `---\ntype: daily\n---\n\n# ${dateStr}\n\n`;
      if (activeCfg.template) {
        const tplResolved = resolveVaultTarget(activeCfg.template, activeEntries);
        if (tplResolved.path) {
          try {
            const tpl = await activeAdapter.readFile(tplResolved.path);
            initialContent = tpl.content
              .replace(/\{\{date(?::[^}]*)?\}\}/g, dateStr)
              .replace(/\{\{title\}\}/g, dateStr);
          } catch {
            // fallback to default daily content
          }
        }
      }

      try {
        await activeAdapter.createFile(targetPath, initialContent);
        const refreshed = await activeAdapter.listEntries();
        setEntries(refreshed);
        await openPath(targetPath, { vaultAdapter: activeAdapter });
      } catch (err) {
        setDocError(err instanceof Error ? err.message : 'Could not create daily note.');
      }
    },
    [adapter, entries, dailyConfig, openPath],
  );

  // Load vault contents & run 2-stage indexing (Clippings first for instant UX, then full vault for Bases + Tasks)
  const activateVault = useCallback(
    async (nextAdapter: VaultAdapter) => {
      indexAbortRef.current?.abort();
      const controller = new AbortController();
      indexAbortRef.current = controller;

      setAdapter(nextAdapter);
      setShowVaultPicker(false);
      setPickerError(null);
      setNotesByPath(new Map());
      setProgressMap(loadProgressMap(nextAdapter.vaultId));
      setRecentPaths(loadRecentPaths(nextAdapter.vaultId));

      const [vaultEntries, typesMap, dailyCfg] = await Promise.all([
        nextAdapter.listEntries(),
        nextAdapter.readPropertyTypes(),
        nextAdapter.readDailyNotesConfig(),
      ]);
      if (controller.signal.aborted) return;

      setEntries(vaultEntries);
      setPropertyTypes(typesMap);
      setDailyConfig(dailyCfg);

      // Load Clippings.base & Rated.base if present
      const layout = detectClippingsLayout(vaultEntries);
      const [clipBase, ratedBase] = await Promise.all([
        layout.clippingsBasePath
          ? nextAdapter.readFile(layout.clippingsBasePath).then((r) => r.content).catch(() => null)
          : Promise.resolve(null),
        layout.ratedBasePath
          ? nextAdapter.readFile(layout.ratedBasePath).then((r) => r.content).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (controller.signal.aborted) return;
      setClippingsBaseSource(clipBase);
      setRatedBaseSource(ratedBase);

      // Decide initial document from URL (?note= / ?target= / ?daily=) or Home.md
      const intent = parseUrlIntent();
      if (intent.daily) {
        await openDailyDate(intent.daily, {
          vaultAdapter: nextAdapter,
          vaultEntries,
          config: dailyCfg,
        });
      } else if (intent.note) {
        await openPath(intent.note, {
          heading: intent.heading,
          pushUrl: false,
          vaultAdapter: nextAdapter,
        });
      } else if (intent.target) {
        const resolved = resolveVaultTarget(intent.target, vaultEntries);
        if (resolved.path) {
          await openPath(resolved.path, {
            heading: resolved.heading,
            pushUrl: true,
            vaultAdapter: nextAdapter,
          });
        }
      } else {
        const home = vaultEntries.find((e) => !e.isDir && e.path.toLowerCase() === 'home.md');
        const fallback =
          home ?? vaultEntries.find((e) => !e.isDir && e.ext === 'md');
        if (fallback) {
          await openPath(fallback.path, { pushUrl: false, vaultAdapter: nextAdapter });
        }
      }

      // Stage 1: Index Clippings folder first so Clippings pane is ready immediately
      if (layout.clippingsFolder) {
        setClippingsIndexing({ active: true, done: 0, total: 0 });
        try {
          const clipIndexed = await nextAdapter.indexNotes(vaultEntries, {
            folderPrefix: layout.clippingsFolder,
            signal: controller.signal,
            onProgress: (done, total, partial) => {
              setClippingsIndexing({ active: done < total, done, total });
              setNotesByPath((prev) => {
                const next = new Map(prev);
                for (const n of partial) next.set(n.path, n);
                return next;
              });
            },
          });
          if (!controller.signal.aborted) {
            setNotesByPath((prev) => {
              const next = new Map(prev);
              for (const n of clipIndexed) next.set(n.path, n);
              return next;
            });
          }
        } finally {
          if (!controller.signal.aborted) {
            setClippingsIndexing((s) => ({ ...s, active: false }));
          }
        }
      }

      // Stage 2: Full-vault index for all Bases and Obsidian Tasks blocks
      if (!controller.signal.aborted) {
        setVaultIndexing({ active: true, done: 0, total: 0 });
        try {
          const allIndexed = await nextAdapter.indexNotes(vaultEntries, {
            signal: controller.signal,
            onProgress: (done, total, partial) => {
              setVaultIndexing({ active: done < total, done, total });
              if (done === total) {
                setNotesByPath((prev) => {
                  const next = new Map(prev);
                  for (const n of partial) next.set(n.path, n);
                  return next;
                });
              }
            },
          });
          if (!controller.signal.aborted) {
            setNotesByPath((prev) => {
              const next = new Map(prev);
              for (const n of allIndexed) next.set(n.path, n);
              return next;
            });
          }
        } finally {
          if (!controller.signal.aborted) {
            setVaultIndexing((s) => ({ ...s, active: false }));
          }
        }
      }
    },
    [openDailyDate, openPath],
  );

  // Boot sequence: Server Mode -> Auto-restored Browser FS Handle (enables Cmd+Click new tabs!) -> Demo / Picker
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // 1. Check Server Mode
      const serverCfg = await probeServerConfig();
      if (cancelled) return;
      if (serverCfg) {
        await activateVault(new ServerAdapter(serverCfg));
        setBooting(false);
        return;
      }

      // 2. Check saved Browser FS handle (if permission already granted in this session, auto-connect!)
      const handle = await loadDirectoryHandle();
      if (cancelled) return;
      if (handle) {
        setSavedHandle(handle);
        const h = handle as FileSystemDirectoryHandle & {
          queryPermission?: (o: { mode: string }) => Promise<string>;
        };
        try {
          if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) === 'granted') {
            await activateVault(new BrowserFSAdapter(handle));
            setBooting(false);
            return;
          }
        } catch {
          // prompt required
        }
      }

      // 3. If user was in Demo mode in this browser session (e.g. Cmd+Clicked a link in Demo Mode), restore Demo!
      if (sessionStorage.getItem('leaf-web:mode') === 'demo') {
        await activateVault(new DemoAdapter());
        setBooting(false);
        return;
      }

      setBooting(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [activateVault]);

  // Handle browser Back/Forward buttons
  useEffect(() => {
    const onPopState = () => {
      if (!adapter) return;
      const intent = parseUrlIntent();
      if (intent.note) {
        void openPath(intent.note, { heading: intent.heading, pushUrl: false });
      } else if (intent.daily) {
        void openDailyDate(intent.daily);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [adapter, openPath, openDailyDate]);

  const handleChooseLocalFolder = async () => {
    setPickerError(null);
    setPickerBusy(true);
    try {
      const picker = (
        window as unknown as {
          showDirectoryPicker?: (opts: { mode: string }) => Promise<FileSystemDirectoryHandle>;
        }
      ).showDirectoryPicker;
      if (!picker) throw new Error('File System Access API is not supported in this browser.');
      const handle = await picker({ mode: 'readwrite' });
      await saveDirectoryHandle(handle);
      setSavedHandle(handle);
      sessionStorage.setItem('leaf-web:mode', 'browser');
      await activateVault(new BrowserFSAdapter(handle));
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setPickerError(err instanceof Error ? err.message : 'Could not open folder.');
      }
    } finally {
      setPickerBusy(false);
    }
  };

  const handleReconnectSaved = async () => {
    if (!savedHandle) return;
    setPickerError(null);
    setPickerBusy(true);
    try {
      const granted = await BrowserFSAdapter.verifyPermission(savedHandle, true);
      if (!granted) throw new Error('Permission to access the vault folder was denied.');
      sessionStorage.setItem('leaf-web:mode', 'browser');
      await activateVault(new BrowserFSAdapter(savedHandle));
    } catch (err) {
      setPickerError(err instanceof Error ? err.message : 'Could not reconnect vault.');
    } finally {
      setPickerBusy(false);
    }
  };

  const handleOpenDemo = async () => {
    setPickerBusy(true);
    try {
      sessionStorage.setItem('leaf-web:mode', 'demo');
      await activateVault(new DemoAdapter());
    } finally {
      setPickerBusy(false);
    }
  };

  // Persist edits to active note (with debounce for typing, immediate for Cmd+S / checkboxes)
  const commitSave = useCallback(
    async (path: string, content: string, expectedMtime?: number) => {
      if (!adapter) return;
      setSaveStatus('saving');
      setSaveError(null);
      try {
        const res = await adapter.writeFile(path, content, expectedMtime);
        setActiveMtime(res.mtime);
        setSaveStatus('saved');

        if (path.toLowerCase().endsWith('.md')) {
          const parts = path.split('/');
          const name = parts[parts.length - 1];
          const entry: VaultEntry = {
            path,
            name,
            basename: name.replace(/\.md$/i, ''),
            folder: parts.slice(0, -1).join('/'),
            ext: 'md',
            isDir: false,
            ctime: res.mtime,
            mtime: res.mtime,
            size: res.size,
          };
          const meta = buildNoteMetadata(entry, content);
          setNotesByPath((prev) => {
            const next = new Map(prev);
            next.set(path, meta);
            return next;
          });
          adapter.updateCachedNote?.(meta);
        }
      } catch (err) {
        setSaveStatus('error');
        setSaveError(err instanceof Error ? err.message : 'Failed to save file.');
      }
    },
    [adapter],
  );

  const handleChangeContent = useCallback(
    (next: string, immediate = false) => {
      setActiveContent(next);
      if (!activePath) return;
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (immediate) {
        void commitSave(activePath, next, activeMtime);
      } else {
        setSaveStatus('dirty');
        const pathSnap = activePath;
        const mtimeSnap = activeMtime;
        saveTimerRef.current = window.setTimeout(() => {
          void commitSave(pathSnap, next, mtimeSnap);
        }, 900);
      }
    },
    [activePath, activeMtime, commitSave],
  );

  // Safe surgical frontmatter patching on any note (used by Properties modal, Remove Tag ×, Unread toggle, Quick Rating)
  const patchNoteProperties = useCallback(
    async (
      path: string,
      computeChanges: (source: string) => { changes: Record<string, unknown>; deletions?: string[] },
    ) => {
      if (!adapter) return;
      setSavingPaths((prev) => new Set(prev).add(path));
      try {
        const latest = await adapter.readFile(path);
        const { changes, deletions } = computeChanges(latest.content);
        const patched = patchFrontmatter(latest.content, changes, deletions);
        if (patched === latest.content) return;
        const writeRes = await adapter.writeFile(path, patched, latest.mtime);

        // Update active editor if this note is open
        if (activePath === path) {
          setActiveContent(patched);
          setActiveMtime(writeRes.mtime);
          setSaveStatus('saved');
          setSaveError(null);
        }

        // Update metadata index immediately
        const parts = path.split('/');
        const name = parts[parts.length - 1];
        const existing = notesByPath.get(path);
        const entry: VaultEntry = {
          path,
          name,
          basename: name.replace(/\.md$/i, ''),
          folder: parts.slice(0, -1).join('/'),
          ext: 'md',
          isDir: false,
          ctime: existing?.ctime || latest.ctime,
          mtime: writeRes.mtime,
          size: writeRes.size,
        };
        const meta = buildNoteMetadata(entry, patched);
        setNotesByPath((prev) => {
          const next = new Map(prev);
          next.set(path, meta);
          return next;
        });
        adapter.updateCachedNote?.(meta);
      } finally {
        setSavingPaths((prev) => {
          const next = new Set(prev);
          next.delete(path);
          return next;
        });
      }
    },
    [adapter, activePath, notesByPath],
  );

  const handleRemoveTag = useCallback(
    async (notePath: string, tagToRemove: string) => {
      await patchNoteProperties(notePath, (source) => {
        const parsed = parseMarkdownNote(source);
        const currentTags = normalizeTagList(parsed.properties.tags);
        const nextTags = currentTags.filter(
          (t) => t.toLowerCase() !== tagToRemove.toLowerCase(),
        );
        return { changes: { tags: nextTags } };
      });
    },
    [patchNoteProperties],
  );

  const handleToggleUnread = useCallback(
    async (note: NoteMetadata) => {
      await patchNoteProperties(note.path, (source) => {
        const parsed = parseMarkdownNote(source);
        const currentTags = normalizeTagList(parsed.properties.tags);
        const hasUnread = currentTags.some(isUnreadTag);
        const nextTags = hasUnread
          ? currentTags.filter((t) => !isUnreadTag(t))
          : [...currentTags, 'unread'];
        return { changes: { tags: nextTags } };
      });
    },
    [patchNoteProperties],
  );

  const handleQuickRate = useCallback(
    async (rating: number | null) => {
      if (!activePath) return;
      await patchNoteProperties(activePath, (source) => {
        const parsed = parseMarkdownNote(source);
        const key = getRatingKey(parsed.properties);
        return { changes: { [key]: rating } };
      });
    },
    [activePath, patchNoteProperties],
  );

  const handleOpenPropertiesForPath = useCallback(
    async (path: string, name: string) => {
      if (!adapter) return;
      try {
        const file = await adapter.readFile(path);
        setPropertiesTarget({ path, name, source: file.content, mtime: file.mtime });
      } catch (err) {
        setDocError(err instanceof Error ? err.message : 'Failed to open properties.');
      }
    },
    [adapter],
  );

  // Live toggle of any task inside an Obsidian ```tasks query block
  const handleToggleVaultTask = useCallback(
    async (task: VaultTask) => {
      if (!adapter) return;
      const latest = await adapter.readFile(task.path);
      const updated = toggleTaskAtLine(latest.content, task.lineNumber);
      if (updated === latest.content) return;
      const writeRes = await adapter.writeFile(task.path, updated, latest.mtime);

      if (activePath === task.path) {
        setActiveContent(updated);
        setActiveMtime(writeRes.mtime);
      }

      const parts = task.path.split('/');
      const name = parts[parts.length - 1];
      const existing = notesByPath.get(task.path);
      const entry: VaultEntry = {
        path: task.path,
        name,
        basename: name.replace(/\.md$/i, ''),
        folder: parts.slice(0, -1).join('/'),
        ext: 'md',
        isDir: false,
        ctime: existing?.ctime || latest.ctime,
        mtime: writeRes.mtime,
        size: writeRes.size,
      };
      const meta = buildNoteMetadata(entry, updated);
      setNotesByPath((prev) => {
        const next = new Map(prev);
        next.set(task.path, meta);
        return next;
      });
      adapter.updateCachedNote?.(meta);
    },
    [adapter, activePath, notesByPath],
  );

  const handleNavigateWikilink = useCallback(
    (rawTarget: string) => {
      const currentFolder = activePath?.includes('/')
        ? activePath.slice(0, activePath.lastIndexOf('/'))
        : '';
      const resolved = resolveVaultTarget(rawTarget, entries, currentFolder);
      if (resolved.path) {
        void openPath(resolved.path, { heading: resolved.heading });
      } else {
        setDocError(`Could not find note “${rawTarget}” in this vault.`);
      }
    },
    [activePath, entries, openPath],
  );

  const handleScrollProgress = useCallback(
    (percent: number, scrollTop: number) => {
      if (!adapter || !activePath) return;
      if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = window.setTimeout(() => {
        setProgressMap(saveNoteProgress(adapter.vaultId, activePath, percent, scrollTop));
      }, 250);
    },
    [adapter, activePath],
  );

  const handleRefreshVault = async () => {
    if (!adapter) return;
    await activateVault(adapter);
  };

  if (booting) {
    return (
      <div className="welcome-screen">
        <div className="boot-spinner">Opening Leaf Web…</div>
      </div>
    );
  }

  if (!adapter) {
    return (
      <VaultPicker
        savedVaultName={savedHandle?.name ?? null}
        error={pickerError}
        busy={pickerBusy}
        onReconnectSaved={handleReconnectSaved}
        onChooseLocalFolder={handleChooseLocalFolder}
        onOpenDemo={handleOpenDemo}
      />
    );
  }

  const activeExt = activePath?.split('.').pop()?.toLowerCase() ?? '';
  const isBaseDoc = activeExt === 'base';
  const isMdDoc = activeExt === 'md';
  const isImageDoc = IMAGE_EXTS.has(activeExt);
  const homeEntry = entries.find((e) => !e.isDir && e.path.toLowerCase() === 'home.md');

  return (
    <div className={`app-shell ${sidebarOpen ? 'sidebar-open' : 'sidebar-closed'}`}>
      {/* Global Top Navigation Bar */}
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setSidebarOpen((v) => !v)}
            title="Toggle sidebar"
            aria-label="Toggle sidebar"
          >
            <Menu size={16} />
          </button>

          {homeEntry && (
            <a
              href={buildNoteHref(homeEntry.path)}
              className={`icon-btn ${activePath === homeEntry.path ? 'active' : ''}`}
              title="Home (Cmd/Ctrl+click for new tab)"
              aria-label="Home"
              onClick={(e) => {
                if (isModifiedClick(e)) return;
                e.preventDefault();
                void openPath(homeEntry.path);
              }}
            >
              <Home size={15} />
            </a>
          )}

          {/* Today + Past 7 Days & Monthly Calendar convenience bar */}
          <DailyCalendar
            entries={entries}
            dailyConfig={dailyConfig}
            activePath={activePath}
            onOpenDailyDate={(d) => void openDailyDate(d)}
            onOpenPath={(p) => void openPath(p)}
          />
        </div>

        <div className="topbar-center">
          <button
            type="button"
            className="quick-search-trigger"
            onClick={() => setShowQuickSwitcher(true)}
            title="Quick switcher (Cmd/Ctrl+K)"
          >
            <Search size={13} />
            <span>Jump to note or Base…</span>
            <kbd>⌘K</kbd>
          </button>
        </div>

        <div className="topbar-right">
          {/* Reader typography & theme settings */}
          <div className="popover-anchor">
            <button
              type="button"
              className={`icon-btn ${showSettings ? 'active' : ''}`}
              onClick={() => setShowSettings((v) => !v)}
              title="Appearance & Reading Typography"
              aria-label="Reading settings"
            >
              <Type size={15} />
            </button>

            {showSettings && (
              <div className="popover-card settings-popover">
                <div className="settings-section">
                  <div className="settings-label">Theme</div>
                  <div className="segmented-control">
                    {(['paper', 'light', 'dark'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={settings.theme === t ? 'active' : ''}
                        onClick={() => setSettings((s) => ({ ...s, theme: t }))}
                      >
                        {t === 'dark' ? <Moon size={12} /> : <Sun size={12} />}
                        <span>{t.charAt(0).toUpperCase() + t.slice(1)}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-section">
                  <div className="settings-label">Font</div>
                  <div className="segmented-control">
                    {(['serif', 'sans', 'mono'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={settings.font === f ? 'active' : ''}
                        onClick={() => setSettings((s) => ({ ...s, font: f }))}
                      >
                        {f.charAt(0).toUpperCase() + f.slice(1)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-section">
                  <div className="settings-label">
                    Text size <span>{settings.fontSize}px</span>
                  </div>
                  <input
                    type="range"
                    min={14}
                    max={24}
                    value={settings.fontSize}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, fontSize: Number(e.target.value) }))
                    }
                  />
                </div>

                <div className="settings-section">
                  <div className="settings-label">
                    Line width <span>{settings.lineWidth}px</span>
                  </div>
                  <input
                    type="range"
                    min={560}
                    max={920}
                    step={20}
                    value={settings.lineWidth}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, lineWidth: Number(e.target.value) }))
                    }
                  />
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={() => void handleRefreshVault()}
            title="Refresh vault"
            aria-label="Refresh vault"
          >
            <RefreshCw size={14} />
          </button>

          <button
            type="button"
            className="vault-pill"
            onClick={() => setShowVaultPicker(true)}
            title="Switch vault"
          >
            <FolderKanban size={13} />
            <span>{adapter.vaultName}</span>
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="workspace-body">
        {sidebarOpen && (
          <aside className="sidebar">
            {/* Sidebar Mode Tabs: Clippings | Files | Bases | Recent */}
            <nav className="sidebar-tabs">
              <button
                type="button"
                className={`sidebar-tab ${sidebarTab === 'clippings' ? 'active' : ''}`}
                onClick={() => setSidebarTab('clippings')}
              >
                <BookMarked size={14} />
                <span>Clippings</span>
              </button>
              <button
                type="button"
                className={`sidebar-tab ${sidebarTab === 'files' ? 'active' : ''}`}
                onClick={() => setSidebarTab('files')}
              >
                <FolderTree size={14} />
                <span>Files</span>
              </button>
              <button
                type="button"
                className={`sidebar-tab ${sidebarTab === 'bases' ? 'active' : ''}`}
                onClick={() => setSidebarTab('bases')}
              >
                <Database size={14} />
                <span>Bases</span>
              </button>
              <button
                type="button"
                className={`sidebar-tab ${sidebarTab === 'recent' ? 'active' : ''}`}
                onClick={() => setSidebarTab('recent')}
              >
                <Clock size={14} />
                <span>Recent</span>
              </button>
            </nav>

            {sidebarTab === 'clippings' && (
              <ClippingsPane
                clippingsNotes={clippingsNotes}
                clippingsBaseSource={clippingsBaseSource}
                ratedBaseSource={ratedBaseSource}
                activePath={activePath}
                progressMap={progressMap}
                indexing={clippingsIndexing}
                savingPaths={savingPaths}
                onSelectNote={(p) => void openPath(p)}
                onRemoveTag={(note, tag) => void handleRemoveTag(note.path, tag)}
                onOpenProperties={(note) => void handleOpenPropertiesForPath(note.path, note.name)}
              />
            )}

            {sidebarTab === 'files' && (
              <FileTreePane
                entries={entries}
                activePath={activePath}
                onSelectFile={(p) => void openPath(p)}
                onCreateFile={async (newPath) => {
                  const title = newPath.split('/').pop()?.replace(/\.md$/i, '') ?? 'Untitled';
                  await adapter.createFile(newPath, `# ${title}\n\n`);
                  setEntries(await adapter.listEntries());
                  await openPath(newPath);
                }}
                onCreateFolder={async (folderPath) => {
                  await adapter.createFolder(folderPath);
                  setEntries(await adapter.listEntries());
                }}
                onMoveFile={async (from, to) => {
                  await adapter.moveFile(from, to);
                  setEntries(await adapter.listEntries());
                  if (activePath === from) await openPath(to);
                }}
              />
            )}

            {sidebarTab === 'bases' && (
              <div className="sidebar-pane">
                <div className="pane-meta-row">
                  <span>{baseFiles.length} Obsidian Bases</span>
                  {vaultIndexing.active && (
                    <span>
                      Indexing {vaultIndexing.done}/{vaultIndexing.total}…
                    </span>
                  )}
                </div>
                <div className="simple-list">
                  {baseFiles.length === 0 ? (
                    <div className="empty-inline">No .base files found in this vault.</div>
                  ) : (
                    baseFiles.map((bf) => (
                      <a
                        key={bf.path}
                        href={buildNoteHref(bf.path)}
                        className={`simple-list-row ${activePath === bf.path ? 'active' : ''}`}
                        onClick={(e) => {
                          if (isModifiedClick(e)) return;
                          e.preventDefault();
                          void openPath(bf.path);
                        }}
                      >
                        <Database size={15} className="base-icon" />
                        <div className="simple-list-text">
                          <span className="simple-list-title">{bf.basename}</span>
                          {bf.folder && <span className="simple-list-sub">{bf.folder}</span>}
                        </div>
                      </a>
                    ))
                  )}
                </div>
              </div>
            )}

            {sidebarTab === 'recent' && (
              <div className="sidebar-pane">
                <div className="pane-meta-row">
                  <span>Recently opened</span>
                </div>
                <div className="simple-list">
                  {recentPaths.length === 0 ? (
                    <div className="empty-inline">Notes you read will appear here.</div>
                  ) : (
                    recentPaths.map((p) => {
                      const meta = notesByPath.get(p);
                      const fileName = p.split('/').pop() ?? p;
                      const label = meta?.title || fileName.replace(/\.(md|base)$/i, '');
                      const folder = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
                      const prog = progressMap[p];
                      return (
                        <a
                          key={p}
                          href={buildNoteHref(p)}
                          className={`simple-list-row ${activePath === p ? 'active' : ''}`}
                          onClick={(e) => {
                            if (isModifiedClick(e)) return;
                            e.preventDefault();
                            void openPath(p);
                          }}
                        >
                          <div className="simple-list-text">
                            <span className="simple-list-title">{label}</span>
                            {folder && <span className="simple-list-sub">{folder}</span>}
                          </div>
                          {prog && prog.percent > 0 && (
                            <ProgressRing percent={prog.percent} size={28} />
                          )}
                        </a>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </aside>
        )}

        {/* Primary Content Pane */}
        <main className="main-pane">
          {docError && (
            <div className="alert-error banner">
              <span>{docError}</span>
              <button
                type="button"
                className="icon-btn-xs"
                onClick={() => setDocError(null)}
                aria-label="Dismiss"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {!activePath ? (
            <div className="empty-canvas">
              <h2>Select a clipping, note, or Base</h2>
              <p>
                Use the sidebar, press <kbd>⌘K</kbd>, or click <strong>Today</strong> to jump into
                your daily note.
              </p>
            </div>
          ) : docLoading ? (
            <div className="empty-canvas">
              <p className="muted">Loading…</p>
            </div>
          ) : isBaseDoc ? (
            <BaseView
              basePath={activePath}
              baseSource={activeContent}
              allNotes={allNotes}
              entries={entries}
              indexing={vaultIndexing}
              onSelectNote={(p) => void openPath(p)}
              onNavigateWikilink={handleNavigateWikilink}
              onOpenProperties={(n) => void handleOpenPropertiesForPath(n.path, n.name)}
              onSaveBaseSource={async (nextYaml) => {
                await commitSave(activePath, nextYaml, activeMtime);
                setActiveContent(nextYaml);
              }}
            />
          ) : isMdDoc ? (
            <NoteReader
              adapter={adapter}
              notePath={activePath}
              content={activeContent}
              entries={entries}
              allTasks={allTasks}
              tasksIndexing={vaultIndexing.active}
              settings={settings}
              initialScrollTop={progressMap[activePath]?.scrollTop}
              targetHeading={activeHeading}
              saveStatus={saveStatus}
              saveError={saveError}
              onChangeContent={handleChangeContent}
              onOpenProperties={() => {
                const name = activePath.split('/').pop() ?? activePath;
                setPropertiesTarget({
                  path: activePath,
                  name,
                  source: activeContent,
                  mtime: activeMtime,
                });
              }}
              onToggleUnread={(note) => void handleToggleUnread(note)}
              onQuickRate={(r) => void handleQuickRate(r)}
              onRemoveTag={(tag) => void handleRemoveTag(activePath, tag)}
              onNavigateWikilink={handleNavigateWikilink}
              onNavigatePath={(p, h) => void openPath(p, { heading: h })}
              onOpenDailyDate={(d) => void openDailyDate(d)}
              onToggleVaultTask={handleToggleVaultTask}
              onScrollProgress={handleScrollProgress}
            />
          ) : isImageDoc && activeAssetUrl ? (
            <div className="asset-viewer">
              <img src={activeAssetUrl} alt={activePath} />
              <div className="asset-caption">{activePath}</div>
            </div>
          ) : activeExt === 'pdf' && activeAssetUrl ? (
            <div className="pdf-viewer">
              <iframe src={activeAssetUrl} title={activePath} />
            </div>
          ) : (
            <div className="empty-canvas">
              <h3>{activePath}</h3>
              <p className="muted">Preview is not supported for .{activeExt || 'unknown'} files.</p>
            </div>
          )}
        </main>
      </div>

      {/* Properties Editor Modal */}
      {propertiesTarget && (
        <PropertiesModal
          notePath={propertiesTarget.path}
          noteName={propertiesTarget.name}
          source={propertiesTarget.source}
          propertyTypes={propertyTypes}
          onSave={async (changes, deletions) => {
            await patchNoteProperties(propertiesTarget.path, () => ({ changes, deletions }));
          }}
          onClose={() => setPropertiesTarget(null)}
        />
      )}

      {/* Quick Switcher (Cmd/Ctrl+K) */}
      {showQuickSwitcher && (
        <QuickSwitcher
          entries={entries}
          onSelect={(p) => void openPath(p)}
          onClose={() => setShowQuickSwitcher(false)}
        />
      )}

      {/* Switch Vault Modal */}
      {showVaultPicker && (
        <VaultPicker
          savedVaultName={savedHandle?.name ?? null}
          error={pickerError}
          busy={pickerBusy}
          onReconnectSaved={handleReconnectSaved}
          onChooseLocalFolder={handleChooseLocalFolder}
          onOpenDemo={handleOpenDemo}
          onClose={() => setShowVaultPicker(false)}
        />
      )}
    </div>
  );
}
