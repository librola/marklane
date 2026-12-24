import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Code2,
  Columns2,
  Command,
  Download,
  Eye,
  FileText,
  FolderOpen,
  History,
  Lock,
  LockOpen,
  Maximize2,
  Minimize2,
  Palette,
  PanelLeft,
  Save,
  Search,
  Settings,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  ApiClientError,
  api,
  type ConflictPayload,
  type DirectoryEntry,
  type LineEnding,
  type OpenedDocument,
  type RootFolderItem,
  type SearchHit,
  type SupportedEncoding,
} from './api/client';
import {
  authorizeSpecificUserFolder,
  initializeHostEnvironment,
  listenForAuthCallbackMessage,
  openHostFileManager,
  pickSharedFolder,
  pickSingleMarkdownFile,
  pickUserFolder,
  updateHostExitTips,
  updateHostWindowTitle,
} from './fnos/trimBridge';
import {
  computeDocumentStats,
  extractOutline,
  type OutlineItem,
} from './editor/markdownCodec';
import { WysiwygEditor, type WysiwygEditorHandle } from './editor/WysiwygEditor';
import { SourceEditor, type SourceEditorHandle } from './editor/SourceEditor';
import { Sidebar, type SidebarTab } from './components/Sidebar';
import { ExportModal } from './components/ExportModal';
import { HistoryModal } from './components/HistoryModal';
import { ConflictModal } from './components/ConflictModal';
import { CommandPalette, type PaletteCommand } from './components/CommandPalette';
import { SettingsModal, type SettingsSectionId } from './components/SettingsModal';
import { FindReplaceBar, type FindReplaceState } from './components/FindReplaceBar';
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  savePreferences,
  type EditorPreferences,
  type PaperWidth,
  type ThemeId,
} from './editor/preferences';

type ViewMode = 'wysiwyg' | 'split' | 'source';

const THEMES: Array<{ id: ThemeId; label: string; dark: boolean; swatch: string }> = [
  { id: 'light', label: '浅色', dark: false, swatch: '#2563eb' },
  { id: 'sepia', label: '护眼', dark: false, swatch: '#b45309' },
  { id: 'dark', label: '深色', dark: true, swatch: '#60a5fa' },
];

const ENCODINGS: SupportedEncoding[] = [
  'utf-8',
  'utf-8-bom',
  'utf-16le',
  'utf-16be',
  'gb18030',
  'gbk',
  'big5',
  'shift_jis',
  'windows-1252',
];

function isNonMarkdownPath(filePath?: string | null): boolean {
  return Boolean(filePath && !/\.(md|markdown|mdown|mkd|mdx)$/i.test(filePath));
}

function isTabDirty(
  content: string,
  encoding: SupportedEncoding,
  lineEnding: LineEnding,
  doc: OpenedDocument,
): boolean {
  return content !== doc.content || encoding !== doc.encoding || lineEnding !== doc.lineEnding;
}

interface OpenTab {
  id: string;
  doc: OpenedDocument;
  content: string;
  dirty: boolean;
  saving: boolean;
  encoding: SupportedEncoding;
  lineEnding: LineEnding;
  reloadRev: number;
  editRev?: number;
  markdownRenderOverride?: boolean;
  conflictDeferred?: boolean;
}

interface ConflictState {
  tabId: string;
  path: string;
  payload: ConflictPayload;
}

interface PendingEntryAuth {
  filePath: string;
  parentDir?: string;
  semanticParentDir?: string;
  reason?: 'NOT_AUTHORIZED' | 'ACL_DENIED';
}

let nextTabUid = 1;
function makeTabId(): string {
  return `tab-${Date.now()}-${nextTabUid++}`;
}

export const App: React.FC = () => {
  const initialPrefsBundle = useMemo(() => loadPreferences(), []);
  const hasExplicitSavedThemeRef = useRef<boolean>(initialPrefsBundle.hasSavedTheme);

  const [prefs, setPrefs] = useState<EditorPreferences>(() => {
    if (initialPrefsBundle.hasSavedTheme) {
      return initialPrefsBundle.prefs;
    }
    const prefersDark =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    return { ...initialPrefsBundle.prefs, theme: prefersDark ? 'dark' : 'light' };
  });

  const updatePrefs = useCallback((patch: Partial<EditorPreferences>) => {
    if (patch.theme) {
      hasExplicitSavedThemeRef.current = true;
    }
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePreferences(next);
      return next;
    });
  }, []);

  const resetPrefs = useCallback(() => {
    hasExplicitSavedThemeRef.current = true;
    savePreferences(DEFAULT_PREFERENCES);
    setPrefs(DEFAULT_PREFERENCES);
  }, []);

  const themeId = prefs.theme;
  const paperWidth = prefs.paperWidth;
  const autoSave = prefs.autoSave;
  const readOnlyMode = prefs.readOnlyMode;

  const selectTheme = useCallback(
    (next: ThemeId) => {
      updatePrefs({ theme: next });
    },
    [updatePrefs],
  );
  const setThemeId = useCallback(
    (next: ThemeId | ((curr: ThemeId) => ThemeId)) => {
      setPrefs((prev) => ({
        ...prev,
        theme: typeof next === 'function' ? next(prev.theme) : next,
      }));
    },
    [],
  );
  const setPaperWidth = useCallback(
    (next: PaperWidth) => {
      updatePrefs({ paperWidth: next });
    },
    [updatePrefs],
  );
  const toggleAutoSave = useCallback(() => {
    setPrefs((prev) => {
      const next = { ...prev, autoSave: !prev.autoSave };
      savePreferences(next);
      return next;
    });
  }, []);

  const [viewMode, setViewMode] = useState<ViewMode>('wysiwyg');
  const [immersive, setImmersive] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 900);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('files');
  const [focusMode, setFocusMode] = useState(false);
  const [typewriterMode, setTypewriterMode] = useState(false);
  const [syncScroll, setSyncScroll] = useState(true);
  const [splitRatio, setSplitRatio] = useState(50);

  const [isAdmin, setIsAdmin] = useState(false);
  const [username, setUsername] = useState('');
  const [devMode, setDevMode] = useState(false);
  const [userRoots, setUserRoots] = useState<RootFolderItem[]>([]);
  const [sharedRoots, setSharedRoots] = useState<RootFolderItem[]>([]);
  const [treeCache, setTreeCache] = useState<Record<string, DirectoryEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});

  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [pendingEntry, setPendingEntry] = useState<PendingEntryAuth | null>(null);

  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searchStats, setSearchStats] = useState<{
    scannedFiles: number;
    skippedFiles: number;
    truncated: boolean;
  } | null>(null);
  const [searching, setSearching] = useState(false);

  const [wysiwygScrollRatio, setWysiwygScrollRatio] = useState<number | null>(null);
  const [sourceScrollRatio, setSourceScrollRatio] = useState<number | null>(null);
  const [headingJump, setHeadingJump] = useState<{ index: number; seq: number } | null>(null);
  const [sourceJump, setSourceJump] = useState<{ path: string; line: number; seq: number } | null>(null);

  const [exportOpen, setExportOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('general');
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [findState, setFindState] = useState<FindReplaceState>({
    open: false,
    showReplace: false,
    query: '',
    replacement: '',
    caseSensitive: false,
    wholeWord: false,
    isRegexp: false,
  });
  const [findMatches, setFindMatches] = useState<{ count: number; index: number }>({
    count: 0,
    index: -1,
  });
  const [findFocusSeq, setFindFocusSeq] = useState(0);
  const findStateRef = useRef<FindReplaceState>(findState);
  findStateRef.current = findState;
  const findMatchesRef = useRef(findMatches);
  findMatchesRef.current = findMatches;
  const lastFocusedPaneRef = useRef<'wysiwyg' | 'source'>('wysiwyg');
  const wysiwygRef = useRef<WysiwygEditorHandle | null>(null);
  const sourceRef = useRef<SourceEditorHandle | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const autoSaveTimersRef = useRef<Map<string, { timer: number; rev: number; delay: number }>>(new Map());
  const tabBaselineRef = useRef<Map<string, { sha256: string; content: string; encoding: SupportedEncoding; lineEnding: LineEnding }>>(new Map());
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  const panesRef = useRef<HTMLDivElement | null>(null);
  const jumpSeqRef = useRef(0);
  const openSeqRef = useRef(0);
  const openAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);

  const tabsRef = useRef<OpenTab[]>(tabs);
  tabsRef.current = tabs;
  const activePathRef = useRef<string | null>(activePath);
  activePathRef.current = activePath;
  const expandedDirsRef = useRef<Record<string, boolean>>(expandedDirs);
  expandedDirsRef.current = expandedDirs;
  const pendingEntryRef = useRef<PendingEntryAuth | null>(pendingEntry);
  pendingEntryRef.current = pendingEntry;
  const savingTabIdsRef = useRef<Set<string>>(new Set());
  const queuedSaveTabIdsRef = useRef<Set<string>>(new Set());

  const activeTheme = useMemo(
    () => THEMES.find((t) => t.id === themeId) ?? THEMES[0]!,
    [themeId],
  );
  const activeTab = useMemo(
    () => tabs.find((t) => t.doc.path === activePath) ?? null,
    [tabs, activePath],
  );
  const conflictTab = useMemo(
    () => (conflict ? tabs.find((t) => t.doc.path === conflict.path) ?? null : null),
    [tabs, conflict],
  );
  const activeIsNonMd = useMemo(
    () => isNonMarkdownPath(activeTab?.doc.path),
    [activeTab?.doc.path],
  );
  const activeMarkdownRenderEnabled =
    !activeIsNonMd || (activeTab?.markdownRenderOverride ?? prefs.renderNonMdAsMarkdown);
  const activeIsPlainText = !activeMarkdownRenderEnabled;
  const effectiveViewMode: ViewMode =
    activeIsPlainText || activeTab?.doc.largeFileMode ? 'source' : viewMode;
  const effectiveEditable = Boolean(activeTab?.doc.permissions.writable) && !readOnlyMode;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  const toggleReadOnlyMode = useCallback(() => {
    let enteringReadOnly = false;
    setPrefs((prev) => {
      enteringReadOnly = !prev.readOnlyMode;
      const next = { ...prev, readOnlyMode: enteringReadOnly };
      savePreferences(next);
      return next;
    });
    window.setTimeout(() => {
      showToast(enteringReadOnly ? '已开启只读模式（仅看效果，防误触修改）' : '已切换为编辑模式');
    }, 0);
  }, [showToast]);

  const toggleActiveNonMdMarkdown = useCallback(() => {
    const currentPath = activePathRef.current;
    if (!currentPath || !isNonMarkdownPath(currentPath)) return;
    const currentTab = tabsRef.current.find((t) => t.doc.path === currentPath);
    if (!currentTab || currentTab.doc.largeFileMode) return;
    const nextEnabled = !(currentTab.markdownRenderOverride ?? prefs.renderNonMdAsMarkdown);
    setTabs((prev) =>
      prev.map((t) =>
        t.doc.path === currentPath ? { ...t, markdownRenderOverride: nextEnabled } : t,
      ),
    );
    if (nextEnabled) {
      setViewMode((m) => (m === 'source' ? 'wysiwyg' : m));
    }
    showToast(
      nextEnabled
        ? '已对此文档启用 Markdown 渲染'
        : '已切换为纯文本纸张展示（禁用 Markdown 渲染）',
    );
  }, [prefs.renderNonMdAsMarkdown, showToast]);

  useEffect(() => {
    document.documentElement.dataset.theme = themeId;
    document.documentElement.dataset.polarity = activeTheme.dark ? 'dark' : 'light';
  }, [themeId, activeTheme.dark]);

  useEffect(() => {
    document.documentElement.style.setProperty('--editor-font-size', `${prefs.fontSize}px`);
    document.documentElement.style.setProperty('--editor-line-height', String(prefs.lineHeight));
  }, [prefs.fontSize, prefs.lineHeight]);

  // Close theme popover on outside click or Escape
  useEffect(() => {
    if (!themeMenuOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (themeMenuRef.current && !themeMenuRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [themeMenuOpen]);

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      try {
        const res = await api.listTree(dirPath);
        setTreeCache((prev) => ({ ...prev, [dirPath]: res.entries }));
        return res.entries;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '读取目录失败');
        return [];
      }
    },
    [showToast],
  );

  const openDocument = useCallback(
    async (
      filePath: string,
      opts?: { encoding?: SupportedEncoding; entry?: boolean; jumpLine?: number; forceReload?: boolean },
    ): Promise<boolean> => {
      const existing = tabsRef.current.find((t) => t.doc.path === filePath);
      if (existing && !opts?.encoding && !opts?.forceReload) {
        openSeqRef.current += 1;
        setActivePath(filePath);
        setPendingEntry(null);
        if (opts?.jumpLine) {
          const rendersAsMd =
            !isNonMarkdownPath(filePath) ||
            Boolean(existing.markdownRenderOverride ?? prefs.renderNonMdAsMarkdown);
          if (rendersAsMd && viewMode === 'wysiwyg') {
            setViewMode('split');
          }
          jumpSeqRef.current += 1;
          setSourceJump({ path: filePath, line: opts.jumpLine, seq: jumpSeqRef.current });
        }
        if (window.innerWidth <= 768) {
          setSidebarOpen(false);
        }
        return true;
      }

      openAbortRef.current?.abort();
      const controller = new AbortController();
      openAbortRef.current = controller;
      const mySeq = ++openSeqRef.current;

      try {
        const doc = await api.openFile(filePath, {
          encoding: opts?.encoding,
          entry: opts?.entry,
          signal: controller.signal,
        });
        if (mySeq !== openSeqRef.current) return false;

        // If opened via symlink/alias pointing to an already-open dirty canonical doc, focus it instead of clobbering
        const existingCanonical = tabsRef.current.find((t) => t.doc.path === doc.path);
        if (existingCanonical && existingCanonical.dirty && !opts?.encoding && !opts?.forceReload) {
          setActivePath(doc.path);
          setPendingEntry(null);
          if (opts?.jumpLine) {
            const rendersAsMd =
              !isNonMarkdownPath(doc.path) ||
              Boolean(existingCanonical.markdownRenderOverride ?? prefs.renderNonMdAsMarkdown);
            if (rendersAsMd && viewMode === 'wysiwyg') {
              setViewMode('split');
            }
            jumpSeqRef.current += 1;
            setSourceJump({ path: doc.path, line: opts.jumpLine, seq: jumpSeqRef.current });
          }
          return true;
        }

        setTabs((prev) => {
          const idx = prev.findIndex((t) => t.doc.path === doc.path);
          const id = idx >= 0 ? prev[idx]!.id : makeTabId();
          tabBaselineRef.current.set(id, {
            sha256: doc.sha256,
            content: doc.content,
            encoding: doc.encoding,
            lineEnding: doc.lineEnding,
          });
          const nextTab: OpenTab = {
            id,
            doc,
            content: doc.content,
            dirty: false,
            saving: false,
            encoding: doc.encoding,
            lineEnding: doc.lineEnding,
            reloadRev: (idx >= 0 ? prev[idx]!.reloadRev : 0) + 1,
            markdownRenderOverride: idx >= 0 ? prev[idx]!.markdownRenderOverride : undefined,
            conflictDeferred: false,
          };
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = nextTab;
            return copy;
          }
          return [...prev, nextTab];
        });
        setActivePath(doc.path);
        setPendingEntry(null);
        if (doc.largeFileMode) {
          showToast('检测到大文件（>2 MiB），已自动切换至轻量源码模式以保障流畅');
        }
        if (opts?.jumpLine) {
          const existingTab = tabsRef.current.find((t) => t.doc.path === doc.path);
          const rendersAsMd =
            !isNonMarkdownPath(doc.path) ||
            Boolean(existingTab?.markdownRenderOverride ?? prefs.renderNonMdAsMarkdown);
          if (rendersAsMd && !doc.largeFileMode && viewMode === 'wysiwyg') {
            setViewMode('split');
          }
          jumpSeqRef.current += 1;
          setSourceJump({ path: doc.path, line: opts.jumpLine, seq: jumpSeqRef.current });
        }
        if (window.innerWidth <= 768) {
          setSidebarOpen(false);
        }
        return true;
      } catch (err) {
        if (mySeq !== openSeqRef.current) return false;
        if (err instanceof ApiClientError && err.code === 'ABORTED') return false;

        if (
          err instanceof ApiClientError &&
          (err.code === 'NOT_AUTHORIZED' || err.code === 'ACL_DENIED')
        ) {
          const details = (err.payload?.details ?? {}) as {
            parentDir?: string;
            semanticParentDir?: string;
          };
          const fallbackParent = filePath.includes('/')
            ? filePath.slice(0, filePath.lastIndexOf('/'))
            : undefined;
          setPendingEntry({
            filePath,
            parentDir: details.parentDir || fallbackParent,
            semanticParentDir: details.semanticParentDir,
            reason: err.code as 'NOT_AUTHORIZED' | 'ACL_DENIED',
          });
        }
        showToast(err instanceof Error ? err.message : '打开文档失败');
        return false;
      }
    },
    [showToast, viewMode, prefs.renderNonMdAsMarkdown],
  );

  const refreshRoots = useCallback(
    async (autoOpenFirst = false) => {
      try {
        const { userRoots: uRoots, sharedRoots: sRoots } = await api.getRoots();
        setUserRoots(uRoots);
        setSharedRoots(sRoots);

        const allRoots = [...uRoots, ...sRoots];
        const validRootPaths = allRoots.map((r) => r.path);

        // Prune revoked roots from treeCache & expandedDirs
        const isUnderAnyRoot = (p: string) =>
          validRootPaths.some((r) => p === r || p.startsWith(`${r}/`));

        setTreeCache((prev) => {
          const next: Record<string, DirectoryEntry[]> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (isUnderAnyRoot(k)) next[k] = v;
          }
          return next;
        });

        const dirsToReload = new Set<string>();
        for (const [dir, isExp] of Object.entries(expandedDirsRef.current)) {
          if (isExp && isUnderAnyRoot(dir)) {
            dirsToReload.add(dir);
          }
        }
        for (const r of allRoots) {
          if (expandedDirsRef.current[r.path] === undefined) {
            dirsToReload.add(r.path);
          }
        }

        setExpandedDirs((prev) => {
          const next: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (isUnderAnyRoot(k)) next[k] = v;
          }
          for (const d of dirsToReload) {
            next[d] = true;
          }
          return next;
        });
        let firstRootEntries: DirectoryEntry[] | null = null;
        if (dirsToReload.size > 0) {
          const reloaded = await Promise.all(
            Array.from(dirsToReload).map(async (d) => [d, await loadDirectory(d)] as const),
          );
          if (allRoots[0]) {
            const match = reloaded.find(([d]) => d === allRoots[0]!.path);
            if (match) firstRootEntries = match[1];
          }
        }

        // If a pending file was waiting for folder authorization, open it automatically now!
        if (pendingEntryRef.current) {
          const pending = pendingEntryRef.current;
          const pendingPath = pending.filePath;
          const pendingParent = pending.parentDir;
          if (isUnderAnyRoot(pendingPath) || (pendingParent && isUnderAnyRoot(pendingParent))) {
            const opened = await openDocument(pendingPath, { entry: true, forceReload: true });
            if (opened) {
              showToast('目录已授权，已自动打开目标文档');
              return;
            }
          }
        }

        if (autoOpenFirst && allRoots[0] && tabsRef.current.length === 0) {
          const firstEntries = firstRootEntries ?? (await loadDirectory(allRoots[0].path));
          const firstMd = firstEntries.find((e) => !e.isDirectory && e.isMarkdown);
          if (firstMd) {
            await openDocument(firstMd.path);
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '读取授权目录失败');
      }
    },
    [loadDirectory, openDocument, showToast],
  );

  // Initial boot: host SDK + user info + URL ?path entry + roots
  useEffect(() => {
    let mounted = true;
    async function boot() {
      void initializeHostEnvironment({
        onThemeChange: (nextPolarity) => {
          if (!mounted) return;
          setThemeId((curr) => {
            const isCurrDark = THEMES.find((t) => t.id === curr)?.dark ?? false;
            if (nextPolarity === 'dark' && !isCurrDark) return 'dark';
            if (nextPolarity === 'light' && isCurrDark) return 'light';
            return curr;
          });
        },
      }).then((host) => {
        if (!mounted) return;
        if (!hasExplicitSavedThemeRef.current) {
          setThemeId(host.theme === 'dark' ? 'dark' : 'light');
        }
      });

      try {
        const me = await api.getMe();
        if (!mounted) return;
        setIsAdmin(me.user.isAdmin);
        setUsername(me.user.username);
        setDevMode(me.devMode);
      } catch {
        // Handled by API responses
      }
      if (!mounted) return;

      const params = new URLSearchParams(window.location.search);
      const entryPath = params.get('path');
      if (entryPath) {
        await refreshRoots(false);
        if (!mounted) return;
        await openDocument(entryPath, { entry: true });
      } else {
        await refreshRoots(true);
      }
    }

    void boot();

    const unlisten = listenForAuthCallbackMessage((result) => {
      if (result.status === 'success') {
        showToast('授权已更新');
        void (async () => {
          await refreshRoots(false);
          const firstPath = result.path?.[0];
          if (result.kind === 'file' && firstPath) {
            await openDocument(firstPath, { entry: true });
          } else if (activePathRef.current) {
            // Re-render active tab images without wiping dirty unsaved edits
            setTabs((prev) =>
              prev.map((t) =>
                t.doc.path === activePathRef.current
                  ? { ...t, reloadRev: t.reloadRev + 1 }
                  : t,
              ),
            );
          }
        })();
      } else if (result.status === 'error') {
        showToast('飞牛授权失败或被拒绝，请重试');
      }
    });

    // Also react if fnOS host updates ?path= on an already-open window (URL change or postMessage)
    let lastHandledQueryPath = new URLSearchParams(window.location.search).get('path');
    const checkExternalEntryPath = () => {
      const nextPath = new URLSearchParams(window.location.search).get('path');
      if (!nextPath) {
        lastHandledQueryPath = null;
        return;
      }
      if (nextPath !== lastHandledQueryPath) {
        lastHandledQueryPath = nextPath;
        void openDocument(nextPath, { entry: true });
      }
    };
    const onHostFileMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      // Ignore our own auth callback message (handled separately with state validation)
      if (typeof data.type === 'string' && data.type.startsWith('marklane-md:')) return;
      const candidate =
        typeof data.path === 'string'
          ? data.path
          : typeof (data.data as Record<string, unknown> | undefined)?.path === 'string'
            ? String((data.data as Record<string, unknown>).path)
            : null;
      if (candidate && /^\/vol[0-9]+\//.test(candidate) && /\.(md|markdown|mdown|mkd|mdx|txt)$/i.test(candidate)) {
        void openDocument(candidate, { entry: true });
      }
    };
    window.addEventListener('popstate', checkExternalEntryPath);
    window.addEventListener('hashchange', checkExternalEntryPath);
    window.addEventListener('focus', checkExternalEntryPath);
    window.addEventListener('message', onHostFileMessage);

    return () => {
      mounted = false;
      unlisten();
      window.removeEventListener('popstate', checkExternalEntryPath);
      window.removeEventListener('hashchange', checkExternalEntryPath);
      window.removeEventListener('focus', checkExternalEntryPath);
      window.removeEventListener('message', onHostFileMessage);
    };
  }, [openDocument, refreshRoots, showToast]);

  // Update host window title & dirty exit prompt
  const anyDirty = useMemo(() => tabs.some((t) => t.dirty), [tabs]);
  useEffect(() => {
    const title = activeTab
      ? `${activeTab.dirty ? '● ' : ''}${activeTab.doc.name} - MarkLane`
      : 'MarkLane - Markdown 编辑器';
    void updateHostWindowTitle(title);
  }, [activeTab?.doc.name, activeTab?.dirty]);

  useEffect(() => {
    void updateHostExitTips(anyDirty);
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (anyDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [anyDirty]);

  const updateActiveContent = useCallback((nextFullMarkdown: string) => {
    const currentPath = activePathRef.current;
    if (!currentPath) return;
    setTabs((prev) =>
      prev.map((tab) =>
        tab.doc.path === currentPath
          ? {
              ...tab,
              content: nextFullMarkdown,
              dirty: isTabDirty(nextFullMarkdown, tab.encoding, tab.lineEnding, tab.doc),
              editRev: (tab.editRev ?? 0) + 1,
              conflictDeferred: false,
            }
          : tab,
      ),
    );
  }, []);

  const saveTab = useCallback(
    async (
      targetPath: string,
      opts?: { forceOverwrite?: boolean; expectedShaOverride?: string; silent?: boolean },
    ) => {
      const tab = tabsRef.current.find((t) => t.doc.path === targetPath);
      if (!tab) return;
      const tabId = tab.id;
      if (!tab.doc.permissions.writable) {
        if (!opts?.silent) showToast('当前文档为只读权限，无法保存');
        return;
      }
      if (tab.doc.hasLossyBytes && !opts?.forceOverwrite) {
        if (opts?.silent) return;
        const confirmed = window.confirm(
          `当前文档按 ${tab.encoding.toUpperCase()} 解码存在无法识别的乱码字符（）。强制保存将覆盖磁盘原字节并可能造成不可逆丢字，建议先在右下角切换编码重新读取。确定仍要保存吗？`,
        );
        if (!confirmed) return;
      }

      const base = tabBaselineRef.current.get(tabId);
      const effectiveSha = opts?.expectedShaOverride ?? base?.sha256 ?? tab.doc.sha256;
      const isActuallyDirty =
        base
          ? tab.content !== base.content ||
            tab.encoding !== base.encoding ||
            tab.lineEnding !== base.lineEnding
          : tab.dirty;

      if (!isActuallyDirty && !opts?.forceOverwrite && !opts?.expectedShaOverride) {
        return;
      }

      if (savingTabIdsRef.current.has(tabId)) {
        // Coalesce overlapping saves by immutable tabId instead of firing stale-SHA PUTs
        queuedSaveTabIdsRef.current.add(tabId);
        return;
      }

      savingTabIdsRef.current.add(tabId);
      const sentContent = tab.content;
      const sentEncoding = tab.encoding;
      const sentLineEnding = tab.lineEnding;
      const origEncoding = tab.doc.encoding;
      const sentHasBom = tab.doc.hasBom;

      setTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, saving: true } : t)),
      );

      let hadConflict = false;
      try {
        const res = await api.saveFile({
          path: tab.doc.path,
          content: sentContent,
          encoding: sentEncoding,
          originalEncoding: origEncoding,
          hasBom: sentHasBom,
          lineEnding: sentLineEnding,
          expectedSha256: effectiveSha,
          forceOverwrite: opts?.forceOverwrite,
        });

        // Synchronously advance mutable SHA baseline BEFORE queued follow-up save can run!
        tabBaselineRef.current.set(tabId, {
          sha256: res.sha256,
          content: sentContent,
          encoding: sentEncoding,
          lineEnding: sentLineEnding,
        });

        setTabs((prev) =>
          prev.map((t) => {
            if (t.id !== tabId) return t;
            const nextDoc: OpenedDocument = {
              ...t.doc,
              content: sentContent,
              sha256: res.sha256,
              byteLength: res.byteLength,
              mtimeMs: res.mtimeMs,
              encoding: sentEncoding,
              lineEnding: sentLineEnding,
              hasLossyBytes: false,
            };
            return {
              ...t,
              saving: false,
              conflictDeferred: false,
              doc: nextDoc,
              dirty: isTabDirty(t.content, t.encoding, t.lineEnding, nextDoc),
            };
          }),
        );
        setConflict((prev) => (prev?.tabId === tabId ? null : prev));
        if (!opts?.silent) {
          showToast(res.atomicWrite === false ? '已安全写回（受限目录模式）' : '已原子保存');
        }
      } catch (err) {
        setTabs((prev) =>
          prev.map((t) => (t.id === tabId ? { ...t, saving: false } : t)),
        );
        if (err instanceof ApiClientError && err.code === 'FILE_CONFLICT') {
          hadConflict = true;
          queuedSaveTabIdsRef.current.delete(tabId);
          const stillOpen = tabsRef.current.find((t) => t.id === tabId);
          if (stillOpen) {
            setConflict({
              tabId,
              path: stillOpen.doc.path,
              payload: err.payload as unknown as ConflictPayload,
            });
          }
          return;
        }
        showToast(err instanceof Error ? err.message : '保存失败');
      } finally {
        savingTabIdsRef.current.delete(tabId);
        if (!hadConflict && queuedSaveTabIdsRef.current.has(tabId)) {
          queuedSaveTabIdsRef.current.delete(tabId);
          const latest = tabsRef.current.find((t) => t.id === tabId);
          const curBase = tabBaselineRef.current.get(tabId);
          const stillNeedsSave =
            latest &&
            curBase &&
            (latest.content !== curBase.content ||
              latest.encoding !== curBase.encoding ||
              latest.lineEnding !== curBase.lineEnding);
          if (latest && stillNeedsSave) {
            void saveTab(latest.doc.path, { silent: true });
          }
        }
      }
    },
    [showToast],
  );

  const saveActiveTab = useCallback(
    async (opts?: { forceOverwrite?: boolean; silent?: boolean }) => {
      const currentPath = activePathRef.current;
      if (!currentPath) return;
      await saveTab(currentPath, opts);
    },
    [saveTab],
  );

  // Per-tab auto-save debounce (keyed by per-tab editRev so editing Tab A never resets Tab B's timer)
  useEffect(() => {
    const timers = autoSaveTimersRef.current;
    if (!autoSave) {
      for (const entry of timers.values()) window.clearTimeout(entry.timer);
      timers.clear();
      return;
    }

    const eligibleIds = new Set<string>();
    for (const tab of tabs) {
      const eligible =
        tab.dirty &&
        !tab.saving &&
        tab.doc.permissions.writable &&
        !tab.doc.hasLossyBytes &&
        !tab.conflictDeferred &&
        conflict?.tabId !== tab.id;
      if (eligible) {
        eligibleIds.add(tab.id);
        const rev = tab.editRev ?? 0;
        const prevTimer = timers.get(tab.id);
        if (prevTimer && prevTimer.rev === rev && prevTimer.delay === prefs.autoSaveDelayMs) {
          continue;
        }
        if (prevTimer) window.clearTimeout(prevTimer.timer);
        const tabId = tab.id;
        const timerId = window.setTimeout(() => {
          timers.delete(tabId);
          const latest = tabsRef.current.find((x) => x.id === tabId);
          if (latest && latest.dirty && !latest.conflictDeferred) {
            void saveTab(latest.doc.path, { silent: true });
          }
        }, prefs.autoSaveDelayMs);
        timers.set(tab.id, { timer: timerId, rev, delay: prefs.autoSaveDelayMs });
      }
    }
    for (const [id, entry] of Array.from(timers.entries())) {
      if (!eligibleIds.has(id)) {
        window.clearTimeout(entry.timer);
        timers.delete(id);
      }
    }
  }, [autoSave, prefs.autoSaveDelayMs, tabs, conflict?.tabId, saveTab]);

  useEffect(() => {
    return () => {
      for (const entry of autoSaveTimersRef.current.values()) window.clearTimeout(entry.timer);
      autoSaveTimersRef.current.clear();
    };
  }, []);

  // Derived Outline & Stats
  const outline = useMemo(
    () => (activeTab && !activeIsPlainText ? extractOutline(activeTab.content) : []),
    [activeTab?.content, activeIsPlainText],
  );
  const stats = useMemo(
    () => (activeTab ? computeDocumentStats(activeTab.content, activeIsPlainText) : null),
    [activeTab?.content, activeIsPlainText],
  );

  const anyModalOpen = exportOpen || historyOpen || paletteOpen || settingsOpen || Boolean(conflict);

  // Sync in-document Find & Replace highlights in WYSIWYG mode
  const runWysiwygSearch = useCallback(
    (next: FindReplaceState, preserveIndex?: number) => {
      if (!next.open || effectiveViewMode === 'source') return;
      const res = wysiwygRef.current?.search(next.query, {
        isCaseSensitive: next.caseSensitive,
        isWholeWord: next.wholeWord,
        isRegexp: next.isRegexp,
        highlightIndex: preserveIndex,
      }) ?? { count: 0, index: -1 };
      setFindMatches(res);
    },
    [effectiveViewMode],
  );

  const handleWysiwygSearchContentChanged = useCallback(() => {
    const cur = findStateRef.current;
    if (!cur.open || !cur.query) return;
    const prevIdx = findMatchesRef.current.index;
    runWysiwygSearch(cur, prevIdx >= 0 ? prevIdx : -1);
  }, [runWysiwygSearch]);

  useEffect(() => {
    if (!effectiveEditable && findState.showReplace) {
      setFindState((prev) => ({ ...prev, showReplace: false }));
    }
  }, [effectiveEditable, findState.showReplace]);

  const openInDocFind = useCallback(
    (showReplace: boolean) => {
      if (!activeTab) return;
      const targetSource =
        effectiveViewMode === 'source' ||
        (effectiveViewMode === 'split' && lastFocusedPaneRef.current === 'source');
      if (targetSource) {
        sourceRef.current?.openSearch();
        return;
      }
      setFindState((prev) => ({
        ...prev,
        open: true,
        showReplace: showReplace ? effectiveEditable : prev.open ? prev.showReplace : false,
      }));
      setFindFocusSeq((n) => n + 1);
    },
    [activeTab, effectiveViewMode, effectiveEditable],
  );

  useEffect(() => {
    if (!findState.open) {
      wysiwygRef.current?.clearSearch();
      setFindMatches({ count: 0, index: -1 });
      return;
    }
    if (effectiveViewMode === 'source') {
      setFindState((prev) => ({ ...prev, open: false }));
      return;
    }
    runWysiwygSearch(findState);
  }, [
    findState.open,
    findState.query,
    findState.caseSensitive,
    findState.wholeWord,
    findState.isRegexp,
    activePath,
    effectiveViewMode,
    runWysiwygSearch,
  ]);

  const openSettings = useCallback((section: SettingsSectionId = 'general') => {
    setSettingsSection(section);
    setSettingsOpen(true);
  }, []);

  // Global keyboard shortcuts (exact modifiers; paused while modals are open)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (anyModalOpen || e.defaultPrevented) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (e.key === 'F11' && !e.altKey && !mod) {
        e.preventDefault();
        setImmersive((v) => !v);
      } else if (mod && !e.altKey && !e.shiftKey && key === 's') {
        e.preventDefault();
        void saveActiveTab();
      } else if (mod && !e.altKey && e.shiftKey && key === 'p') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (mod && !e.altKey && !e.shiftKey && e.key === ',') {
        e.preventDefault();
        openSettings('general');
      } else if (mod && !e.altKey && !e.shiftKey && key === 'f' && activeTab) {
        e.preventDefault();
        openInDocFind(false);
      } else if (mod && !e.altKey && !e.shiftKey && key === 'h' && activeTab) {
        e.preventDefault();
        openInDocFind(true);
      } else if (mod && !e.altKey && !e.shiftKey && e.key === '/' && !activeIsPlainText) {
        e.preventDefault();
        setViewMode((m) => (m === 'source' ? 'wysiwyg' : 'source'));
      } else if (mod && !e.altKey && !e.shiftKey && e.key === '\\' && !activeIsPlainText) {
        e.preventDefault();
        setViewMode((m) => (m === 'split' ? 'wysiwyg' : 'split'));
      } else if (mod && !e.altKey && !e.shiftKey && key === 'j') {
        e.preventDefault();
        setSidebarOpen(true);
        setSidebarTab('outline');
      } else if (mod && !e.altKey && e.shiftKey && key === 'e') {
        e.preventDefault();
        if (activeTab) setExportOpen(true);
      } else if (mod && !e.altKey && e.shiftKey && key === 'f') {
        e.preventDefault();
        setSidebarOpen(true);
        setSidebarTab('search');
      } else if (mod && !e.altKey && e.shiftKey && key === 'l') {
        e.preventDefault();
        toggleReadOnlyMode();
      } else if (e.key === 'Escape' && !themeMenuOpen && immersive) {
        setImmersive(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    saveActiveTab,
    immersive,
    activeTab,
    activeIsPlainText,
    anyModalOpen,
    themeMenuOpen,
    openSettings,
    openInDocFind,
    toggleReadOnlyMode,
  ]);

  // File & folder operations
  const handleToggleDir = async (dirPath: string) => {
    const next = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: next }));
    if (next && !treeCache[dirPath]) {
      await loadDirectory(dirPath);
    }
  };

  const handleAuthorizeUserFolder = async () => {
    try {
      const res = await pickUserFolder();
      if (res.openedExternalAuth) {
        showToast('已在新窗口打开飞牛授权页，完成后将自动刷新');
      } else if (res.paths.length > 0) {
        showToast('目录授权成功');
        await refreshRoots(false);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '目录授权取消');
    }
  };

  const handleAuthorizeSharedFolder = async () => {
    try {
      const res = await pickSharedFolder();
      if (res.openedExternalAuth) {
        showToast('已在新窗口打开共享目录授权页');
      } else if (res.paths.length > 0) {
        showToast('共享目录授权成功');
        await refreshRoots(false);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '共享目录授权取消');
    }
  };

  const handleRemoveRoot = async (root: RootFolderItem) => {
    if (
      !window.confirm(
        `确定取消授权目录「${root.semanticPath}」吗？（不会删除 NAS 上的任何原始文件）`,
      )
    ) {
      return;
    }
    try {
      if (root.scope === 'shared') {
        await api.removeSharedRoot(root.path);
      } else {
        await api.removeUserRoot(root.path);
      }
      showToast('已取消目录授权');
      await refreshRoots(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '取消目录授权失败');
    }
  };

  const handlePickSingleFile = async () => {
    try {
      const res = await pickSingleMarkdownFile();
      if (res.openedExternalAuth) {
        showToast('已在新窗口打开文件选择器');
      } else if (res.paths[0]) {
        await openDocument(res.paths[0], { entry: true });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '打开文件取消');
    }
  };

  const handleAuthorizePendingParentDir = async (
    parentDir: string,
    semantic?: string,
    mode: 'image' | 'entry' = 'image',
  ) => {
    try {
      const res = await authorizeSpecificUserFolder(parentDir);
      if (res.openedExternalAuth) {
        showToast(`请在新窗口确认授权「${semantic || '所在目录'}」，完成后将自动加载`);
      } else if (res.authorized) {
        if (mode === 'entry') {
          showToast('目录已授权，正在自动打开文档…');
          await refreshRoots(false);
        } else {
          showToast('已授权图片所在目录，正在刷新图片');
          await refreshRoots(false);
          // Increment reloadRev in-place so unsaved dirty content is never wiped!
          const currentPath = activePathRef.current;
          if (currentPath) {
            setTabs((prev) =>
              prev.map((t) =>
                t.doc.path === currentPath ? { ...t, reloadRev: t.reloadRev + 1 } : t,
              ),
            );
          }
        }
      } else {
        showToast('未完成目录授权');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '目录授权失败');
    }
  };

  const handleCreateEntry = async (parentDir: string, kind: 'file' | 'directory') => {
    const label = kind === 'file' ? '新建 Markdown / 纯文本文件名' : '新建文件夹名称';
    const defaultFileName = `未命名笔记${prefs.defaultFileExtension}`;
    const name = window.prompt(label, kind === 'file' ? defaultFileName : '新文件夹');
    if (!name || !name.trim()) return;
    try {
      const eol = prefs.defaultLineEnding === 'CRLF' ? '\r\n' : '\n';
      const created = await api.createEntry({
        parentDir,
        name: name.trim(),
        kind,
        content:
          kind === 'file' && !/\.txt$/i.test(name.trim())
            ? `# ${name.trim().replace(/\.[^.]+$/, '')}${eol}${eol}`
            : '',
      });
      await loadDirectory(parentDir);
      setExpandedDirs((prev) => ({ ...prev, [parentDir]: true }));
      if (kind === 'file') {
        await openDocument(created.path);
        if (/\.txt$/i.test(created.name) && prefs.defaultLineEnding === 'CRLF') {
          setTabs((prev) =>
            prev.map((t) => (t.doc.path === created.path ? { ...t, lineEnding: 'CRLF' } : t)),
          );
        }
      }
      showToast(kind === 'file' ? `已创建 ${created.name}` : `已新建文件夹 ${created.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建失败');
    }
  };

  const handleRenameEntry = async (entry: DirectoryEntry) => {
    if (entry.isSymlink) {
      showToast('不支持直接重命名符号链接别名');
      return;
    }
    const oldPrefixCheck = `${entry.path}/`;
    const busyTab = tabsRef.current.find(
      (t) =>
        (t.doc.path === entry.path || (entry.isDirectory && t.doc.path.startsWith(oldPrefixCheck))) &&
        t.saving,
    );
    if (busyTab) {
      showToast('目标文档正在保存，请稍候再重命名');
      return;
    }
    const nextName = window.prompt('输入新名称', entry.name);
    if (!nextName || !nextName.trim() || nextName.trim() === entry.name) return;
    try {
      const renamed = await api.renameEntry(entry.path, nextName.trim());
      const parentDir = entry.path.slice(0, entry.path.lastIndexOf('/'));
      if (parentDir) await loadDirectory(parentDir);

      const oldPrefix = `${entry.path}/`;
      const rewritePrefix = (p: string) =>
        p === entry.path ? renamed.path : p.startsWith(oldPrefix) ? renamed.path + p.slice(entry.path.length) : p;
      const rewriteSemantic = (sem: string) =>
        sem === entry.semanticPath
          ? renamed.semanticPath
          : sem.startsWith(`${entry.semanticPath}/`)
            ? renamed.semanticPath + sem.slice(entry.semanticPath.length)
            : sem;

      setTabs((prev) =>
        prev.map((t) => {
          if (t.doc.path === entry.path) {
            return {
              ...t,
              doc: { ...t.doc, path: renamed.path, name: renamed.name, semanticPath: renamed.semanticPath },
            };
          }
          if (entry.isDirectory && t.doc.path.startsWith(oldPrefix)) {
            return {
              ...t,
              doc: {
                ...t.doc,
                path: rewritePrefix(t.doc.path),
                semanticPath: rewriteSemantic(t.doc.semanticPath),
              },
            };
          }
          return t;
        }),
      );

      if (activePathRef.current) {
        const nextActive = rewritePrefix(activePathRef.current);
        if (nextActive !== activePathRef.current) {
          setActivePath(nextActive);
        }
      }

      if (entry.isDirectory) {
        const dirsToReloadAfterRename: string[] = [];
        setTreeCache((prev) => {
          const next: Record<string, DirectoryEntry[]> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (k !== entry.path && !k.startsWith(oldPrefix)) {
              next[k] = v;
            }
          }
          return next;
        });
        setExpandedDirs((prev) => {
          const next: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(prev)) {
            const mapped = rewritePrefix(k);
            next[mapped] = v;
            if (v && (mapped === renamed.path || mapped.startsWith(`${renamed.path}/`))) {
              dirsToReloadAfterRename.push(mapped);
            }
          }
          return next;
        });
        if (dirsToReloadAfterRename.length > 0) {
          await Promise.all(dirsToReloadAfterRename.map((d) => loadDirectory(d)));
        }
      }

      showToast(`已重命名为 ${renamed.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleDeleteEntry = async (entry: DirectoryEntry) => {
    if (entry.isSymlink) {
      showToast('不支持直接删除符号链接别名');
      return;
    }
    const oldPrefixCheck = `${entry.path}/`;
    const affectedTabs = tabsRef.current.filter(
      (t) => t.doc.path === entry.path || (entry.isDirectory && t.doc.path.startsWith(oldPrefixCheck)),
    );
    if (affectedTabs.some((t) => t.saving)) {
      showToast('目标文档正在保存，请稍候再删除');
      return;
    }
    const dirtyNames = affectedTabs.filter((t) => t.dirty).map((t) => t.doc.name);
    const extraWarn =
      dirtyNames.length > 0 ? `\n注意：以下打开的标签页存在未保存修改将被一并丢弃：${dirtyNames.join('、')}` : '';
    if (!window.confirm(`确定永久删除「${entry.semanticPath}」吗？此操作不可撤销。${extraWarn}`)) return;
    try {
      await api.deleteEntry(entry.path);
      const parentDir = entry.path.slice(0, entry.path.lastIndexOf('/'));
      if (parentDir) await loadDirectory(parentDir);

      const oldPrefix = `${entry.path}/`;
      const matchesDeleted = (p: string) =>
        p === entry.path || (entry.isDirectory && p.startsWith(oldPrefix));

      const remaining = tabsRef.current.filter((t) => !matchesDeleted(t.doc.path));
      for (const removed of tabsRef.current) {
        if (matchesDeleted(removed.doc.path)) {
          tabBaselineRef.current.delete(removed.id);
        }
      }
      setTabs(remaining);
      if (activePathRef.current && matchesDeleted(activePathRef.current)) {
        setActivePath(remaining[remaining.length - 1]?.doc.path ?? null);
      }
      setConflict((prev) => (prev && matchesDeleted(prev.path) ? null : prev));

      if (entry.isDirectory) {
        setTreeCache((prev) => {
          const next: Record<string, DirectoryEntry[]> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (!matchesDeleted(k)) next[k] = v;
          }
          return next;
        });
        setExpandedDirs((prev) => {
          const next: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (!matchesDeleted(k)) next[k] = v;
          }
          return next;
        });
      }

      showToast(`已删除 ${entry.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleSearch = async (q: string, opts: { regex: boolean; caseSensitive: boolean }) => {
    const trimmed = q.trim();
    if (!trimmed) {
      searchSeqRef.current += 1;
      searchAbortRef.current?.abort();
      setSearching(false);
      setSearchHits([]);
      setSearchStats(null);
      return;
    }

    // Deduplicate overlapping roots (e.g. user root & shared root pointing to same or nested folder)
    const rawRoots = [...userRoots, ...sharedRoots].sort((a, b) => a.path.length - b.path.length);
    const allRoots: RootFolderItem[] = [];
    for (const r of rawRoots) {
      if (!allRoots.some((kept) => r.path === kept.path || r.path.startsWith(`${kept.path}/`))) {
        allRoots.push(r);
      }
    }
    if (allRoots.length === 0) {
      showToast('请先授权至少一个目录再进行全文搜索');
      return;
    }

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const mySeq = ++searchSeqRef.current;

    setSearching(true);
    try {
      const results = await Promise.allSettled(
        allRoots.map((r) =>
          api.searchWorkspace({ root: r.path, q: trimmed, ...opts }, controller.signal),
        ),
      );
      if (mySeq !== searchSeqRef.current) return;

      const mergedHits: SearchHit[] = [];
      const seenHitKeys = new Set<string>();
      let scannedFiles = 0;
      let skippedFiles = 0;
      let truncated = false;
      let partialFailure = false;
      let firstError: string | null = null;

      for (const r of results) {
        if (r.status === 'fulfilled') {
          for (const h of r.value.hits) {
            const key = `${h.path}:${h.line}:${h.column}`;
            if (!seenHitKeys.has(key)) {
              seenHitKeys.add(key);
              mergedHits.push(h);
            }
          }
          scannedFiles += r.value.scannedFiles;
          skippedFiles += r.value.skippedFiles;
          if (r.value.truncated) truncated = true;
          if (r.value.partial) partialFailure = true;
        } else {
          partialFailure = true;
          if (!firstError) {
            firstError = r.reason instanceof Error ? r.reason.message : '部分目录搜索失败';
          }
        }
      }

      if (mergedHits.length === 0 && scannedFiles === 0 && firstError) {
        showToast(firstError);
      } else if (partialFailure) {
        showToast(firstError || '部分目录或文件权限检查失败，结果可能不完整');
      }

      setSearchHits(mergedHits);
      setSearchStats({ scannedFiles, skippedFiles, truncated });
    } catch (err) {
      if (mySeq !== searchSeqRef.current) return;
      showToast(err instanceof Error ? err.message : '搜索失败');
    } finally {
      if (mySeq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  };

  const handleUploadImage = async (file: File): Promise<string | null> => {
    const currentTab = tabsRef.current.find((t) => t.doc.path === activePathRef.current);
    if (!currentTab) return null;
    if (!currentTab.doc.permissions.writable) {
      showToast('只读文档不支持粘贴图片');
      return null;
    }
    if (readOnlyMode) {
      showToast('当前处于只读模式，请先切换为编辑模式后再插入图片');
      return null;
    }
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('读取剪贴板图片失败'));
        reader.readAsDataURL(file);
      });
      const res = await api.uploadImage({
        docPath: currentTab.doc.path,
        mimeType: file.type,
        base64Data,
        originalName: file.name,
        mode: prefs.imageInsertMode,
        customFolder: prefs.imageCustomFolder,
        preferRelativePath: prefs.imagePreferRelativePath,
        useDotSlashPrefix: prefs.imageUseDotSlashPrefix,
        escapeUrl: prefs.imageEscapeUrl,
      });
      showToast(`已保存图片至 ${res.relativeMarkdownPath}`);
      return res.relativeMarkdownPath;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '上传图片失败');
      return null;
    }
  };

  const handleCloseTab = (targetPath: string) => {
    const tab = tabsRef.current.find((t) => t.doc.path === targetPath);
    if (tab?.saving) {
      showToast('文档正在保存中，请稍候再关闭');
      return;
    }
    if (tab?.dirty && !window.confirm(`「${tab.doc.name}」有未保存修改，确认关闭？`)) {
      return;
    }
    if (tab) {
      tabBaselineRef.current.delete(tab.id);
      const timer = autoSaveTimersRef.current.get(tab.id);
      if (timer) {
        window.clearTimeout(timer.timer);
        autoSaveTimersRef.current.delete(tab.id);
      }
    }
    const nextTabs = tabsRef.current.filter((t) => t.doc.path !== targetPath);
    setTabs(nextTabs);
    if (activePathRef.current === targetPath) {
      setActivePath(nextTabs[nextTabs.length - 1]?.doc.path ?? null);
    }
    setConflict((prev) => (prev?.path === targetPath ? null : prev));
  };

  const handleChangeEncoding = (nextEnc: SupportedEncoding) => {
    if (!activeTab) return;
    // When hasLossyBytes is true, user is trying to re-read garbled bytes in the right encoding
    if (activeTab.doc.hasLossyBytes || !activeTab.dirty) {
      if (activeTab.dirty && !window.confirm(`切换编码以 ${nextEnc.toUpperCase()} 重新读取将放弃当前未保存修改，继续？`)) {
        return;
      }
      void openDocument(activeTab.doc.path, { encoding: nextEnc, forceReload: true });
      return;
    }
    if (!effectiveEditable) {
      showToast('当前处于只读模式，无法转换保存编码');
      return;
    }
    // Cleanly dirty non-lossy document: convert encoding on next save
    setTabs((prev) =>
      prev.map((t) =>
        t.doc.path === activeTab.doc.path
          ? {
              ...t,
              encoding: nextEnc,
              dirty: isTabDirty(t.content, nextEnc, t.lineEnding, t.doc),
            }
          : t,
      ),
    );
    showToast(`保存时将转换为 ${nextEnc.toUpperCase()}`);
  };

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const cmds: PaletteCommand[] = [];
    if (activeTab && activeTab.doc.permissions.writable) {
      cmds.push({
        id: 'save',
        category: '文档',
        label: '立即保存文档',
        shortcut: 'Ctrl+S',
        run: () => void saveActiveTab(),
      });
    }
    if (activeTab && !activeIsPlainText && !activeTab.doc.largeFileMode) {
      cmds.push(
        {
          id: 'wysiwyg',
          category: '视图',
          label: '切换到所见即所得模式',
          run: () => setViewMode('wysiwyg'),
        },
        {
          id: 'split',
          category: '视图',
          label: '切换左右分屏对照（同步滚动）',
          shortcut: 'Ctrl+\\',
          run: () => setViewMode((m) => (m === 'split' ? 'wysiwyg' : 'split')),
        },
        {
          id: 'source',
          category: '视图',
          label: '切换源码模式',
          shortcut: 'Ctrl+/',
          run: () => setViewMode((m) => (m === 'source' ? 'wysiwyg' : 'source')),
        },
        {
          id: 'focus',
          category: '写作',
          label: `${focusMode ? '关闭' : '开启'}专注模式（淡化非当前段）`,
          run: () => setFocusMode((v) => !v),
        },
        {
          id: 'typewriter',
          category: '写作',
          label: `${typewriterMode ? '关闭' : '开启'}打字机模式（光标居中）`,
          run: () => setTypewriterMode((v) => !v),
        },
      );
    }
    if (activeTab && activeIsNonMd && !activeTab.doc.largeFileMode) {
      cmds.push({
        id: 'toggle-nonmd-markdown',
        category: '视图',
        label: activeMarkdownRenderEnabled
          ? '关闭此文件的 Markdown 渲染（切换纯文本纸张展示）'
          : '为此非 .md 文件启用 Markdown 渲染',
        run: () => toggleActiveNonMdMarkdown(),
      });
    }
    cmds.push({
      id: 'toggle-readonly',
      category: '保护',
      label: `${readOnlyMode ? '退出' : '开启'}只读模式（仅看效果，防误触修改）`,
      shortcut: 'Ctrl+Shift+L',
      run: () => toggleReadOnlyMode(),
    });
    cmds.push({
      id: 'immersive',
      category: '视图',
      label: '切换沉浸写作模式',
      shortcut: 'F11',
      run: () => setImmersive((v) => !v),
    });
    if (activeTab) {
      cmds.push(
        {
          id: 'export',
          category: '导出',
          label: '导出文档（PDF / HTML / Word / 副本）',
          shortcut: 'Ctrl+Shift+E',
          run: () => setExportOpen(true),
        },
        {
          id: 'history',
          category: '保护',
          label: '打开本地时光机（历史快照与 Diff）',
          run: () => setHistoryOpen(true),
        },
      );
      cmds.push(
        {
          id: 'find-in-doc',
          category: '编辑',
          label: '在当前文档中查找',
          shortcut: 'Ctrl+F',
          run: () => openInDocFind(false),
        },
        {
          id: 'replace-in-doc',
          category: '编辑',
          label: '在当前文档中查找并替换',
          shortcut: 'Ctrl+H',
          run: () => openInDocFind(true),
        },
      );
      if (!activeIsPlainText && !activeTab.doc.largeFileMode && effectiveViewMode !== 'source') {
        cmds.push(
          {
            id: 'copy-as-markdown',
            category: '编辑',
            label: '复制选区为 Markdown',
            run: () => {
              wysiwygRef.current?.copyAsMarkdown();
              showToast('已复制为 Markdown');
            },
          },
          {
            id: 'copy-as-html',
            category: '编辑',
            label: '复制选区为 HTML',
            run: () => {
              wysiwygRef.current?.copyAsHtml();
              showToast('已复制为 HTML');
            },
          },
        );
      }
    }
    cmds.push(
      {
        id: 'open-settings',
        category: '设置',
        label: '打开偏好设置（缩进 / Markdown / 图像 / 编辑器）',
        shortcut: 'Ctrl+,',
        run: () => openSettings('general'),
      },
      {
        id: 'open-settings-markdown',
        category: '设置',
        label: '配置 Markdown 缩进与列表符号',
        run: () => openSettings('markdown'),
      },
      {
        id: 'open-settings-image',
        category: '设置',
        label: '配置粘贴图片保存目录与路径规则',
        run: () => openSettings('image'),
      },
    );
    cmds.push({
      id: 'auth-dir',
      category: '飞牛',
      label: '授权新的 NAS 笔记目录',
      run: () => void handleAuthorizeUserFolder(),
    });
    for (const t of THEMES) {
      cmds.push({
        id: `theme-${t.id}`,
        category: '皮肤',
        label: `切换皮肤：${t.label} (${t.dark ? '暗色' : '浅色'})`,
        run: () => selectTheme(t.id),
      });
    }
    return cmds;
  }, [
    saveActiveTab,
    focusMode,
    typewriterMode,
    readOnlyMode,
    toggleReadOnlyMode,
    activeTab,
    activeIsNonMd,
    activeMarkdownRenderEnabled,
    toggleActiveNonMdMarkdown,
    activeIsPlainText,
    effectiveViewMode,
    selectTheme,
    openSettings,
    openInDocFind,
    showToast,
  ]);

  // Split drag handler using Pointer Events + real container width
  const startSplitResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startRatio = splitRatio;
    const containerWidth = Math.max(
      360,
      panesRef.current?.clientWidth ?? window.innerWidth - (sidebarOpen && !immersive ? 270 : 0),
    );
    const onMove = (ev: PointerEvent) => {
      const deltaPct = ((ev.clientX - startX) / containerWidth) * 100;
      setSplitRatio(Math.min(72, Math.max(28, startRatio + deltaPct)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div className={`fnos-app ${immersive ? 'immersive' : ''} width-${paperWidth}`}>
      {/* Top Bar */}
      <header className="fnos-topbar">
        <div className="fnos-topbar-left">
          <button
            type="button"
            className="fnos-icon-btn"
            onClick={() => setSidebarOpen((v) => !v)}
            title="切换侧边栏"
          >
            <PanelLeft size={16} />
          </button>
          <div className="fnos-brand">
            <BookOpen size={16} />
            <span className="fnos-brand-name">MarkLane</span>
            {devMode && <span className="fnos-badge dev">开发沙箱</span>}
          </div>
          {activeTab && (
            <button
              type="button"
              className="fnos-breadcrumb"
              onClick={() => {
                void openHostFileManager(activeTab.doc.path).then((ok) => {
                  if (!ok) showToast('独立浏览器窗口无法调用飞牛文件管理器，请在飞牛桌面端打开');
                });
              }}
              title="在飞牛文件管理器中定位"
            >
              {activeTab.doc.semanticPath}
            </button>
          )}
        </div>

        <div className="fnos-topbar-right">
          {activeTab && !activeTab.doc.permissions.writable && (
            <span className="fnos-badge readonly" title="当前用户仅具有只读 ACL 权限">
              <Lock size={12} /> 系统只读
            </span>
          )}

          {activeTab && activeTab.doc.permissions.writable && (
            <button
              type="button"
              className={`fnos-icon-text-btn ${readOnlyMode ? 'readonly-active' : ''}`}
              onClick={toggleReadOnlyMode}
              title={
                readOnlyMode
                  ? '当前为只读模式（仅看效果，防误触修改），点击切回编辑模式 (Ctrl+Shift+L)'
                  : '开启只读模式（仅看效果，防误触修改 · Ctrl+Shift+L）'
              }
            >
              {readOnlyMode ? <Lock size={14} /> : <LockOpen size={14} />}
              <span className="hide-mobile">
                {readOnlyMode ? '只读模式' : '只读'}
              </span>
            </button>
          )}

          {activeTab && activeTab.doc.permissions.writable && (!readOnlyMode || activeTab.dirty) && (
            <button
              type="button"
              className={`fnos-icon-text-btn ${activeTab.dirty ? 'accent' : ''}`}
              onClick={() => void saveActiveTab()}
              disabled={activeTab.saving}
              title="保存 (Ctrl+S)"
            >
              <Save size={14} />
              <span className="hide-mobile">
                {activeTab.saving ? '保存中' : activeTab.dirty ? '保存' : '已保存'}
              </span>
            </button>
          )}

          {activeTab && activeIsNonMd && !activeTab.doc.largeFileMode && (
            <button
              type="button"
              className={`fnos-icon-text-btn ${activeMarkdownRenderEnabled ? 'md-render-active' : ''}`}
              onClick={toggleActiveNonMdMarkdown}
              title={
                activeMarkdownRenderEnabled
                  ? '已对此非 .md 文件启用 Markdown 渲染，点击切回纯文本纸张展示'
                  : '当前以纯文本纸张展示（不解析 Markdown），点击启用 Markdown 渲染'
              }
            >
              <FileText size={14} />
              <span className="hide-mobile">{activeMarkdownRenderEnabled ? 'MD 渲染' : '纯文本'}</span>
            </button>
          )}

          {(!activeIsPlainText || !activeIsNonMd) && (
            <div className="fnos-mode-group">
              <button
                type="button"
                className={effectiveViewMode === 'wysiwyg' ? 'active' : ''}
                onClick={() => setViewMode('wysiwyg')}
                disabled={activeIsPlainText || Boolean(activeTab?.doc.largeFileMode)}
                title={activeIsPlainText ? '纯文本模式不使用 Markdown 渲染' : '所见即所得'}
              >
                <Eye size={14} />
              </button>
              <button
                type="button"
                className={`hide-mobile ${effectiveViewMode === 'split' ? 'active' : ''}`}
                onClick={() => setViewMode('split')}
                disabled={activeIsPlainText || Boolean(activeTab?.doc.largeFileMode)}
                title={activeIsPlainText ? '纯文本模式不支持分屏渲染' : '左右分屏对照 (Ctrl+\\)'}
              >
                <Columns2 size={14} />
              </button>
              <button
                type="button"
                className={effectiveViewMode === 'source' ? 'active' : ''}
                onClick={() => setViewMode('source')}
                title={activeIsPlainText ? '纯文本模式' : '源码模式 (Ctrl+/)'}
              >
                <Code2 size={14} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="fnos-icon-btn"
            onClick={() => {
              if (!activeTab) return;
              if (findState.open && effectiveViewMode !== 'source' && lastFocusedPaneRef.current !== 'source') {
                setFindState((prev) => ({ ...prev, open: false }));
                return;
              }
              openInDocFind(false);
            }}
            disabled={!activeTab}
            title="文档内查找与替换 (Ctrl+F / Ctrl+H)"
          >
            <Search size={15} />
          </button>

          <button
            type="button"
            className="fnos-icon-btn"
            onClick={() => setHistoryOpen(true)}
            disabled={!activeTab}
            title="本地时光机"
          >
            <History size={15} />
          </button>

          <button
            type="button"
            className="fnos-icon-text-btn"
            onClick={() => setExportOpen(true)}
            disabled={!activeTab}
            title="导出文档 (Ctrl+Shift+E)"
          >
            <Download size={14} />
            <span className="hide-mobile">导出</span>
          </button>

          <div className="fnos-theme-picker-wrap" ref={themeMenuRef}>
            <button
              type="button"
              className="fnos-icon-btn"
              onClick={() => setThemeMenuOpen((v) => !v)}
              title="外观主题与版心宽度"
            >
              <Palette size={15} />
            </button>
            {themeMenuOpen && (
              <div className="fnos-theme-popover">
                <div className="fnos-theme-grid">
                  {THEMES.map((t) => (
                    <button
                      type="button"
                      key={t.id}
                      className={`fnos-theme-swatch ${t.id === themeId ? 'active' : ''}`}
                      onClick={() => {
                        selectTheme(t.id);
                        setThemeMenuOpen(false);
                      }}
                    >
                      <span className="dot" style={{ background: t.swatch }} />
                      <span>{t.label}</span>
                    </button>
                  ))}
                </div>
                <div className="fnos-width-row">
                  <span>版心</span>
                  {(['compact', 'normal', 'wide'] as PaperWidth[]).map((w) => (
                    <button
                      type="button"
                      key={w}
                      className={paperWidth === w ? 'active' : ''}
                      onClick={() => setPaperWidth(w)}
                    >
                      {w === 'compact' ? '紧凑' : w === 'normal' ? '适中' : '宽敞'}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="fnos-icon-btn"
            onClick={() => openSettings('general')}
            title="偏好设置 (Ctrl+,)"
          >
            <Settings size={15} />
          </button>

          <button
            type="button"
            className="fnos-icon-btn hide-mobile"
            onClick={() => setPaletteOpen(true)}
            title="命令面板 (Ctrl+Shift+P)"
          >
            <Command size={15} />
          </button>

          <button
            type="button"
            className="fnos-icon-btn hide-mobile"
            onClick={() => setImmersive((v) => !v)}
            title={immersive ? '退出沉浸模式 (Esc / F11)' : '沉浸模式 (F11)'}
          >
            {immersive ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </header>

      {/* Main Body */}
      <div className="fnos-workspace">
        {!immersive && sidebarOpen && (
          <div
            className="fnos-sidebar-backdrop"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}
        {!immersive && (
          <Sidebar
            open={sidebarOpen}
            activeTab={sidebarTab}
            onChangeTab={setSidebarTab}
            userRoots={userRoots}
            sharedRoots={sharedRoots}
            isAdmin={isAdmin}
            activeFilePath={activePath}
            treeCache={treeCache}
            expandedDirs={expandedDirs}
            outline={outline}
            searchHits={searchHits}
            searchStats={searchStats}
            searching={searching}
            onToggleDir={(d) => void handleToggleDir(d)}
            onSelectFile={(p) => void openDocument(p)}
            onAuthorizeUserFolder={() => void handleAuthorizeUserFolder()}
            onAuthorizeSharedFolder={() => void handleAuthorizeSharedFolder()}
            onPickSingleFile={() => void handlePickSingleFile()}
            onRefreshRoots={() => void refreshRoots(false)}
            onRemoveRoot={(r) => void handleRemoveRoot(r)}
            onCreateFile={(dir) => void handleCreateEntry(dir, 'file')}
            onCreateFolder={(dir) => void handleCreateEntry(dir, 'directory')}
            onRenameEntry={(entry) => void handleRenameEntry(entry)}
            onDeleteEntry={(entry) => void handleDeleteEntry(entry)}
            onJumpOutline={(item: OutlineItem) => {
              jumpSeqRef.current += 1;
              const seq = jumpSeqRef.current;
              setHeadingJump({ index: item.index, seq });
              if (activePathRef.current) {
                setSourceJump({ path: activePathRef.current, line: item.line, seq });
              }
              if (window.innerWidth <= 768) {
                setSidebarOpen(false);
              }
            }}
            onSearch={(q, opts) => void handleSearch(q, opts)}
            onSelectSearchHit={(hit) => void openDocument(hit.path, { jumpLine: hit.line })}
          />
        )}

        <main className="fnos-main">
          {/* Document Tabs */}
          {!immersive && tabs.length > 0 && (
            <div className="fnos-tabs-bar">
              {tabs.map((tab) => (
                <div
                  key={tab.doc.path}
                  className={`fnos-tab ${tab.doc.path === activePath ? 'active' : ''}`}
                  onClick={() => setActivePath(tab.doc.path)}
                  title={tab.doc.semanticPath}
                >
                  <span className="fnos-tab-name">
                    {tab.dirty && <span className="fnos-dirty-dot" />}
                    {tab.doc.name}
                  </span>
                  <button
                    type="button"
                    className="fnos-tab-close"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCloseTab(tab.doc.path);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Pending Unauthorized Entry Banner: visible even when another tab is already open */}
          {pendingEntry && activeTab && (
            <div className="fnos-warning-banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span>
                {pendingEntry.reason === 'ACL_DENIED'
                  ? `无权访问「${pendingEntry.filePath.split('/').pop() || pendingEntry.filePath}」（系统 ACL 拒绝）`
                  : `文件「${pendingEntry.filePath.split('/').pop() || pendingEntry.filePath}」所在目录尚未授权`}
              </span>
              <span style={{ display: 'inline-flex', gap: 6 }}>
                {pendingEntry.parentDir && (
                  <button
                    type="button"
                    className="fnos-mini-btn primary"
                    onClick={() =>
                      void handleAuthorizePendingParentDir(
                        pendingEntry.parentDir!,
                        pendingEntry.semanticParentDir,
                        'entry',
                      )
                    }
                  >
                    {pendingEntry.reason === 'ACL_DENIED' ? '尝试重新授权目录' : '一键授权所在目录并打开'}
                  </button>
                )}
                <button type="button" className="fnos-mini-btn" onClick={() => setPendingEntry(null)}>
                  忽略
                </button>
              </span>
            </div>
          )}
          {pendingEntry && !activeTab && (
            <div className="fnos-welcome">
              <div className="fnos-welcome-card">
                <ShieldAlert size={36} />
                <h2>{pendingEntry.reason === 'ACL_DENIED' ? '当前账号无权访问该文件' : '文件所在目录尚未授权'}</h2>
                <p>
                  文档 <code>{pendingEntry.filePath.split('/').pop() || pendingEntry.filePath}</code>{' '}
                  {pendingEntry.reason === 'ACL_DENIED'
                    ? '在飞牛系统文件权限（ACL）中拒绝当前账号读取，请在飞牛文件管理器中检查该文件权限。'
                    : `所在的目录「${pendingEntry.semanticParentDir || pendingEntry.parentDir || '目标目录'}」尚未授权给应用。授权完成后将自动打开此文件。`}
                </p>
                <div className="fnos-welcome-actions">
                  {pendingEntry.parentDir && (
                    <button
                      type="button"
                      className={`fnos-btn ${pendingEntry.reason === 'ACL_DENIED' ? '' : 'primary'}`}
                      onClick={() =>
                        void handleAuthorizePendingParentDir(
                          pendingEntry.parentDir!,
                          pendingEntry.semanticParentDir,
                          'entry',
                        )
                      }
                    >
                      <FolderOpen size={15} />{' '}
                      {pendingEntry.reason === 'ACL_DENIED' ? '尝试授权所在目录并打开' : '一键授权所在目录并打开'}
                    </button>
                  )}
                  <button type="button" className="fnos-btn" onClick={handleAuthorizeUserFolder}>
                    手动选择目录授权
                  </button>
                  <button type="button" className="fnos-btn" onClick={() => setPendingEntry(null)}>
                    关闭提示
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Editor Surface */}
          {activeTab ? (
            <div className="fnos-editor-stage">
              {activeTab.doc.hasLossyBytes && (
                <div className="fnos-warning-banner">
                  检测到该文件按当前编码 ({activeTab.encoding.toUpperCase()}) 解码存在无法识别字符，已暂停自动保存以防乱码覆盖，请在右下角切换编码重新读取。
                </div>
              )}

              <div ref={panesRef} className={`fnos-panes mode-${effectiveViewMode}`}>
                {effectiveViewMode !== 'source' && (
                  <FindReplaceBar
                    state={findState}
                    focusSeq={findFocusSeq}
                    matchCount={findMatches.count}
                    activeIndex={findMatches.index}
                    editable={effectiveEditable}
                    onChange={(patch) => setFindState((prev) => ({ ...prev, ...patch }))}
                    onFindNext={() => {
                      const res = wysiwygRef.current?.find('next');
                      if (res) setFindMatches(res);
                    }}
                    onFindPrev={() => {
                      const res = wysiwygRef.current?.find('prev');
                      if (res) setFindMatches(res);
                    }}
                    onReplaceOne={() => {
                      const res = wysiwygRef.current?.replace(findState.replacement, {
                        isSingle: true,
                        isCaseSensitive: findState.caseSensitive,
                        isWholeWord: findState.wholeWord,
                        isRegexp: findState.isRegexp,
                      });
                      if (res) setFindMatches(res);
                    }}
                    onReplaceAll={() => {
                      const res = wysiwygRef.current?.replace(findState.replacement, {
                        isSingle: false,
                        isCaseSensitive: findState.caseSensitive,
                        isWholeWord: findState.wholeWord,
                        isRegexp: findState.isRegexp,
                      });
                      if (res) setFindMatches(res);
                    }}
                    onClose={() => setFindState((prev) => ({ ...prev, open: false }))}
                  />
                )}

                {(effectiveViewMode === 'wysiwyg' || effectiveViewMode === 'split') && (
                  <div
                    className="fnos-pane wysiwyg-pane"
                    style={effectiveViewMode === 'split' ? { width: `${splitRatio}%` } : undefined}
                  >
                    <WysiwygEditor
                      ref={wysiwygRef}
                      markdown={activeTab.content}
                      docKey={`${activeTab.doc.path}:${activeTab.reloadRev}`}
                      docPath={activeTab.doc.path}
                      editable={effectiveEditable}
                      isDark={activeTheme.dark}
                      focusMode={focusMode}
                      typewriterMode={typewriterMode}
                      preferences={prefs}
                      onChangeMarkdown={updateActiveContent}
                      onSearchContentChanged={handleWysiwygSearchContentChanged}
                      onFocusPane={() => {
                        lastFocusedPaneRef.current = 'wysiwyg';
                      }}
                      onScrollRatio={(ratio) => {
                        if (syncScroll && effectiveViewMode === 'split') setSourceScrollRatio(ratio);
                      }}
                      externalScrollRatio={syncScroll ? wysiwygScrollRatio : null}
                      headingJump={headingJump}
                      onUploadImage={handleUploadImage}
                      onRequestAuthorizeParentDir={(p, s) =>
                        void handleAuthorizePendingParentDir(p, s, 'image')
                      }
                    />
                  </div>
                )}

                {effectiveViewMode === 'split' && (
                  <div
                    className="fnos-split-divider"
                    onPointerDown={startSplitResize}
                    onDoubleClick={() => setSplitRatio(50)}
                    title="拖动调整分屏比例，双击恢复等宽"
                  />
                )}

                {(effectiveViewMode === 'source' || effectiveViewMode === 'split') && (
                  <div
                    className="fnos-pane source-pane"
                    style={effectiveViewMode === 'split' ? { width: `${100 - splitRatio}%` } : undefined}
                  >
                    <SourceEditor
                      ref={sourceRef}
                      docKey={`${activeTab.doc.path}:${activeTab.reloadRev}`}
                      value={activeTab.content}
                      editable={effectiveEditable}
                      isDark={activeTheme.dark}
                      largeFileMode={activeTab.doc.largeFileMode}
                      plainTextMode={activeIsPlainText}
                      tabSize={prefs.tabSize}
                      fontSize={prefs.fontSize}
                      lineHeight={prefs.lineHeight}
                      onChange={updateActiveContent}
                      onUploadImage={handleUploadImage}
                      imageApplyToPasted={prefs.imageApplyToPasted}
                      imageApplyToDropped={prefs.imageApplyToDropped}
                      onFocusPane={() => {
                        lastFocusedPaneRef.current = 'source';
                      }}
                      onScrollRatio={(ratio) => {
                        if (syncScroll && effectiveViewMode === 'split') setWysiwygScrollRatio(ratio);
                      }}
                      externalScrollRatio={syncScroll ? sourceScrollRatio : null}
                      jumpToLine={sourceJump && sourceJump.path === activeTab.doc.path ? sourceJump : null}
                    />
                  </div>
                )}
              </div>

              {/* Printable full-text mirror used exclusively by @media print in source / .txt mode */}
              {effectiveViewMode === 'source' && (
                <pre className="fnos-print-source-only">{activeTab.content}</pre>
              )}
            </div>
          ) : (
            !pendingEntry && (
              <div className="fnos-welcome">
                <div className="fnos-welcome-card">
                  <BookOpen size={36} />
                  <h2>MarkLane - Markdown 编辑器</h2>
                  <p>
                    所见即所得实时排版 · 只读预览防误触 · 历史版本快照与多格式导出 · 适配桌面与飞牛手机 App
                  </p>
                  <div className="fnos-welcome-actions">
                    <button type="button" className="fnos-btn primary" onClick={handleAuthorizeUserFolder}>
                      <FolderOpen size={15} /> 授权并打开笔记目录
                    </button>
                    <button type="button" className="fnos-btn" onClick={handlePickSingleFile}>
                      直接打开单个 .md 文档
                    </button>
                  </div>
                </div>
              </div>
            )
          )}

          {/* Status Bar */}
          {!immersive && (
            <footer className="fnos-statusbar">
              <div className="fnos-status-left">
                {stats && (
                  <>
                    <span>{stats.words} 字</span>
                    <span className="hide-mobile">{stats.characters} 字符</span>
                    {stats.readingMinutes > 0 && (
                      <span className="hide-mobile">约 {stats.readingMinutes} 分钟阅读</span>
                    )}
                    <span className="hide-mobile">{stats.lines} 行</span>
                  </>
                )}
                {username && <span className="hide-mobile">用户: {username}</span>}
              </div>

              <div className="fnos-status-right">
                {activeTab && activeIsNonMd && !activeTab.doc.largeFileMode && (
                  <button
                    type="button"
                    className={`fnos-status-toggle ${activeMarkdownRenderEnabled ? 'active' : ''}`}
                    onClick={toggleActiveNonMdMarkdown}
                    title="切换此非 .md 文件是否启用 Markdown 渲染"
                  >
                    {activeMarkdownRenderEnabled ? 'MD 渲染' : '纯文本'}
                  </button>
                )}
                {activeTab && activeIsNonMd && activeTab.doc.largeFileMode && (
                  <span className="fnos-status-badge">纯文本</span>
                )}
                {effectiveViewMode === 'split' && (
                  <button
                    type="button"
                    className={`fnos-status-toggle ${syncScroll ? 'active' : ''}`}
                    onClick={() => setSyncScroll((v) => !v)}
                  >
                    同步滚动
                  </button>
                )}
                {!activeIsPlainText && (
                  <>
                    <button
                      type="button"
                      className={`fnos-status-toggle hide-mobile ${focusMode ? 'active' : ''}`}
                      onClick={() => setFocusMode((v) => !v)}
                    >
                      专注
                    </button>
                    <button
                      type="button"
                      className={`fnos-status-toggle hide-mobile ${typewriterMode ? 'active' : ''}`}
                      onClick={() => setTypewriterMode((v) => !v)}
                    >
                      打字机
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className={`fnos-status-toggle ${readOnlyMode ? 'active' : ''}`}
                  onClick={toggleReadOnlyMode}
                  title="只读模式（仅看效果，防误触修改 · Ctrl+Shift+L）"
                >
                  只读
                </button>
                <button
                  type="button"
                  className={`fnos-status-toggle ${autoSave ? 'active' : ''}`}
                  onClick={toggleAutoSave}
                >
                  自动保存
                </button>

                {activeTab && (
                  <>
                    <select
                      className="fnos-status-select"
                      value={activeTab.encoding}
                      onChange={(e) => handleChangeEncoding(e.target.value as SupportedEncoding)}
                      title={
                        activeTab.dirty && !activeTab.doc.hasLossyBytes
                          ? '切换保存编码（保存时转换）'
                          : '切换编码重新读取'
                      }
                    >
                      {ENCODINGS.map((enc) => (
                        <option key={enc} value={enc}>
                          {enc.toUpperCase()}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="fnos-status-toggle"
                      disabled={!effectiveEditable}
                      onClick={() => {
                        if (!effectiveEditable) return;
                        const nextLe: LineEnding = activeTab.lineEnding === 'LF' ? 'CRLF' : 'LF';
                        setTabs((prev) =>
                          prev.map((t) =>
                            t.doc.path === activeTab.doc.path
                              ? {
                                  ...t,
                                  lineEnding: nextLe,
                                  dirty: isTabDirty(t.content, t.encoding, nextLe, t.doc),
                                }
                              : t,
                          ),
                        );
                      }}
                      title="切换换行符"
                    >
                      {activeTab.lineEnding}
                    </button>
                  </>
                )}
              </div>
            </footer>
          )}
        </main>
      </div>

      {/* Modals */}
      <ExportModal
        open={exportOpen}
        markdown={activeTab?.content ?? ''}
        docTitle={activeTab?.doc.name ?? '未命名'}
        docPath={activeTab?.doc.path ?? null}
        currentTheme={themeId}
        isPlainText={activeIsPlainText}
        syntaxOpts={{
          math: prefs.math,
          footnote: prefs.footnote,
          superSubScript: prefs.superSubScript,
        }}
        onClose={() => setExportOpen(false)}
        onToast={showToast}
      />

      <HistoryModal
        open={historyOpen}
        tabId={activeTab?.id ?? null}
        filePath={activeTab?.doc.path ?? null}
        currentContent={activeTab?.content ?? ''}
        writable={effectiveEditable}
        onRestore={async ({ tabId: targetTabId, path: targetPath, content: restoredText }) => {
          const matched = tabsRef.current.find((t) => t.id === targetTabId && t.doc.path === targetPath);
          if (!matched) {
            showToast('目标标签页已关闭或变更，已取消历史恢复');
            return;
          }
          setTabs((prev) =>
            prev.map((tab) =>
              tab.id === targetTabId && tab.doc.path === targetPath
                ? {
                    ...tab,
                    content: restoredText,
                    dirty: isTabDirty(restoredText, tab.encoding, tab.lineEnding, tab.doc),
                    reloadRev: tab.reloadRev + 1,
                    conflictDeferred: false,
                  }
                : tab,
            ),
          );
          showToast('已恢复历史快照内容（按 Ctrl+S 保存落盘）');
        }}
        onClose={() => setHistoryOpen(false)}
        onToast={showToast}
      />

      <ConflictModal
        conflict={conflict?.payload ?? null}
        docName={conflictTab?.doc.name}
        localContent={conflictTab?.content ?? ''}
        busy={Boolean(conflictTab?.saving)}
        onReloadDisk={() => {
          if (!conflict) return;
          const targetPath = conflict.path;
          setConflict(null);
          void openDocument(targetPath, { forceReload: true }).then((ok) => {
            if (ok) showToast('已从磁盘重新加载最新版本');
          });
        }}
        onForceOverwrite={() => {
          if (conflict) {
            // Use displayed diskSha256 as conditional guard so a 3rd concurrent edit triggers a fresh compare
            void saveTab(conflict.path, { expectedShaOverride: conflict.payload.diskSha256 });
          }
        }}
        onClose={() => {
          if (conflict) {
            const cid = conflict.tabId;
            setTabs((prev) =>
              prev.map((t) => (t.id === cid ? { ...t, conflictDeferred: true } : t)),
            );
          }
          setConflict(null);
        }}
      />

      <CommandPalette
        open={paletteOpen}
        commands={paletteCommands}
        onClose={() => setPaletteOpen(false)}
      />

      <SettingsModal
        open={settingsOpen}
        initialSection={settingsSection}
        prefs={prefs}
        onChange={updatePrefs}
        onReset={resetPrefs}
        onClose={() => setSettingsOpen(false)}
      />

      {toast && <div className="fnos-toast">{toast}</div>}
    </div>
  );
};
