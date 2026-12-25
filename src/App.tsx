import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  Clock,
  Code2,
  Database,
  Edit3,
  FolderKanban,
  FolderTree,
  Home,
  List,
  LayoutDashboard,
  Menu,
  MessageSquare,
  Moon,
  MoreHorizontal,
  PanelRight,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Sun,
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
  getNumericValue,
  getRatingKey,
  isUnreadTag,
  normalizeTagList,
  parseMarkdownNote,
  patchFrontmatter,
} from './lib/frontmatter';
import { query, useBeeper } from './lib/beeper';
import { useTodayDate } from './lib/useTodayDate';
import { extractBaseFolders, parseBaseFile } from './lib/bases';
import { appendLineToSection, buildNoteHref } from './lib/markdown';
import {
  cancelTaskAtLine,
  editTaskAtLine,
  formatLocalDate,
  toggleTaskAtLine,
} from './lib/tasks';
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
import { ClippingsHome } from './components/ClippingsHome';
import { ClippingsPane } from './components/ClippingsPane';
import { buildDailyDatePath, DailyCalendar } from './components/DailyCalendar';
import { FileTreePane } from './components/FileTreePane';
import { HomePanel } from './components/HomePanel';
import { MessagesView, type MessagesTab, type MessagesTarget, type SidebarScreen } from './components/messages/MessagesView';
import { NoteReader, type EditorMode } from './components/NoteReader';
import { ProgressRing } from './components/ProgressRing';
import { PropertiesModal } from './components/PropertiesModal';
import { QuickCaptureWidget } from './components/QuickCaptureWidget';
import { QuickSwitcher } from './components/QuickSwitcher';
import { VaultPicker } from './components/VaultPicker';

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);

function parseUrlIntent(): {
  note: string | null;
  target: string | null;
  daily: string | null;
  heading: string | null;
  line: number | null;
} {
  const params = new URLSearchParams(window.location.search);
  const rawLine = params.get('line');
  const parsedLine = rawLine ? Number(rawLine) : NaN;
  return {
    note: params.get('note'),
    target: params.get('target'),
    daily: params.get('daily'),
    heading: params.get('heading'),
    line: Number.isFinite(parsedLine) && parsedLine > 0 ? Math.floor(parsedLine) : null,
  };
}

function parseMessagesTarget(): MessagesTarget {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  return {
    tab: (tab === 'threads' || tab === 'low' || tab === 'archive' ? tab : 'inbox') as MessagesTab,
    chat: params.get('chat') || undefined,
    thread: params.get('thread') || undefined,
  };
}

const urlView = () => new URLSearchParams(window.location.search).get('view');

const PANEL_KEY = 'leaf-web:panel-open';
const savedPanelOpen = () => localStorage.getItem(PANEL_KEY) !== '0';
/** Narrow windows show the calendar and messages panel over a note instead of beside it. */
const panelCoversNote = () => window.innerWidth <= 760;

export function App() {
  const [view, setView] = useState<'doc' | 'home' | 'messages'>('doc');
  const [messagesTarget, setMessagesTarget] = useState<MessagesTarget>(parseMessagesTarget);
  const [hasDashboard, setHasDashboard] = useState(false);
  const { status: beeper, live: beeperLive } = useBeeper(hasDashboard);
  const [panelOpen, setPanelOpen] = useState(() => savedPanelOpen() && !panelCoversNote());
  const [panelScreens, setPanelScreens] = useState<SidebarScreen[]>([]);
  const today = useTodayDate();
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
  const [vaultScanning, setVaultScanning] = useState(false);

  // Active document state
  const [activePath, setActivePath] = useState<string | null>(null);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [navNonce, setNavNonce] = useState(0);
  const [activeContent, setActiveContent] = useState<string>('');
  const [activeMtime, setActiveMtime] = useState<number | undefined>(undefined);
  const [activeAssetUrl, setActiveAssetUrl] = useState<string | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'dirty' | 'error'>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);

  // UI state
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('files');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());
  const [showSettings, setShowSettings] = useState(false);
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  const [editorMode, setEditorMode] = useState<EditorMode>('live');
  const [showToc, setShowToc] = useState(false);
  const menuAnchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setEditorMode('live');
    setShowToc(false);
  }, [activePath]);

  useEffect(() => {
    if (!showSettings) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuAnchorRef.current && !menuAnchorRef.current.contains(e.target as Node)) {
        setShowSettings(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSettings(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showSettings]);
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
  const clippingsAbortRef = useRef<AbortController | null>(null);
  const loadedDirsRef = useRef<Set<string>>(new Set());
  const clippingsLoadedRef = useRef<boolean>(false);
  const tasksScannedRef = useRef<boolean>(false);
  const bootedRef = useRef<boolean>(false);

  // Apply theme attribute to root
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    saveReaderSettings(settings);
  }, [settings]);

  // Global keyboard shortcuts (Cmd/Ctrl+K quick switcher — ignore Shift/Alt browser combos)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.shiftKey && !e.altKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowQuickSwitcher((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Calendar and messages panel, on every page except the full Messages view
  const canTogglePanel = hasDashboard && view !== 'messages';
  const showPanel = canTogglePanel && panelOpen;
  const togglePanel = useCallback(() => {
    if (view === 'home' || !panelCoversNote()) localStorage.setItem(PANEL_KEY, panelOpen ? '0' : '1');
    setPanelOpen(!panelOpen);
  }, [panelOpen, view]);
  useEffect(() => {
    if (!canTogglePanel) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.shiftKey && !e.altKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        togglePanel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canTogglePanel, togglePanel]);

  // Update browser tab title dynamically to match the currently open document (or Clippings Home)!
  useEffect(() => {
    if (view !== 'doc') {
      document.title = view === 'home' ? 'Home — Leaf Web' : 'Messages — Leaf Web';
      return;
    }
    if (!activePath) {
      document.title = adapter ? 'Clippings — Leaf Web' : 'Leaf Web';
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
  }, [view, activePath, activeContent, notesByPath, adapter]);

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

  // Rank vault tags by usage frequency for one-click TagPicker suggestions across notes, clippings, and tasks
  const tagSuggestions = useMemo(() => {
    const noteCounts = new Map<string, number>();
    const clipCounts = new Map<string, number>();
    const taskCounts = new Map<string, number>();

    const bump = (map: Map<string, number>, raw: string) => {
      const clean = raw.replace(/^#/, '').trim();
      if (
        !clean ||
        /^[0-9/_-]+$/.test(clean) ||
        /^(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(clean) ||
        /^\[object\b/i.test(clean)
      ) {
        return;
      }
      map.set(clean, (map.get(clean) ?? 0) + 1);
    };

    for (const n of allNotes) {
      for (const t of n.tags) bump(noteCounts, t);
    }
    for (const n of clippingsNotes) {
      for (const t of n.tags) {
        if (t.toLowerCase() !== 'clippings') bump(clipCounts, t);
      }
    }
    for (const task of allTasks) {
      for (const t of task.tags) bump(taskCounts, t);
    }

    const toSorted = (map: Map<string, number>, seeds: string[]) => {
      const ranked = Array.from(map.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([tag]) => tag);
      const out: string[] = [];
      const seen = new Set<string>();
      for (const s of [...seeds, ...ranked]) {
        const low = s.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          out.push(s);
        }
      }
      return out.slice(0, 40);
    };

    return {
      noteTags: toSorted(noteCounts, ['unread', 'comments', 'markings']),
      clippingTags: toSorted(clipCounts, ['unread', 'newsletter', 'comments']),
      taskTags: toSorted(taskCounts, ['quick', 'agenda', 'backlog', 'loop']),
    };
  }, [allNotes, clippingsNotes, allTasks]);

  const baseFiles = useMemo(
    () =>
      entries
        .filter((e) => !e.isDir && e.ext === 'base')
        .sort((a, b) => a.basename.localeCompare(b.basename)),
    [entries],
  );

  // Merge a single directory's entries into state (Browsidian lazy-folder pattern)
  const ensureDirLoaded = useCallback(
    async (dirPath: string, vaultAdapter?: VaultAdapter): Promise<VaultEntry[]> => {
      const activeAdapter = vaultAdapter ?? adapter;
      if (!activeAdapter?.listDir) return [];
      const clean = dirPath.replace(/^\/+|\/+$/g, '');
      if (loadedDirsRef.current.has(clean)) return [];
      loadedDirsRef.current.add(clean);
      try {
        const children = await activeAdapter.listDir(clean);
        setEntries((prev) => {
          const map = new Map(prev.map((e) => [e.path, e]));
          // Ensure parent folder nodes exist if loading a nested path directly
          if (clean) {
            const parts = clean.split('/');
            let built = '';
            for (const part of parts) {
              const parent = built;
              built = built ? `${built}/${part}` : part;
              if (!map.has(built)) {
                map.set(built, {
                  path: built,
                  name: part,
                  basename: part,
                  folder: parent,
                  ext: '',
                  isDir: true,
                  ctime: 0,
                  mtime: 0,
                  size: 0,
                });
              }
            }
          }
          for (const c of children) map.set(c.path, c);
          return Array.from(map.values());
        });
        return children;
      } catch {
        loadedDirsRef.current.delete(clean);
        return [];
      }
    },
    [adapter],
  );

  // Gently index a specific list of folders in Browser Mode (deduplicated, newest Journal/Triage first, never crawls attachments/Chats)
  const indexFoldersInBrowser = useCallback(
    async (folders: string[], vaultAdapter?: VaultAdapter) => {
      const activeAdapter = vaultAdapter ?? adapter;
      if (!activeAdapter || activeAdapter.mode !== 'browser' || !activeAdapter.listFolderRecursive) {
        return;
      }
      indexAbortRef.current?.abort();
      const controller = new AbortController();
      indexAbortRef.current = controller;

      setVaultIndexing({ active: true, done: 0, total: 0 });
      try {
        const discoveredMap = new Map<string, VaultEntry>();
        const skipFolders = new Set([
          'attachments',
          'resources/chats',
          'resources/clippings',
        ]);
        for (const folder of folders) {
          if (controller.signal.aborted) return;
          const items = await activeAdapter.listFolderRecursive(folder, {
            maxDepth: 5,
            signal: controller.signal,
            skipFolders: folder.toLowerCase().includes('clippings')
              ? new Set(['attachments', 'resources/chats'])
              : skipFolders,
          });
          for (const item of items) discoveredMap.set(item.path, item);
        }
        if (controller.signal.aborted) return;

        const discovered = Array.from(discoveredMap.values());
        if (discovered.length > 0) {
          setEntries((prev) => {
            const map = new Map(prev.map((e) => [e.path, e]));
            for (const item of discovered) map.set(item.path, item);
            return Array.from(map.values());
          });
        }

        // Prioritize recent Journal & Triage notes first so Today / Quick items / Committed populate within ~1-2s!
        const mdEntries = discovered
          .filter((e) => !e.isDir && e.ext === 'md')
          .sort((a, b) => {
            const rank = (p: string) =>
              p.startsWith('Areas/Journal/')
                ? 0
                : p.startsWith('Areas/Triage/')
                  ? 1
                  : p.startsWith('Projects/')
                    ? 2
                    : p.startsWith('Events/')
                      ? 3
                      : 4;
            const ra = rank(a.path);
            const rb = rank(b.path);
            if (ra !== rb) return ra - rb;
            // Newest YYYY-MM-DD filenames first
            return b.name.localeCompare(a.name);
          });

        const indexed = await activeAdapter.indexNotes(mdEntries, {
          signal: controller.signal,
          onProgress: (done, total, partial) => {
            setVaultIndexing({ active: done < total, done, total });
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
            for (const n of indexed) next.set(n.path, n);
            return next;
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setVaultIndexing((s) => ({ ...s, active: false }));
        }
      }
    },
    [adapter],
  );

  // Open full-screen Clippings Home
  const openClippingsHome = useCallback((pushUrl = true) => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setView('doc');
    if (panelCoversNote()) setPanelOpen(false);
    setActivePath(null);
    setActiveHeading(null);
    setActiveLine(null);
    setDocError(null);
    setSaveError(null);
    if (pushUrl) {
      const targetSearch = '?view=clippings';
      if (window.location.search !== targetSearch) {
        window.history.pushState({ view: 'clippings' }, '', targetSearch);
      }
    }
  }, []);

  // Open any file path in the active vault
  const openPath = useCallback(
    async (
      path: string,
      options?: {
        heading?: string | null;
        line?: number | null;
        pushUrl?: boolean;
        vaultAdapter?: VaultAdapter;
        onHome?: boolean;
      },
    ) => {
      const activeAdapter = options?.vaultAdapter ?? adapter;
      if (!activeAdapter) return;
      setView(options?.onHome ? 'home' : 'doc');
      if (!options?.onHome && panelCoversNote()) setPanelOpen(false);

      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      const nextHeading = options?.heading ?? null;
      const nextLine = options?.line ?? null;
      setActivePath(path);
      setActiveHeading(nextHeading);
      setActiveLine(nextLine);
      setNavNonce((n) => n + 1);
      setDocError(null);
      setSaveStatus('saved');
      setSaveError(null);
      setActiveAssetUrl(null);

      if (options?.pushUrl !== false) {
        const href = buildNoteHref(path, nextHeading, nextLine);
        if (window.location.search !== href) {
          window.history.pushState({ path, heading: nextHeading, line: nextLine }, '', href);
        }
      }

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

          // Auto-scan task-bearing folders in Browser Mode whenever opening a note with ```tasks blocks!
          if (
            activeAdapter.mode === 'browser' &&
            !tasksScannedRef.current &&
            /(?:```|~~~)tasks[ \t]*\r?\n/.test(res.content)
          ) {
            tasksScannedRef.current = true;
            void indexFoldersInBrowser(
              ['Areas/Journal', 'Areas/Triage', 'Projects', 'Events', 'Areas'],
              activeAdapter,
            );
          }
        } else if (ext === 'base' && activeAdapter.mode === 'browser') {
          // For scoped Bases in Browser Mode, gently index ONLY the folders referenced in the .base file!
          const def = parseBaseFile(res.content);
          const scopedFolders = extractBaseFolders(def);
          if (scopedFolders.length > 0) {
            void indexFoldersInBrowser(scopedFolders, activeAdapter);
          }
        }
      } catch (err) {
        setDocError(err instanceof Error ? err.message : 'Failed to read file.');
      } finally {
        setDocLoading(false);
      }
    },
    [adapter, indexFoldersInBrowser],
  );

  // Open or create a daily note for YYYY-MM-DD (or "today") — works directly by path with zero crawl!
  const openDailyDate = useCallback(
    async (
      rawDate: string,
      override?: {
        heading?: string | null;
        vaultAdapter?: VaultAdapter;
        vaultEntries?: VaultEntry[];
        config?: DailyNotesConfig;
        onHome?: boolean;
      },
    ) => {
      const activeAdapter = override?.vaultAdapter ?? adapter;
      const activeEntries = override?.vaultEntries ?? entries;
      const activeCfg = override?.config ?? dailyConfig;
      if (!activeAdapter) return;

      const dateStr =
        rawDate.toLowerCase() === 'today' ? formatLocalDate(new Date()) : rawDate;
      const targetPath = buildDailyDatePath(dateStr, activeEntries, activeCfg);

      // Try reading directly first (works immediately in Browser Mode without listing the folder!)
      try {
        await activeAdapter.readFile(targetPath);
        await openPath(targetPath, {
          heading: override?.heading ?? null,
          vaultAdapter: activeAdapter,
          onHome: override?.onHome,
          pushUrl: !override?.onHome,
        });
        return;
      } catch {
        // File does not exist yet — create from template below
      }

      let initialContent = `---\ntype: daily\n---\n\n# ${dateStr}\n\n`;
      if (activeCfg.template) {
        const tplCandidates = [
          activeCfg.template.endsWith('.md') ? activeCfg.template : `${activeCfg.template}.md`,
          activeCfg.template,
        ];
        for (const cand of tplCandidates) {
          try {
            const tpl = await activeAdapter.readFile(cand);
            initialContent = tpl.content
              .replace(/\{\{date(?::[^}]*)?\}\}/g, dateStr)
              .replace(/\{\{title\}\}/g, dateStr);
            break;
          } catch {
            // try next candidate
          }
        }
      }

      try {
        await activeAdapter.createFile(targetPath, initialContent);
        const folder = targetPath.includes('/')
          ? targetPath.slice(0, targetPath.lastIndexOf('/'))
          : '';
        loadedDirsRef.current.delete(folder);
        if (activeAdapter.listDir) {
          await ensureDirLoaded(folder, activeAdapter);
        } else {
          setEntries(await activeAdapter.listEntries());
        }
        await openPath(targetPath, {
          heading: override?.heading ?? null,
          vaultAdapter: activeAdapter,
          onHome: override?.onHome,
          pushUrl: !override?.onHome,
        });
      } catch (err) {
        setDocError(err instanceof Error ? err.message : 'Could not create daily note.');
      }
    },
    [adapter, entries, dailyConfig, openPath, ensureDirLoaded],
  );

  // Home: today's daily note beside the calendar and messages
  const openHome = useCallback(
    async (options?: {
      pushUrl?: boolean;
      vaultAdapter?: VaultAdapter;
      vaultEntries?: VaultEntry[];
      config?: DailyNotesConfig;
    }) => {
      const activeAdapter = options?.vaultAdapter ?? adapter;
      if (!activeAdapter) return;
      setView('home');
      setPanelOpen(savedPanelOpen());
      if (options?.pushUrl !== false && urlView() !== 'home') {
        window.history.pushState({ view: 'home' }, '', '?view=home');
      }
      const path = buildDailyDatePath(
        formatLocalDate(new Date()),
        options?.vaultEntries ?? entries,
        options?.config ?? dailyConfig,
      );
      if (path === activePath && !options?.vaultAdapter) return;
      try {
        await activeAdapter.readFile(path);
        await openPath(path, { pushUrl: false, vaultAdapter: activeAdapter, onHome: true });
      } catch {
        setActivePath(null);
        setDocError(null);
      }
    },
    [activePath, adapter, entries, dailyConfig, openPath],
  );

  const openMessages = useCallback((target: MessagesTarget, pushUrl = true) => {
    setView('messages');
    setMessagesTarget(target);
    if (pushUrl) {
      const { tab, chat, thread } = target;
      const next = '?' + query({ view: 'messages', tab: tab !== 'inbox' && tab, chat, thread });
      if (window.location.search !== next) window.history.pushState({ view: 'messages' }, '', next);
    }
  }, []);

  // Immediately append a quick-captured note/task into today's `## Open loops` section
  const handleQuickCaptureToOpenLoops = useCallback(
    async (rawText: string) => {
      if (!adapter) return;
      const dateStr = formatLocalDate(new Date());
      const targetPath = buildDailyDatePath(dateStr, entries, dailyConfig);

      const formattedLines = rawText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          if (/^(?:[-*+]|\d+\.)\s+/.test(line)) return line;
          return `- ${line}`;
        });
      if (formattedLines.length === 0) return;

      const isCurrentlyOpen = activePath === targetPath;
      let existingContent = '';
      let existingMtime: number | undefined;
      let createdNewFile = false;

      if (isCurrentlyOpen) {
        if (saveTimerRef.current) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        existingContent = activeContent;
        existingMtime = activeMtime;
      } else {
        try {
          const file = await adapter.readFile(targetPath);
          existingContent = file.content;
          existingMtime = file.mtime;
        } catch {
          // Today's daily note doesn't exist yet — create from template
          existingContent = `---\ntype: daily\n---\n\n# ${dateStr}\n\n## Open loops\n`;
          if (dailyConfig.template) {
            const tplCandidates = [
              dailyConfig.template.endsWith('.md')
                ? dailyConfig.template
                : `${dailyConfig.template}.md`,
              dailyConfig.template,
            ];
            for (const cand of tplCandidates) {
              try {
                const tpl = await adapter.readFile(cand);
                existingContent = tpl.content
                  .replace(/\{\{date(?::[^}]*)?\}\}/g, dateStr)
                  .replace(/\{\{title\}\}/g, dateStr);
                break;
              } catch {
                // try next candidate
              }
            }
          }
          createdNewFile = true;
        }
      }

      const nextContent = appendLineToSection(existingContent, 'Open loops', formattedLines);
      let nextMtime: number;
      if (createdNewFile) {
        const created = await adapter.createFile(targetPath, nextContent);
        nextMtime = created.mtime;
        const folder = targetPath.includes('/')
          ? targetPath.slice(0, targetPath.lastIndexOf('/'))
          : '';
        loadedDirsRef.current.delete(folder);
        if (adapter.listDir) {
          void ensureDirLoaded(folder, adapter);
        } else {
          void adapter.listEntries().then(setEntries);
        }
      } else {
        const res = await adapter.writeFile(targetPath, nextContent, existingMtime);
        nextMtime = res.mtime;
      }

      if (isCurrentlyOpen) {
        setActiveContent(nextContent);
        setActiveMtime(nextMtime);
        setSaveStatus('saved');
      }

      const parts = targetPath.split('/');
      const name = parts[parts.length - 1];
      const folder = parts.slice(0, -1).join('/');
      const entry: VaultEntry = {
        path: targetPath,
        name,
        basename: name.replace(/\.md$/i, ''),
        folder,
        ext: 'md',
        isDir: false,
        ctime: nextMtime,
        mtime: nextMtime,
        size: nextContent.length,
      };
      const meta = buildNoteMetadata(entry, nextContent);
      setNotesByPath((prev) => {
        const next = new Map(prev);
        next.set(targetPath, meta);
        return next;
      });
      adapter.updateCachedNote?.(meta);
    },
    [adapter, entries, dailyConfig, activePath, activeContent, activeMtime, ensureDirLoaded],
  );

  // On-demand Clippings loader for Browser Mode (indexes ONLY Resources/Clippings, matching Leaf Reader)
  const loadClippingsInBrowser = useCallback(
    async (vaultAdapter: VaultAdapter) => {
      if (vaultAdapter.mode !== 'browser' || clippingsLoadedRef.current) return;
      clippingsLoadedRef.current = true;

      clippingsAbortRef.current?.abort();
      const controller = new AbortController();
      clippingsAbortRef.current = controller;

      // Read Clippings.base and Rated.base directly by path (0 directory crawl!)
      const [clipBase, ratedBase] = await Promise.all([
        vaultAdapter
          .readFile('Areas/Tasks/Clippings.base')
          .then((r) => r.content)
          .catch(() =>
            vaultAdapter
              .readFile('Clippings.base')
              .then((r) => r.content)
              .catch(() => null),
          ),
        vaultAdapter
          .readFile('Rated.base')
          .then((r) => r.content)
          .catch(() => null),
      ]);
      if (controller.signal.aborted) return;
      setClippingsBaseSource(clipBase);
      setRatedBaseSource(ratedBase);

      // List ONLY Resources/Clippings (1 single folder!)
      setClippingsIndexing({ active: true, done: 0, total: 0 });
      try {
        const clipFiles = await ensureDirLoaded('Resources/Clippings', vaultAdapter);
        if (controller.signal.aborted) return;
        const mdFiles = clipFiles.filter((e) => !e.isDir && e.ext === 'md');
        const indexed = await vaultAdapter.indexNotes(mdFiles, {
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
            for (const n of indexed) next.set(n.path, n);
            return next;
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setClippingsIndexing((s) => ({ ...s, active: false }));
        }
      }
    },
    [ensureDirLoaded],
  );

  // Activate vault: Browsidian-instant root load in Browser Mode; full fast index in Server/Demo Mode
  const openHomeRef = useRef(openHome);
  openHomeRef.current = openHome;
  const hasDashboardRef = useRef(false);

  // Move Home to the new daily note at midnight
  const shownDay = useRef(today);
  useEffect(() => {
    if (shownDay.current === today) return;
    shownDay.current = today;
    if (view === 'home') void openHomeRef.current({ pushUrl: false });
  }, [today, view]);

  const activateVault = useCallback(
    async (nextAdapter: VaultAdapter) => {
      indexAbortRef.current?.abort();
      clippingsAbortRef.current?.abort();
      const controller = new AbortController();
      indexAbortRef.current = controller;
      loadedDirsRef.current = new Set(['']);
      clippingsLoadedRef.current = false;
      tasksScannedRef.current = false;

      setAdapter(nextAdapter);
      setShowVaultPicker(false);
      setPickerError(null);
      setNotesByPath(new Map());
      setEntries([]);
      setVaultScanning(true);
      setProgressMap(loadProgressMap(nextAdapter.vaultId));
      setRecentPaths(loadRecentPaths(nextAdapter.vaultId));

      try {
        // 1. Fast initial load: root dir (1 call in Browser Mode!) + Obsidian config + cached notes
        const [initialEntries, typesMap, dailyCfg, cachedNotes] = await Promise.all([
          nextAdapter.listEntries(),
          nextAdapter.readPropertyTypes(),
          nextAdapter.readDailyNotesConfig(),
          nextAdapter.loadCachedNotes ? nextAdapter.loadCachedNotes() : Promise.resolve([]),
        ]);
        if (controller.signal.aborted) return;

        setEntries(initialEntries);
        setPropertyTypes(typesMap);
        setDailyConfig(dailyCfg);
        setVaultScanning(false);

        if (cachedNotes.length > 0) {
          setNotesByPath(new Map(cachedNotes.map((n) => [n.path, n])));
        }

        // 2. Open URL-requested document (?note= / ?daily= / ?target=); otherwise stay on full-screen Clippings Home!
        const intent = parseUrlIntent();
        if (intent.daily) {
          void openDailyDate(intent.daily, {
            vaultAdapter: nextAdapter,
            vaultEntries: initialEntries,
            config: dailyCfg,
          });
        } else if (intent.note) {
          void openPath(intent.note, {
            heading: intent.heading,
            line: intent.line,
            pushUrl: false,
            vaultAdapter: nextAdapter,
          });
        } else if (intent.target) {
          const resolved = resolveVaultTarget(intent.target, initialEntries);
          if (resolved.path) {
            void openPath(resolved.path, {
              heading: resolved.heading,
              line: intent.line,
              pushUrl: true,
              vaultAdapter: nextAdapter,
            });
          } else {
            const direct = intent.target.endsWith('.md') || intent.target.endsWith('.base')
              ? intent.target
              : `${intent.target}.md`;
            void openPath(direct, {
              heading: intent.heading,
              line: intent.line,
              pushUrl: true,
              vaultAdapter: nextAdapter,
            });
          }
        } else if (hasDashboardRef.current && urlView() === 'messages') {
          setView('messages');
          setActivePath(null);
        } else if (hasDashboardRef.current && urlView() !== 'clippings') {
          void openHomeRef.current({
            pushUrl: false,
            vaultAdapter: nextAdapter,
            vaultEntries: initialEntries,
            config: dailyCfg,
          });
        } else {
          setActivePath(null);
        }

        // 3. In Browser Mode, DO NOT crawl the whole vault!
        //    Clippings, folders, calendar, Bases, and Tasks load strictly on demand.
        if (nextAdapter.mode === 'browser') {
          return;
        }

        // 4. Server Mode & Demo Mode: fast full-vault Clippings + Bases + Tasks index
        const layout = detectClippingsLayout(initialEntries);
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

        setVaultIndexing({ active: true, done: 0, total: 0 });
        try {
          const allIndexed = await nextAdapter.indexNotes(initialEntries, {
            signal: controller.signal,
            onProgress: (done, total, partial) => {
              setVaultIndexing({ active: done < total, done, total });
              setNotesByPath(new Map(partial.map((n) => [n.path, n])));
            },
          });
          if (!controller.signal.aborted) {
            setNotesByPath(new Map(allIndexed.map((n) => [n.path, n])));
          }
        } finally {
          if (!controller.signal.aborted) {
            setVaultIndexing((s) => ({ ...s, active: false }));
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setVaultScanning(false);
          setDocError(err instanceof Error ? err.message : 'Failed to open vault.');
        }
      }
    },
    [openDailyDate, openPath],
  );

  const activateVaultRef = useRef(activateVault);
  activateVaultRef.current = activateVault;
  const loadClippingsRef = useRef(loadClippingsInBrowser);
  loadClippingsRef.current = loadClippingsInBrowser;
  const ensureDirRef = useRef(ensureDirLoaded);
  ensureDirRef.current = ensureDirLoaded;

  // Trigger lazy Clippings or Bases discovery in Browser Mode (including when on full-screen Clippings Home!)
  useEffect(() => {
    if (!adapter || adapter.mode !== 'browser') return;
    if (!activePath || sidebarTab === 'clippings') {
      void loadClippingsRef.current(adapter);
    }
    if (sidebarTab === 'bases') {
      void ensureDirRef.current('Areas/Tasks', adapter);
      void ensureDirRef.current('Events', adapter);
    }
  }, [adapter, sidebarTab, activePath]);

  // Boot sequence (runs strictly ONCE): Server Mode -> Auto-restored Browser FS Handle -> Demo / Picker
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    (async () => {
      // 1. Check Server Mode
      const serverCfg = await probeServerConfig();
      if (serverCfg) {
        hasDashboardRef.current = !!serverCfg.dashboard;
        setHasDashboard(!!serverCfg.dashboard);
        await activateVaultRef.current(new ServerAdapter(serverCfg));
        setBooting(false);
        return;
      }

      // 2. Check saved Browser FS handle (if permission already granted in this session, auto-connect!)
      const handle = await loadDirectoryHandle();
      if (handle) {
        setSavedHandle(handle);
        const h = handle as FileSystemDirectoryHandle & {
          queryPermission?: (o: { mode: string }) => Promise<string>;
        };
        try {
          if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) === 'granted') {
            await activateVaultRef.current(new BrowserFSAdapter(handle));
            setBooting(false);
            return;
          }
        } catch {
          // prompt required
        }
      }

      // 3. If user was in Demo mode in this browser session (e.g. Cmd+Clicked a link in Demo Mode), restore Demo!
      if (sessionStorage.getItem('leaf-web:mode') === 'demo') {
        await activateVaultRef.current(new DemoAdapter());
        setBooting(false);
        return;
      }

      setBooting(false);
    })();
  }, []);

  // Handle browser Back/Forward buttons
  useEffect(() => {
    const onPopState = () => {
      if (!adapter) return;
      const intent = parseUrlIntent();
      if (intent.note) {
        void openPath(intent.note, { heading: intent.heading, line: intent.line, pushUrl: false });
      } else if (intent.daily) {
        void openDailyDate(intent.daily);
      } else if (hasDashboard && urlView() === 'messages') {
        openMessages(parseMessagesTarget(), false);
      } else if (hasDashboard && urlView() !== 'clippings') {
        void openHome({ pushUrl: false });
      } else {
        openClippingsHome(false);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [adapter, hasDashboard, openPath, openDailyDate, openHome, openMessages, openClippingsHome]);

  // Keep fresh refs for lightweight external-edit polling (Obsidian / scripts / sync)
  const activePathRef = useRef(activePath);
  activePathRef.current = activePath;
  const activeContentRef = useRef(activeContent);
  activeContentRef.current = activeContent;
  const activeMtimeRef = useRef(activeMtime);
  activeMtimeRef.current = activeMtime;
  const saveStatusRef = useRef(saveStatus);
  saveStatusRef.current = saveStatus;
  const notesByPathRef = useRef(notesByPath);
  notesByPathRef.current = notesByPath;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const dailyConfigRef = useRef(dailyConfig);
  dailyConfigRef.current = dailyConfig;

  // Automatically pick up external file edits on disk (every 2s while visible + immediately on focus)
  useEffect(() => {
    if (!adapter || adapter.mode === 'demo') return;
    let cancelled = false;
    let syncing = false;

    const syncOnePath = async (targetPath: string) => {
      if (!targetPath || cancelled) return;
      const ext = targetPath.split('.').pop()?.toLowerCase() ?? '';
      if (ext !== 'md' && ext !== 'base') return;

      const isActive = activePathRef.current === targetPath;
      if (isActive && saveStatusRef.current !== 'saved') return;

      try {
        const res = await adapter.readFile(targetPath);
        if (cancelled) return;

        // Re-check active guard after async read so we never overwrite freshly typed edits
        const stillActive = activePathRef.current === targetPath;
        if (stillActive && saveStatusRef.current !== 'saved') return;

        const existingNote = notesByPathRef.current.get(targetPath);
        const mtimeChanged =
          stillActive
            ? res.mtime !== activeMtimeRef.current || res.content !== activeContentRef.current
            : !existingNote || res.mtime !== existingNote.mtime || res.size !== existingNote.size;

        if (!mtimeChanged) return;

        if (stillActive && res.content !== activeContentRef.current) {
          setActiveContent(res.content);
          setActiveMtime(res.mtime);
        } else if (stillActive && res.mtime !== activeMtimeRef.current) {
          setActiveMtime(res.mtime);
        }

        if (ext === 'md') {
          const parts = targetPath.split('/');
          const name = parts[parts.length - 1];
          const folder = parts.slice(0, -1).join('/');
          const entry: VaultEntry = {
            path: targetPath,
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
            next.set(targetPath, meta);
            return next;
          });
          adapter.updateCachedNote?.(meta);
        }
      } catch {
        // File might not exist yet (e.g. today's daily note) or temporarily locked; ignore
      }
    };

    const runSync = async (includeRecentNotes: boolean) => {
      if (cancelled || syncing || document.visibilityState !== 'visible') return;
      syncing = true;
      try {
        const pathsToCheck: string[] = [];
        if (activePathRef.current) pathsToCheck.push(activePathRef.current);

        const todayPath = buildDailyDatePath(
          formatLocalDate(new Date()),
          entriesRef.current,
          dailyConfigRef.current,
        );
        if (todayPath && !pathsToCheck.includes(todayPath)) {
          pathsToCheck.push(todayPath);
        }

        for (const p of pathsToCheck) {
          await syncOnePath(p);
        }

        // On tab focus (e.g. returning from Obsidian), also check recently modified indexed notes
        if (includeRecentNotes && !cancelled) {
          const seen = new Set(pathsToCheck);
          const recentNotes = Array.from(notesByPathRef.current.values())
            .filter((n) => !seen.has(n.path))
            .sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
            .slice(0, 16);

          const concurrency = 3;
          let idx = 0;
          const worker = async () => {
            while (!cancelled && idx < recentNotes.length) {
              const note = recentNotes[idx++];
              await syncOnePath(note.path);
            }
          };
          await Promise.all(
            Array.from({ length: Math.min(concurrency, recentNotes.length) }, () => worker()),
          );
        }
      } finally {
        syncing = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void runSync(false);
    }, 2000);

    const onFocus = () => {
      void runSync(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runSync(true);
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [adapter]);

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

  const handleAddTag = useCallback(
    async (notePath: string, tagToAdd: string) => {
      const clean = tagToAdd.replace(/^#/, '').trim();
      if (!clean) return;
      await patchNoteProperties(notePath, (source) => {
        const parsed = parseMarkdownNote(source);
        const currentTags = normalizeTagList(parsed.properties.tags);
        if (currentTags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
          return { changes: {} };
        }
        return { changes: { tags: [...currentTags, clean] } };
      });
    },
    [patchNoteProperties],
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

  const handleRateNote = useCallback(
    async (path: string, rating: number | null) => {
      await patchNoteProperties(path, (source) => {
        const parsed = parseMarkdownNote(source);
        const key = getRatingKey(parsed.properties);
        return { changes: { [key]: rating } };
      });
    },
    [patchNoteProperties],
  );

  const handleQuickRate = useCallback(
    async (rating: number | null) => {
      if (!activePath) return;
      await handleRateNote(activePath, rating);
    },
    [activePath, handleRateNote],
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

  // Helper to mutate a single task's source file on disk and refresh the vault index immediately
  const mutateVaultTask = useCallback(
    async (task: VaultTask, transform: (source: string) => string) => {
      if (!adapter) return;
      const latest = await adapter.readFile(task.path);
      const updated = transform(latest.content);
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

  // Live toggle / inline edit / cancel of any task inside an Obsidian ```tasks query block
  const handleToggleVaultTask = useCallback(
    async (task: VaultTask) => {
      await mutateVaultTask(task, (src) => toggleTaskAtLine(src, task.lineNumber));
    },
    [mutateVaultTask],
  );

  const handleEditVaultTask = useCallback(
    async (task: VaultTask, nextDescription: string) => {
      await mutateVaultTask(task, (src) =>
        editTaskAtLine(src, task.lineNumber, nextDescription),
      );
    },
    [mutateVaultTask],
  );

  const handleCancelVaultTask = useCallback(
    async (task: VaultTask) => {
      await mutateVaultTask(task, (src) => cancelTaskAtLine(src, task.lineNumber));
    },
    [mutateVaultTask],
  );

  const handleNavigateWikilink = useCallback(
    async (rawTarget: string) => {
      const currentFolder = activePath?.includes('/')
        ? activePath.slice(0, activePath.lastIndexOf('/'))
        : '';
      const resolved = resolveVaultTarget(rawTarget, entries, currentFolder);
      if (resolved.path) {
        await openPath(resolved.path, { heading: resolved.heading });
        return;
      }

      // In lazy Browser Mode, probe likely paths directly by handle without crawling the vault
      if (adapter) {
        const [targetPart, headingPart] = rawTarget.split('#');
        const clean = targetPart.trim().replace(/^\/+/, '');
        const hasExt = /\.[a-z0-9]{1,8}$/i.test(clean);
        const withExt = hasExt ? clean : `${clean}.md`;
        const candidates = [
          withExt,
          currentFolder ? `${currentFolder}/${withExt}` : '',
          `Areas/Tasks/${withExt}`,
          `Projects/${withExt}`,
          `Events/${withExt}`,
          `Resources/Clippings/${withExt}`,
          `Areas/${withExt}`,
          `Areas/Journal/${withExt}`,
        ].filter(Boolean);

        for (const cand of candidates) {
          try {
            await adapter.readFile(cand);
            await openPath(cand, { heading: headingPart?.trim() || null });
            return;
          } catch {
            // try next candidate
          }
        }
      }

      setDocError(`Could not find note “${rawTarget}” in this vault.`);
    },
    [activePath, entries, adapter, openPath],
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
  const activeNoteRating = (() => {
    if (!isMdDoc || !activePath) return null;
    const base = activePath.split('/').pop()?.replace(/\.md$/i, '') ?? activePath;
    const p = parseMarkdownNote(activeContent, base);
    return getNumericValue(p.properties[getRatingKey(p.properties)]);
  })();

  return (
    <div className={`app-shell ${sidebarOpen ? 'sidebar-open' : 'sidebar-closed'} ${view}-view ${showPanel ? 'panel-open' : ''}`}>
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

          {hasDashboard && (
            <>
              <a
                href="?view=home"
                title="Home"
                className={`btn btn-ghost btn-sm daily-today-btn ${view === 'home' ? 'active' : ''}`}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  void openHome();
                }}
              >
                <LayoutDashboard size={14} />
                <span>Home</span>
              </a>
              <a
                href="?view=messages"
                title="Messages"
                className={`btn btn-ghost btn-sm daily-today-btn ${view === 'messages' ? 'active' : ''}`}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  openMessages({ tab: 'inbox' });
                }}
              >
                <MessageSquare size={14} />
                <span>Messages</span>
              </a>
            </>
          )}

          <a
            href="?view=clippings"
            className={`btn btn-ghost btn-sm daily-today-btn ${view === 'doc' && !activePath ? 'active' : ''}`}
            title="Clippings Home (Cmd/Ctrl+click for new tab)"
            onClick={(e) => {
              if (isModifiedClick(e)) return;
              e.preventDefault();
              openClippingsHome(true);
            }}
          >
            <BookMarked size={14} />
            <span>Clippings</span>
          </a>

          {homeEntry && (
            <a
              href={buildNoteHref(homeEntry.path)}
              className={`icon-btn ${activePath === homeEntry.path ? 'active' : ''}`}
              title="Vault Home.md (Cmd/Ctrl+click for new tab)"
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
            activePath={view === 'doc' ? activePath : null}
            onOpenCalendar={(folder) => void ensureDirLoaded(folder)}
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
          {isMdDoc && saveStatus === 'saving' && <span className="save-pill">Saving…</span>}
          {isMdDoc && saveStatus === 'dirty' && (
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => handleChangeContent(activeContent, true)}
              title="Save now (Cmd/Ctrl+S)"
            >
              <Save size={13} />
              <span>Save</span>
            </button>
          )}
          {isMdDoc && saveStatus === 'error' && (
            <span className="save-pill error" title={saveError ?? ''}>
              Save failed
            </span>
          )}

          {canTogglePanel && (
            <button
              type="button"
              className={`icon-btn ${showPanel ? 'active' : ''}`}
              onClick={togglePanel}
              title={(showPanel ? 'Hide' : 'Show') + ' calendar and messages (Cmd/Ctrl+J)'}
              aria-label="Calendar and messages"
              aria-pressed={showPanel}
            >
              <PanelRight size={16} />
            </button>
          )}

          {/* Single unified menu popover for Note view, Appearance, and Vault controls */}
          <div className="popover-anchor" ref={menuAnchorRef}>
            <button
              type="button"
              className={`icon-btn ${showSettings ? 'active' : ''}`}
              onClick={() => setShowSettings((v) => !v)}
              title="Note, appearance & vault options"
              aria-label="More options"
            >
              <MoreHorizontal size={16} />
            </button>

            {showSettings && (
              <div className="popover-card settings-popover unified-menu-popover">
                {isMdDoc && activePath && (
                  <>
                    <div className="settings-section">
                      <div className="settings-label">Note view</div>
                      <div className="segmented-control">
                        <button
                          type="button"
                          className={editorMode === 'live' ? 'active' : ''}
                          onClick={() => setEditorMode('live')}
                        >
                          <Edit3 size={12} />
                          <span>Live</span>
                        </button>
                        <button
                          type="button"
                          className={editorMode === 'read' ? 'active' : ''}
                          onClick={() => setEditorMode('read')}
                        >
                          <BookOpen size={12} />
                          <span>Read</span>
                        </button>
                        <button
                          type="button"
                          className={editorMode === 'source' ? 'active' : ''}
                          onClick={() => setEditorMode('source')}
                        >
                          <Code2 size={12} />
                          <span>Source</span>
                        </button>
                      </div>
                    </div>

                    <div className="settings-section">
                      <div className="menu-action-row">
                        <button
                          type="button"
                          className={`btn btn-ghost btn-sm menu-action-btn ${showToc ? 'active' : ''}`}
                          onClick={() => {
                            setShowToc((v) => !v);
                            setShowSettings(false);
                          }}
                        >
                          <List size={14} />
                          <span>{showToc ? 'Hide outline' : 'Outline'}</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm menu-action-btn"
                          onClick={() => {
                            const name = activePath.split('/').pop() ?? activePath;
                            setPropertiesTarget({
                              path: activePath,
                              name,
                              source: activeContent,
                              mtime: activeMtime,
                            });
                            setShowSettings(false);
                          }}
                        >
                          <SlidersHorizontal size={14} />
                          <span>Properties</span>
                        </button>
                      </div>
                    </div>

                    <div className="settings-section">
                      <div className="settings-label">
                        Rate note {activeNoteRating !== null && <span>{activeNoteRating}/7</span>}
                      </div>
                      <div className="rating-picker compact">
                        {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={`rating-pill ${activeNoteRating === n ? 'active' : ''}`}
                            onClick={() => {
                              void handleQuickRate(activeNoteRating === n ? null : n);
                              setShowSettings(false);
                            }}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="menu-divider" />
                  </>
                )}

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
                    {(['sans', 'serif', 'mono'] as const).map((f) => (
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

                <div className="menu-divider" />

                <div className="settings-section">
                  <div className="menu-action-row">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm menu-action-btn"
                      onClick={() => {
                        setShowSettings(false);
                        void handleRefreshVault();
                      }}
                    >
                      <RefreshCw size={13} />
                      <span>Refresh</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm menu-action-btn"
                      onClick={() => {
                        setShowSettings(false);
                        setShowVaultPicker(true);
                      }}
                      title="Switch vault"
                    >
                      <FolderKanban size={13} />
                      <span>{adapter.vaultName}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className={`workspace-body ${view === 'home' ? 'home' : ''}`}>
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
                suggestedTags={tagSuggestions.clippingTags}
                activePath={activePath}
                progressMap={progressMap}
                indexing={clippingsIndexing}
                savingPaths={savingPaths}
                onSelectNote={(p) => void openPath(p)}
                onAddTag={(note, tag) => void handleAddTag(note.path, tag)}
                onRemoveTag={(note, tag) => void handleRemoveTag(note.path, tag)}
                onOpenProperties={(note) => void handleOpenPropertiesForPath(note.path, note.name)}
              />
            )}

            {sidebarTab === 'files' && (
              <FileTreePane
                entries={entries}
                activePath={activePath}
                scanning={vaultScanning}
                onSelectFile={(p) => void openPath(p)}
                onExpandFolder={(dirPath) => {
                  void ensureDirLoaded(dirPath);
                }}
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
        {view === 'messages' && beeper && (
          <MessagesView status={beeper} live={beeperLive} target={messagesTarget} onNavigate={openMessages} />
        )}
        <main className="main-pane" hidden={view === 'messages'}>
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

          {view === 'home' && !activePath ? (
            <div className="home-start">
              <p>No note for today yet.</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void openDailyDate('today', { onHome: true })}
              >
                Start today's note
              </button>
            </div>
          ) : !activePath ? (
            <ClippingsHome
              clippingsNotes={clippingsNotes}
              clippingsBaseSource={clippingsBaseSource}
              ratedBaseSource={ratedBaseSource}
              suggestedTags={tagSuggestions.clippingTags}
              progressMap={progressMap}
              indexing={adapter.mode === 'browser' ? clippingsIndexing : vaultIndexing}
              savingPaths={savingPaths}
              onSelectNote={(p) => void openPath(p)}
              onAddTag={(note, tag) => void handleAddTag(note.path, tag)}
              onRemoveTag={(note, tag) => void handleRemoveTag(note.path, tag)}
              onToggleUnread={(note) => void handleToggleUnread(note)}
              onRateNote={(note, r) => void handleRateNote(note.path, r)}
              onOpenProperties={(note) => void handleOpenPropertiesForPath(note.path, note.name)}
            />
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
              onIndexVault={
                adapter.mode === 'browser'
                  ? () => {
                      const def = parseBaseFile(activeContent);
                      const scoped = extractBaseFolders(def);
                      const folders =
                        scoped.length > 0
                          ? scoped
                          : [
                              'Resources/Clippings',
                              'Projects',
                              'Events',
                              'Areas/Journal',
                              'Areas/Triage',
                              'Areas/Tasks',
                            ];
                      void indexFoldersInBrowser(folders);
                    }
                  : undefined
              }
              onSelectNote={(p) => void openPath(p)}
              onNavigateWikilink={(t) => void handleNavigateWikilink(t)}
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
              suggestedNoteTags={tagSuggestions.noteTags}
              suggestedTaskTags={tagSuggestions.taskTags}
              settings={settings}
              mode={editorMode}
              showToc={showToc}
              initialScrollTop={progressMap[activePath]?.scrollTop}
              targetHeading={activeHeading}
              targetLine={activeLine}
              navNonce={navNonce}
              saveError={saveError}
              onChangeMode={setEditorMode}
              onChangeContent={handleChangeContent}
              onToggleUnread={(note) => void handleToggleUnread(note)}
              onQuickRate={(r) => void handleQuickRate(r)}
              onAddTag={(tag) => void handleAddTag(activePath, tag)}
              onRemoveTag={(tag) => void handleRemoveTag(activePath, tag)}
              onNavigateWikilink={(t) => void handleNavigateWikilink(t)}
              onNavigatePath={(p, h, l) => void openPath(p, { heading: h, line: l })}
              onOpenDailyDate={(d) => void openDailyDate(d)}
              onToggleVaultTask={handleToggleVaultTask}
              onEditVaultTask={handleEditVaultTask}
              onCancelVaultTask={handleCancelVaultTask}
              onScanTasks={
                adapter.mode === 'browser'
                  ? () => {
                      tasksScannedRef.current = true;
                      void indexFoldersInBrowser([
                        'Areas/Journal',
                        'Areas/Triage',
                        'Projects',
                        'Events',
                        'Areas',
                      ]);
                    }
                  : undefined
              }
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

        {showPanel && (
          <HomePanel
            today={today}
            status={beeper}
            screens={panelScreens}
            onScreens={setPanelScreens}
            onOpenMessages={openMessages}
          />
        )}
      </div>

      {/* Properties Editor Modal */}
      {propertiesTarget && (
        <PropertiesModal
          notePath={propertiesTarget.path}
          noteName={propertiesTarget.name}
          source={propertiesTarget.source}
          propertyTypes={propertyTypes}
          suggestedTags={tagSuggestions.noteTags}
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

      {/* Always-available Quick Capture widget -> today's Open loops */}
      <QuickCaptureWidget
        entries={entries}
        suggestedTags={[...tagSuggestions.taskTags, ...tagSuggestions.noteTags]}
        onCapture={handleQuickCaptureToOpenLoops}
        onOpenTodayOpenLoops={() => void openDailyDate('today', { heading: 'Open loops' })}
      />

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
