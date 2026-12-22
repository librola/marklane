import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Code2,
  Columns2,
  Command,
  Eye,
  FolderOpen,
  History,
  Lock,
  Maximize2,
  Minimize2,
  Palette,
  PanelLeft,
  Save,
  Send,
  Sparkles,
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
  joinFrontMatter,
  splitFrontMatter,
  type OutlineItem,
} from './editor/markdownCodec';
import { formatChineseMarkdown } from './editor/chineseFormat';
import { WysiwygEditor } from './editor/WysiwygEditor';
import { SourceEditor } from './editor/SourceEditor';
import { Sidebar, type SidebarTab } from './components/Sidebar';
import { PublishModal } from './components/PublishModal';
import { HistoryModal } from './components/HistoryModal';
import { ConflictModal } from './components/ConflictModal';
import { CommandPalette, type PaletteCommand } from './components/CommandPalette';

type ThemeId = 'light' | 'sepia' | 'dark';
type ViewMode = 'wysiwyg' | 'split' | 'source';
type PaperWidth = 'compact' | 'normal' | 'wide';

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

interface OpenTab {
  doc: OpenedDocument;
  content: string;
  dirty: boolean;
  saving: boolean;
  encoding: SupportedEncoding;
  lineEnding: LineEnding;
}

export const App: React.FC = () => {
  const [themeId, setThemeId] = useState<ThemeId>(() => {
    const saved = localStorage.getItem('fnos-md:theme') as ThemeId | null;
    return THEMES.some((t) => t.id === saved) ? saved! : 'light';
  });
  const [viewMode, setViewMode] = useState<ViewMode>('wysiwyg');
  const [paperWidth, setPaperWidth] = useState<PaperWidth>('normal');
  const [immersive, setImmersive] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 900);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('files');
  const [focusMode, setFocusMode] = useState(false);
  const [typewriterMode, setTypewriterMode] = useState(false);
  const [singleEnterBreak, setSingleEnterBreak] = useState(true);
  const [syncScroll, setSyncScroll] = useState(true);
  const [autoSave, setAutoSave] = useState(true);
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
  const [fmExpanded, setFmExpanded] = useState(false);

  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searchStats, setSearchStats] = useState<{
    scannedFiles: number;
    skippedFiles: number;
    truncated: boolean;
  } | null>(null);
  const [searching, setSearching] = useState(false);

  const [wysiwygScrollRatio, setWysiwygScrollRatio] = useState<number | null>(null);
  const [sourceScrollRatio, setSourceScrollRatio] = useState<number | null>(null);
  const [headingJumpIndex, setHeadingJumpIndex] = useState<number | null>(null);
  const [sourceJumpLine, setSourceJumpLine] = useState<number | null>(null);

  const [publishOpen, setPublishOpen] = useState(false);
  const [quoteSeed, setQuoteSeed] = useState<string | undefined>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [conflict, setConflict] = useState<ConflictPayload | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);

  const activeTheme = useMemo(
    () => THEMES.find((t) => t.id === themeId) ?? THEMES[0]!,
    [themeId],
  );
  const activeTab = useMemo(
    () => tabs.find((t) => t.doc.path === activePath) ?? null,
    [tabs, activePath],
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = themeId;
    document.documentElement.dataset.polarity = activeTheme.dark ? 'dark' : 'light';
    localStorage.setItem('fnos-md:theme', themeId);
  }, [themeId, activeTheme.dark]);

  const loadDirectory = useCallback(async (dirPath: string) => {
    try {
      const res = await api.listTree(dirPath);
      setTreeCache((prev) => ({ ...prev, [dirPath]: res.entries }));
      return res.entries;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '读取目录失败');
      return [];
    }
  }, [showToast]);

  const openDocument = useCallback(
    async (
      filePath: string,
      opts?: { encoding?: SupportedEncoding; entry?: boolean; jumpLine?: number },
    ) => {
      const existing = tabs.find((t) => t.doc.path === filePath);
      if (existing && !opts?.encoding) {
        setActivePath(filePath);
        if (opts?.jumpLine) setSourceJumpLine(opts.jumpLine);
        return;
      }

      try {
        const doc = await api.openFile(filePath, {
          encoding: opts?.encoding,
          entry: opts?.entry,
        });
        setTabs((prev) => {
          const filtered = prev.filter((t) => t.doc.path !== doc.path);
          return [
            ...filtered,
            {
              doc,
              content: doc.content,
              dirty: false,
              saving: false,
              encoding: doc.encoding,
              lineEnding: doc.lineEnding,
            },
          ];
        });
        setActivePath(doc.path);
        if (doc.largeFileMode) {
          setViewMode('source');
          showToast('检测到大文件（>2 MiB），已自动切换至轻量源码模式以保障流畅');
        }
        if (opts?.jumpLine) {
          setSourceJumpLine(opts.jumpLine);
        }
        if (window.innerWidth < 768) {
          setSidebarOpen(false);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '打开文档失败');
      }
    },
    [tabs, showToast],
  );

  const refreshRoots = useCallback(
    async (autoOpenFirst = false) => {
      try {
        const { userRoots: uRoots, sharedRoots: sRoots } = await api.getRoots();
        setUserRoots(uRoots);
        setSharedRoots(sRoots);
        const firstRoot = uRoots[0] ?? sRoots[0];
        if (firstRoot) {
          setExpandedDirs((prev) => ({ ...prev, [firstRoot.path]: true }));
          const entries = await loadDirectory(firstRoot.path);
          if (autoOpenFirst) {
            const firstMd = entries.find((e) => !e.isDirectory && e.isMarkdown);
            if (firstMd) {
              await openDocument(firstMd.path);
            }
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
      const host = await initializeHostEnvironment({
        onThemeChange: (nextPolarity) => {
          setThemeId((curr) => {
            const isCurrDark = THEMES.find((t) => t.id === curr)?.dark ?? false;
            if (nextPolarity === 'dark' && !isCurrDark) return 'dark';
            if (nextPolarity === 'light' && isCurrDark) return 'light';
            return curr;
          });
        },
      });

      if (!mounted) return;
      if (!localStorage.getItem('fnos-md:theme')) {
        setThemeId(host.theme === 'dark' ? 'dark' : 'light');
      }

      try {
        const me = await api.getMe();
        if (!mounted) return;
        setIsAdmin(me.user.isAdmin);
        setUsername(me.user.username);
        setDevMode(me.devMode);
      } catch {
        // Handled by API responses
      }

      const params = new URLSearchParams(window.location.search);
      const entryPath = params.get('path');
      if (entryPath) {
        await refreshRoots(false);
        await openDocument(entryPath, { entry: true });
      } else {
        await refreshRoots(true);
      }
    }

    void boot();

    const unlisten = listenForAuthCallbackMessage((result) => {
      if (result.status === 'success') {
        showToast('授权已更新');
        void refreshRoots(false);
        const firstPath = result.path?.[0];
        if (firstPath && /\.(md|markdown|mdown|mkd|txt)$/i.test(firstPath)) {
          void openDocument(firstPath, { entry: true });
        }
      }
    });

    return () => {
      mounted = false;
      unlisten();
    };
  }, []);

  // Update host window title & dirty exit prompt
  const anyDirty = useMemo(() => tabs.some((t) => t.dirty), [tabs]);
  useEffect(() => {
    const title = activeTab
      ? `${activeTab.dirty ? '● ' : ''}${activeTab.doc.name} - 飞牛 Markdown 编辑器`
      : '飞牛 Markdown 编辑器';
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

  const updateActiveContent = useCallback(
    (nextFullMarkdown: string) => {
      if (!activePath) return;
      setTabs((prev) =>
        prev.map((tab) =>
          tab.doc.path === activePath
            ? { ...tab, content: nextFullMarkdown, dirty: nextFullMarkdown !== tab.doc.content }
            : tab,
        ),
      );
    },
    [activePath],
  );

  const saveActiveTab = useCallback(
    async (opts?: { forceOverwrite?: boolean; silent?: boolean }) => {
      if (!activeTab) return;
      if (!activeTab.doc.permissions.writable) {
        if (!opts?.silent) showToast('当前文档为只读权限，无法保存');
        return;
      }

      const targetPath = activeTab.doc.path;
      setTabs((prev) =>
        prev.map((t) => (t.doc.path === targetPath ? { ...t, saving: true } : t)),
      );

      try {
        const res = await api.saveFile({
          path: targetPath,
          content: activeTab.content,
          encoding: activeTab.encoding,
          lineEnding: activeTab.lineEnding,
          expectedSha256: activeTab.doc.sha256,
          forceOverwrite: opts?.forceOverwrite,
        });

        setTabs((prev) =>
          prev.map((t) =>
            t.doc.path === targetPath
              ? {
                  ...t,
                  saving: false,
                  dirty: t.content !== activeTab.content,
                  doc: {
                    ...t.doc,
                    content: activeTab.content,
                    sha256: res.sha256,
                    byteLength: res.byteLength,
                    mtimeMs: res.mtimeMs,
                    encoding: activeTab.encoding,
                    lineEnding: activeTab.lineEnding,
                  },
                }
              : t,
          ),
        );
        setConflict(null);
        if (!opts?.silent) showToast('已原子保存');
      } catch (err) {
        setTabs((prev) =>
          prev.map((t) => (t.doc.path === targetPath ? { ...t, saving: false } : t)),
        );
        if (err instanceof ApiClientError && err.code === 'FILE_CONFLICT') {
          setConflict(err.payload as unknown as ConflictPayload);
          return;
        }
        showToast(err instanceof Error ? err.message : '保存失败');
      }
    },
    [activeTab, showToast],
  );

  // Auto-save debounce (2.5s after typing pauses)
  useEffect(() => {
    if (!autoSave || !activeTab || !activeTab.dirty || !activeTab.doc.permissions.writable || conflict) {
      return;
    }
    if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = window.setTimeout(() => {
      void saveActiveTab({ silent: true });
    }, 2500);
    return () => {
      if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current);
    };
  }, [autoSave, activeTab?.content, activeTab?.dirty, activeTab?.doc.path, conflict, saveActiveTab]);

  // Derived Front Matter, Outline, Stats
  const fmSplit = useMemo(
    () => (activeTab ? splitFrontMatter(activeTab.content) : { frontMatter: null, body: '' }),
    [activeTab?.content],
  );
  const outline = useMemo(
    () => (activeTab ? extractOutline(activeTab.content) : []),
    [activeTab?.content],
  );
  const stats = useMemo(
    () => (activeTab ? computeDocumentStats(activeTab.content) : null),
    [activeTab?.content],
  );

  const handleChineseFormat = useCallback(() => {
    if (!activeTab || !activeTab.doc.permissions.writable) {
      showToast('只读文档不可排版修改');
      return;
    }
    const formatted = formatChineseMarkdown(activeTab.content);
    if (formatted === activeTab.content) {
      showToast('中文排版已很整洁，无需调整');
      return;
    }
    updateActiveContent(formatted);
    showToast('已完成中文标点与中英空格排版（可按 Ctrl+Z 撤回）');
  }, [activeTab, updateActiveContent, showToast]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'F11') {
        e.preventDefault();
        setImmersive((v) => !v);
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveActiveTab();
      } else if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (mod && e.key === '/') {
        e.preventDefault();
        setViewMode((m) => (m === 'source' ? 'wysiwyg' : 'source'));
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        setViewMode((m) => (m === 'split' ? 'wysiwyg' : 'split'));
      } else if (mod && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setSidebarOpen(true);
        setSidebarTab('outline');
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        handleChineseFormat();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        setQuoteSeed(undefined);
        setPublishOpen(true);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSidebarOpen(true);
        setSidebarTab('search');
      } else if (e.key === 'Escape' && immersive) {
        setImmersive(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveActiveTab, handleChineseFormat, immersive]);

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
        showToast('已在新窗口打开飞牛授权页，完成后可自动刷新或点击刷新按钮');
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

  const handleAuthorizeParentForImage = async (parentDir: string, semantic?: string) => {
    try {
      const res = await authorizeSpecificUserFolder(parentDir);
      if (res.openedExternalAuth) {
        showToast(`请在新窗口确认授权「${semantic || '父目录'}」，随后刷新即可查看本地图片`);
      } else if (res.authorized) {
        showToast('已授权图片所在目录，正在刷新文档');
        await refreshRoots(false);
        if (activeTab) {
          await openDocument(activeTab.doc.path, { encoding: activeTab.encoding });
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '目录授权失败');
    }
  };

  const handleCreateEntry = async (parentDir: string, kind: 'file' | 'directory') => {
    const label = kind === 'file' ? '新建 Markdown 文件名' : '新建文件夹名称';
    const name = window.prompt(label, kind === 'file' ? '未命名笔记.md' : '新文件夹');
    if (!name || !name.trim()) return;
    try {
      const created = await api.createEntry({
        parentDir,
        name: name.trim(),
        kind,
        content: kind === 'file' ? `# ${name.trim().replace(/\.[^.]+$/, '')}\n\n` : undefined,
      });
      await loadDirectory(parentDir);
      setExpandedDirs((prev) => ({ ...prev, [parentDir]: true }));
      if (kind === 'file') {
        await openDocument(created.path);
      }
      showToast(kind === 'file' ? `已创建 ${created.name}` : `已新建文件夹 ${created.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建失败');
    }
  };

  const handleRenameEntry = async (entry: DirectoryEntry) => {
    const nextName = window.prompt('输入新名称', entry.name);
    if (!nextName || !nextName.trim() || nextName.trim() === entry.name) return;
    try {
      const renamed = await api.renameEntry(entry.path, nextName.trim());
      const parentDir = entry.path.slice(0, entry.path.lastIndexOf('/'));
      if (parentDir) await loadDirectory(parentDir);
      setTabs((prev) =>
        prev.map((t) =>
          t.doc.path === entry.path
            ? { ...t, doc: { ...t.doc, path: renamed.path, name: renamed.name, semanticPath: renamed.semanticPath } }
            : t,
        ),
      );
      if (activePath === entry.path) setActivePath(renamed.path);
      showToast(`已重命名为 ${renamed.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleDeleteEntry = async (entry: DirectoryEntry) => {
    if (!window.confirm(`确定永久删除「${entry.semanticPath}」吗？此操作不可撤销。`)) return;
    try {
      await api.deleteEntry(entry.path);
      const parentDir = entry.path.slice(0, entry.path.lastIndexOf('/'));
      if (parentDir) await loadDirectory(parentDir);
      setTabs((prev) => prev.filter((t) => t.doc.path !== entry.path));
      if (activePath === entry.path) {
        setActivePath(tabs.find((t) => t.doc.path !== entry.path)?.doc.path ?? null);
      }
      showToast(`已删除 ${entry.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleSearch = async (q: string, opts: { regex: boolean; caseSensitive: boolean }) => {
    const root = userRoots[0]?.path ?? sharedRoots[0]?.path;
    if (!root) {
      showToast('请先授权至少一个目录再进行全文搜索');
      return;
    }
    setSearching(true);
    try {
      const res = await api.searchWorkspace({ root, q, ...opts });
      setSearchHits(res.hits);
      setSearchStats({
        scannedFiles: res.scannedFiles,
        skippedFiles: res.skippedFiles,
        truncated: res.truncated,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '搜索失败');
    } finally {
      setSearching(false);
    }
  };

  const handleUploadImage = async (file: File): Promise<string | null> => {
    if (!activeTab) return null;
    if (!activeTab.doc.permissions.writable) {
      showToast('只读文档不支持粘贴图片');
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
        docPath: activeTab.doc.path,
        mimeType: file.type,
        base64Data,
        originalName: file.name,
        mode: 'doc-assets',
      });
      showToast(`已保存图片至 ${res.relativeMarkdownPath}`);
      return res.relativeMarkdownPath;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '上传图片失败');
      return null;
    }
  };

  const handleCloseTab = (targetPath: string) => {
    const tab = tabs.find((t) => t.doc.path === targetPath);
    if (tab?.dirty && !window.confirm(`「${tab.doc.name}」有未保存修改，确认关闭？`)) {
      return;
    }
    const nextTabs = tabs.filter((t) => t.doc.path !== targetPath);
    setTabs(nextTabs);
    if (activePath === targetPath) {
      setActivePath(nextTabs[nextTabs.length - 1]?.doc.path ?? null);
    }
  };

  const paletteCommands = useMemo<PaletteCommand[]>(
    () => [
      { id: 'save', category: '文档', label: '立即保存文档', shortcut: 'Ctrl+S', run: () => void saveActiveTab() },
      { id: 'wysiwyg', category: '视图', label: '切换到所见即所得模式', run: () => setViewMode('wysiwyg') },
      { id: 'split', category: '视图', label: '切换左右分屏对照（同步滚动）', shortcut: 'Ctrl+\\', run: () => setViewMode((m) => (m === 'split' ? 'wysiwyg' : 'split')) },
      { id: 'source', category: '视图', label: '切换源码模式 (CodeMirror 6)', shortcut: 'Ctrl+/', run: () => setViewMode((m) => (m === 'source' ? 'wysiwyg' : 'source')) },
      { id: 'immersive', category: '视图', label: '切换沉浸写作模式', shortcut: 'F11', run: () => setImmersive((v) => !v) },
      { id: 'focus', category: '写作', label: `${focusMode ? '关闭' : '开启'}专注模式（淡化非当前段）`, run: () => setFocusMode((v) => !v) },
      { id: 'typewriter', category: '写作', label: `${typewriterMode ? '关闭' : '开启'}打字机模式（光标居中）`, run: () => setTypewriterMode((v) => !v) },
      { id: 'cn-fmt', category: '排版', label: '中文一键排版（中英空格与全角标点）', shortcut: 'Ctrl+Shift+T', run: handleChineseFormat },
      { id: 'publish', category: '发布', label: '一稿多发 / 导出 Word·HTML·PDF / 金句卡', shortcut: 'Ctrl+Shift+C', run: () => setPublishOpen(true) },
      { id: 'history', category: '保护', label: '打开本地时光机（历史快照与 Diff）', run: () => setHistoryOpen(true) },
      { id: 'auth-dir', category: '飞牛', label: '授权新的 NAS 笔记目录', run: () => void handleAuthorizeUserFolder() },
      ...THEMES.map((t) => ({
        id: `theme-${t.id}`,
        category: '皮肤',
        label: `切换皮肤：${t.label} (${t.dark ? '暗色' : '浅色'})`,
        run: () => setThemeId(t.id),
      })),
    ],
    [saveActiveTab, focusMode, typewriterMode, handleChineseFormat],
  );

  // Split drag handler
  const startSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startRatio = splitRatio;
    const containerWidth = window.innerWidth - (sidebarOpen && !immersive ? 270 : 0);
    const onMove = (ev: MouseEvent) => {
      const deltaPct = ((ev.clientX - startX) / Math.max(400, containerWidth)) * 100;
      setSplitRatio(Math.min(72, Math.max(28, startRatio + deltaPct)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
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
            <span>MarkLane</span>
            {devMode && <span className="fnos-badge dev">开发沙箱</span>}
          </div>
          {activeTab && (
            <button
              type="button"
              className="fnos-breadcrumb"
              onClick={() => void openHostFileManager(activeTab.doc.path)}
              title="在飞牛文件管理器中定位"
            >
              {activeTab.doc.semanticPath}
            </button>
          )}
        </div>

        <div className="fnos-topbar-right">
          {activeTab && !activeTab.doc.permissions.writable && (
            <span className="fnos-badge readonly" title="当前用户仅具有只读 ACL 权限">
              <Lock size={12} /> 只读
            </span>
          )}

          {activeTab && activeTab.doc.permissions.writable && (
            <button
              type="button"
              className={`fnos-icon-text-btn ${activeTab.dirty ? 'accent' : ''}`}
              onClick={() => void saveActiveTab()}
              disabled={activeTab.saving}
              title="保存 (Ctrl+S)"
            >
              <Save size={14} />
              <span>{activeTab.saving ? '保存中' : activeTab.dirty ? '保存' : '已保存'}</span>
            </button>
          )}

          <div className="fnos-mode-group">
            <button
              type="button"
              className={viewMode === 'wysiwyg' ? 'active' : ''}
              onClick={() => setViewMode('wysiwyg')}
              disabled={Boolean(activeTab?.doc.largeFileMode)}
              title="所见即所得"
            >
              <Eye size={14} />
            </button>
            <button
              type="button"
              className={viewMode === 'split' ? 'active' : ''}
              onClick={() => setViewMode('split')}
              disabled={Boolean(activeTab?.doc.largeFileMode)}
              title="左右分屏对照 (Ctrl+\)"
            >
              <Columns2 size={14} />
            </button>
            <button
              type="button"
              className={viewMode === 'source' ? 'active' : ''}
              onClick={() => setViewMode('source')}
              title="源码模式 (Ctrl+/)"
            >
              <Code2 size={14} />
            </button>
          </div>

          <button
            type="button"
            className="fnos-icon-btn"
            onClick={handleChineseFormat}
            title="中文一键排版 (Ctrl+Shift+T)"
          >
            <Sparkles size={15} />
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
            onClick={() => {
              setQuoteSeed(undefined);
              setPublishOpen(true);
            }}
            disabled={!activeTab}
            title="一稿多发与导出 (Ctrl+Shift+C)"
          >
            <Send size={14} />
            <span className="hide-mobile">发布</span>
          </button>

          <div className="fnos-theme-picker-wrap">
            <button
              type="button"
              className="fnos-icon-btn"
              onClick={() => setThemeMenuOpen((v) => !v)}
              title="外观主题与版心宽度"
            >
              <Palette size={15} />
            </button>
            {themeMenuOpen && (
              <div className="fnos-theme-popover" onMouseLeave={() => setThemeMenuOpen(false)}>
                <div className="fnos-theme-grid">
                  {THEMES.map((t) => (
                    <button
                      type="button"
                      key={t.id}
                      className={`fnos-theme-swatch ${t.id === themeId ? 'active' : ''}`}
                      onClick={() => {
                        setThemeId(t.id);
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
            onClick={() => setPaletteOpen(true)}
            title="命令面板 (Ctrl+K)"
          >
            <Command size={15} />
          </button>

          <button
            type="button"
            className="fnos-icon-btn"
            onClick={() => setImmersive((v) => !v)}
            title={immersive ? '退出沉浸模式 (Esc / F11)' : '沉浸模式 (F11)'}
          >
            {immersive ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </header>

      {/* Main Body */}
      <div className="fnos-workspace">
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
            onCreateFile={(dir) => void handleCreateEntry(dir, 'file')}
            onCreateFolder={(dir) => void handleCreateEntry(dir, 'directory')}
            onRenameEntry={(entry) => void handleRenameEntry(entry)}
            onDeleteEntry={(entry) => void handleDeleteEntry(entry)}
            onJumpOutline={(item: OutlineItem) => {
              setHeadingJumpIndex(item.index);
              setSourceJumpLine(item.line);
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

          {/* Editor Surface */}
          {activeTab ? (
            <div className="fnos-editor-stage">
              {fmSplit.frontMatter !== null && viewMode !== 'source' && (
                <div className="fnos-frontmatter-bar">
                  <button type="button" onClick={() => setFmExpanded((v) => !v)}>
                    YAML Front Matter {fmExpanded ? '收起 ▲' : '展开 ▼'}
                  </button>
                  {fmExpanded && (
                    <textarea
                      className="fnos-frontmatter-input"
                      readOnly={!activeTab.doc.permissions.writable}
                      value={fmSplit.frontMatter}
                      rows={Math.max(3, fmSplit.frontMatter.split('\n').length)}
                      onChange={(e) =>
                        updateActiveContent(joinFrontMatter(e.target.value, fmSplit.body))
                      }
                    />
                  )}
                </div>
              )}

              {activeTab.doc.hasLossyBytes && (
                <div className="fnos-warning-banner">
                  检测到该文件按当前编码 ({activeTab.encoding}) 解码时存在无法识别字符，可在右下角切换编码重新读取。
                </div>
              )}

              <div className={`fnos-panes mode-${viewMode}`}>
                {(viewMode === 'wysiwyg' || viewMode === 'split') && !activeTab.doc.largeFileMode && (
                  <div
                    className="fnos-pane wysiwyg-pane"
                    style={viewMode === 'split' ? { width: `${splitRatio}%` } : undefined}
                  >
                    <WysiwygEditor
                      markdownBody={fmSplit.body}
                      docKey={`${activeTab.doc.path}:${activeTab.doc.sha256}`}
                      docPath={activeTab.doc.path}
                      editable={activeTab.doc.permissions.writable}
                      isDark={activeTheme.dark}
                      singleEnterBreak={singleEnterBreak}
                      focusMode={focusMode}
                      typewriterMode={typewriterMode}
                      onChangeBody={(nextBody) =>
                        updateActiveContent(joinFrontMatter(fmSplit.frontMatter, nextBody))
                      }
                      onScrollRatio={(ratio) => {
                        if (syncScroll && viewMode === 'split') setSourceScrollRatio(ratio);
                      }}
                      externalScrollRatio={syncScroll ? wysiwygScrollRatio : null}
                      scrollToHeadingIndex={headingJumpIndex}
                      onUploadImage={handleUploadImage}
                      onRequestAuthorizeParentDir={(p, s) => void handleAuthorizeParentForImage(p, s)}
                      onCreateQuoteCard={(selected) => {
                        setQuoteSeed(selected);
                        setPublishOpen(true);
                      }}
                    />
                  </div>
                )}

                {viewMode === 'split' && !activeTab.doc.largeFileMode && (
                  <div
                    className="fnos-split-divider"
                    onMouseDown={startSplitResize}
                    onDoubleClick={() => setSplitRatio(50)}
                    title="拖动调整分屏比例，双击恢复等宽"
                  />
                )}

                {(viewMode === 'source' || viewMode === 'split' || activeTab.doc.largeFileMode) && (
                  <div
                    className="fnos-pane source-pane"
                    style={viewMode === 'split' ? { width: `${100 - splitRatio}%` } : undefined}
                  >
                    <SourceEditor
                      value={activeTab.content}
                      editable={activeTab.doc.permissions.writable}
                      isDark={activeTheme.dark}
                      largeFileMode={activeTab.doc.largeFileMode}
                      onChange={updateActiveContent}
                      onScrollRatio={(ratio) => {
                        if (syncScroll && viewMode === 'split') setWysiwygScrollRatio(ratio);
                      }}
                      externalScrollRatio={syncScroll ? sourceScrollRatio : null}
                      jumpToLine={sourceJumpLine}
                    />
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="fnos-welcome">
              <div className="fnos-welcome-card">
                <BookOpen size={36} />
                <h2>飞牛 Markdown 编辑器（MarkLane）</h2>
                <p>
                  纯本地受控读写 · 所见即所得 + CodeMirror 6 双引擎 · 原子保存与时光机快照 · 适配桌面与飞牛手机 App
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
          )}

          {/* Status Bar */}
          {!immersive && (
            <footer className="fnos-statusbar">
              <div className="fnos-status-left">
                {stats && (
                  <>
                    <span>{stats.words} 字</span>
                    <span>约 {stats.readingMinutes} 分钟阅读</span>
                    <span className="hide-mobile">{stats.lines} 行</span>
                  </>
                )}
                {username && <span className="hide-mobile">用户: {username}</span>}
              </div>

              <div className="fnos-status-right">
                {viewMode === 'split' && (
                  <button
                    type="button"
                    className={`fnos-status-toggle ${syncScroll ? 'active' : ''}`}
                    onClick={() => setSyncScroll((v) => !v)}
                  >
                    同步滚动
                  </button>
                )}
                <button
                  type="button"
                  className={`fnos-status-toggle ${singleEnterBreak ? 'active' : ''}`}
                  onClick={() => setSingleEnterBreak((v) => !v)}
                  title="单回车直接换行"
                >
                  单回车换行
                </button>
                <button
                  type="button"
                  className={`fnos-status-toggle ${focusMode ? 'active' : ''}`}
                  onClick={() => setFocusMode((v) => !v)}
                >
                  专注
                </button>
                <button
                  type="button"
                  className={`fnos-status-toggle ${typewriterMode ? 'active' : ''}`}
                  onClick={() => setTypewriterMode((v) => !v)}
                >
                  打字机
                </button>
                <button
                  type="button"
                  className={`fnos-status-toggle ${autoSave ? 'active' : ''}`}
                  onClick={() => setAutoSave((v) => !v)}
                >
                  自动保存
                </button>

                {activeTab && (
                  <>
                    <select
                      className="fnos-status-select"
                      value={activeTab.encoding}
                      onChange={(e) => {
                        const nextEnc = e.target.value as SupportedEncoding;
                        if (activeTab.dirty) {
                          setTabs((prev) =>
                            prev.map((t) =>
                              t.doc.path === activeTab.doc.path ? { ...t, encoding: nextEnc } : t,
                            ),
                          );
                          showToast(`保存时将转换为 ${nextEnc}`);
                        } else {
                          void openDocument(activeTab.doc.path, { encoding: nextEnc });
                        }
                      }}
                      title="文档编码"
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
                      onClick={() => {
                        const nextLe: LineEnding = activeTab.lineEnding === 'LF' ? 'CRLF' : 'LF';
                        setTabs((prev) =>
                          prev.map((t) =>
                            t.doc.path === activeTab.doc.path
                              ? { ...t, lineEnding: nextLe, dirty: true }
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
      <PublishModal
        open={publishOpen}
        markdown={activeTab?.content ?? ''}
        docTitle={activeTab?.doc.name ?? '未命名'}
        initialQuoteText={quoteSeed}
        onFormatChinese={handleChineseFormat}
        onClose={() => setPublishOpen(false)}
        onToast={showToast}
      />

      <HistoryModal
        open={historyOpen}
        filePath={activeTab?.doc.path ?? null}
        currentContent={activeTab?.content ?? ''}
        writable={Boolean(activeTab?.doc.permissions.writable)}
        onRestore={async (restoredText) => {
          updateActiveContent(restoredText);
          showToast('已恢复历史快照内容（按 Ctrl+S 保存落盘）');
        }}
        onClose={() => setHistoryOpen(false)}
        onToast={showToast}
      />

      <ConflictModal
        conflict={conflict}
        localContent={activeTab?.content ?? ''}
        onReloadDisk={() => {
          if (!activeTab || !conflict) return;
          setTabs((prev) =>
            prev.map((t) =>
              t.doc.path === activeTab.doc.path
                ? {
                    ...t,
                    content: conflict.diskContent,
                    dirty: false,
                    doc: {
                      ...t.doc,
                      content: conflict.diskContent,
                      sha256: conflict.diskSha256,
                      mtimeMs: conflict.diskMtimeMs,
                    },
                  }
                : t,
            ),
          );
          setConflict(null);
          showToast('已加载磁盘最新版本');
        }}
        onForceOverwrite={() => void saveActiveTab({ forceOverwrite: true })}
        onClose={() => setConflict(null)}
      />

      <CommandPalette
        open={paletteOpen}
        commands={paletteCommands}
        onClose={() => setPaletteOpen(false)}
      />

      {toast && <div className="fnos-toast">{toast}</div>}
    </div>
  );
};
