import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  ListTree,
  Lock,
  RefreshCw,
  Search,
  Trash2,
  Edit3,
  Unlink,
} from 'lucide-react';
import type { DirectoryEntry, RootFolderItem, SearchHit } from '../api/client';
import type { OutlineItem } from '../editor/markdownCodec';

export type SidebarTab = 'files' | 'outline' | 'search';

export interface SidebarProps {
  open: boolean;
  activeTab: SidebarTab;
  onChangeTab: (tab: SidebarTab) => void;
  userRoots: RootFolderItem[];
  sharedRoots: RootFolderItem[];
  isAdmin: boolean;
  activeFilePath: string | null;
  treeCache: Record<string, DirectoryEntry[]>;
  expandedDirs: Record<string, boolean>;
  outline: OutlineItem[];
  searchHits: SearchHit[];
  searchStats: { scannedFiles: number; skippedFiles: number; truncated: boolean } | null;
  searching: boolean;
  onToggleDir: (dirPath: string) => void;
  onSelectFile: (filePath: string) => void;
  onAuthorizeUserFolder: () => void;
  onAuthorizeSharedFolder: () => void;
  onPickSingleFile: () => void;
  onRefreshRoots: () => void;
  onRemoveRoot: (root: RootFolderItem) => void;
  onCreateFile: (parentDir: string) => void;
  onCreateFolder: (parentDir: string) => void;
  onRenameEntry: (entry: DirectoryEntry) => void;
  onDeleteEntry: (entry: DirectoryEntry) => void;
  onJumpOutline: (item: OutlineItem) => void;
  onSearch: (query: string, opts: { regex: boolean; caseSensitive: boolean }) => void;
  onSelectSearchHit: (hit: SearchHit) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
  activeTab,
  onChangeTab,
  userRoots,
  sharedRoots,
  isAdmin,
  activeFilePath,
  treeCache,
  expandedDirs,
  outline,
  searchHits,
  searchStats,
  searching,
  onToggleDir,
  onSelectFile,
  onAuthorizeUserFolder,
  onAuthorizeSharedFolder,
  onPickSingleFile,
  onRefreshRoots,
  onRemoveRoot,
  onCreateFile,
  onCreateFolder,
  onRenameEntry,
  onDeleteEntry,
  onJumpOutline,
  onSearch,
  onSelectSearchHit,
}) => {
  const [query, setQuery] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);

  if (!open) return null;

  const renderEntries = (
    dirPath: string,
    depth: number,
    ancestors: Set<string>,
  ): React.ReactNode => {
    if (depth > 20) {
      return (
        <div className="fnos-tree-empty" style={{ paddingLeft: 18 + depth * 14 }}>
          （目录嵌套层级过深，已停止展开）
        </div>
      );
    }
    const cached = treeCache[dirPath];
    if (cached === undefined) {
      return (
        <div className="fnos-tree-empty" style={{ paddingLeft: 18 + depth * 14 }}>
          正在读取目录…
        </div>
      );
    }
    if (cached.length === 0) {
      return (
        <div className="fnos-tree-empty" style={{ paddingLeft: 18 + depth * 14 }}>
          （空目录或无 Markdown / 文本文件）
        </div>
      );
    }

    return cached.map((entry) => {
      const isCyclic = entry.isDirectory && ancestors.has(entry.path);
      const isExpanded = !isCyclic && Boolean(expandedDirs[entry.path]);
      const isActive = entry.path === activeFilePath;
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(entry.path);

      return (
        <div key={`${dirPath}::${entry.name}`}>
          <div
            className={`fnos-tree-row ${isActive ? 'active' : ''}`}
            style={{ paddingLeft: 10 + depth * 14 }}
            onClick={() => {
              if (isCyclic) return;
              if (entry.isDirectory) onToggleDir(entry.path);
              else onSelectFile(entry.path);
            }}
            title={entry.semanticPath}
          >
            <span className="fnos-tree-icon">
              {entry.isDirectory ? (
                isExpanded ? (
                  <ChevronDown size={14} />
                ) : (
                  <ChevronRight size={14} />
                )
              ) : (
                <FileText size={14} />
              )}
            </span>
            {entry.isDirectory && (
              <span className="fnos-tree-folder-icon">
                {isExpanded ? <FolderOpen size={14} /> : <Folder size={14} />}
              </span>
            )}
            <span className="fnos-tree-name">
              {entry.name}
              {entry.isSymlink ? ' ↗' : ''}
            </span>
            {!entry.writable && (
              <span className="fnos-tree-lock" title="只读权限">
                <Lock size={11} />
              </span>
            )}
            <span className="fnos-tree-actions" onClick={(e) => e.stopPropagation()}>
              {entry.isDirectory && entry.writable && (
                <>
                  <button
                    type="button"
                    title="在此目录新建文档"
                    onClick={() => onCreateFile(entry.path)}
                  >
                    <FilePlus size={12} />
                  </button>
                  <button
                    type="button"
                    title="在此目录新建文件夹"
                    onClick={() => onCreateFolder(entry.path)}
                  >
                    <FolderPlus size={12} />
                  </button>
                </>
              )}
              {!entry.isSymlink && entry.writable && entry.deletable && (
                <button type="button" title="重命名" onClick={() => onRenameEntry(entry)}>
                  <Edit3 size={12} />
                </button>
              )}
              {!entry.isSymlink && entry.deletable && (
                <button type="button" title="删除" onClick={() => onDeleteEntry(entry)}>
                  <Trash2 size={12} />
                </button>
              )}
            </span>
          </div>
          {entry.isDirectory && isExpanded && renderEntries(entry.path, depth + 1, nextAncestors)}
        </div>
      );
    });
  };

  const renderRootSection = (title: string, roots: RootFolderItem[]) => {
    if (roots.length === 0) return null;
    return (
      <div className="fnos-root-section">
        <div className="fnos-root-section-title">{title}</div>
        {roots.map((root) => {
          const isExpanded = Boolean(expandedDirs[root.path]);
          const canRemove = root.scope === 'user' || isAdmin;
          return (
            <div key={root.path} className="fnos-root-group">
              <div
                className="fnos-tree-row root-row"
                onClick={() => onToggleDir(root.path)}
                title={root.semanticPath}
              >
                <span className="fnos-tree-icon">
                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </span>
                <span className="fnos-tree-folder-icon">
                  {isExpanded ? <FolderOpen size={14} /> : <Folder size={14} />}
                </span>
                <span className="fnos-tree-name">{root.semanticPath}</span>
                {!root.writable && (
                  <span className="fnos-tree-lock" title="只读目录">
                    <Lock size={11} />
                  </span>
                )}
                <span className="fnos-tree-actions" onClick={(e) => e.stopPropagation()}>
                  {root.writable && (
                    <>
                      <button
                        type="button"
                        title="新建文档"
                        onClick={() => onCreateFile(root.path)}
                      >
                        <FilePlus size={12} />
                      </button>
                      <button
                        type="button"
                        title="新建文件夹"
                        onClick={() => onCreateFolder(root.path)}
                      >
                        <FolderPlus size={12} />
                      </button>
                    </>
                  )}
                  {canRemove && (
                    <button
                      type="button"
                      title="取消此目录授权"
                      onClick={() => onRemoveRoot(root)}
                    >
                      <Unlink size={12} />
                    </button>
                  )}
                </span>
              </div>
              {isExpanded && renderEntries(root.path, 1, new Set([root.path]))}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <aside className="fnos-sidebar">
      <div className="fnos-sidebar-tabs">
        <button
          type="button"
          className={activeTab === 'files' ? 'active' : ''}
          onClick={() => onChangeTab('files')}
        >
          <Folder size={14} />
          <span>文件</span>
        </button>
        <button
          type="button"
          className={activeTab === 'outline' ? 'active' : ''}
          onClick={() => onChangeTab('outline')}
        >
          <ListTree size={14} />
          <span>大纲</span>
        </button>
        <button
          type="button"
          className={activeTab === 'search' ? 'active' : ''}
          onClick={() => onChangeTab('search')}
        >
          <Search size={14} />
          <span>搜索</span>
        </button>
      </div>

      {activeTab === 'files' && (
        <div className="fnos-sidebar-body">
          <div className="fnos-sidebar-toolbar">
            <button type="button" className="fnos-chip-btn" onClick={onAuthorizeUserFolder}>
              + 授权目录
            </button>
            <button type="button" className="fnos-chip-btn" onClick={onPickSingleFile}>
              打开文件
            </button>
            {isAdmin && (
              <button
                type="button"
                className="fnos-chip-btn"
                onClick={onAuthorizeSharedFolder}
                title="管理员可配置全员共享文档目录"
              >
                共享目录
              </button>
            )}
            <button
              type="button"
              className="fnos-icon-btn"
              onClick={onRefreshRoots}
              title="刷新授权状态"
            >
              <RefreshCw size={13} />
            </button>
          </div>

          {userRoots.length === 0 && sharedRoots.length === 0 ? (
            <div className="fnos-empty-box">
              <p>尚未授权笔记目录</p>
              <p className="fnos-muted">
                点击上方「+ 授权目录」选择飞牛 NAS 上的文件夹，或直接从飞牛文件管理器双击任意 .md /
                .txt 文档打开。
              </p>
            </div>
          ) : (
            <div className="fnos-tree-scroll">
              {renderRootSection('我的授权目录', userRoots)}
              {renderRootSection('共享授权目录', sharedRoots)}
            </div>
          )}
        </div>
      )}

      {activeTab === 'outline' && (
        <div className="fnos-sidebar-body fnos-outline-list">
          {outline.length === 0 ? (
            <div className="fnos-empty-box">
              <p className="fnos-muted">当前文档暂无标题大纲</p>
            </div>
          ) : (
            outline.map((item) => (
              <button
                type="button"
                key={item.id}
                className="fnos-outline-item"
                style={{ paddingLeft: 10 + (item.level - 1) * 14 }}
                onClick={() => onJumpOutline(item)}
              >
                <span className="fnos-outline-lvl">H{item.level}</span>
                <span className="fnos-outline-text">{item.text}</span>
              </button>
            ))
          )}
        </div>
      )}

      {activeTab === 'search' && (
        <div className="fnos-sidebar-body fnos-search-pane">
          <form
            className="fnos-search-form"
            onSubmit={(e) => {
              e.preventDefault();
              onSearch(query, { regex: useRegex, caseSensitive });
            }}
          >
            <input
              type="text"
              value={query}
              placeholder="搜索全部已授权目录内全文…"
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="fnos-search-options">
              <label>
                <input
                  type="checkbox"
                  checked={caseSensitive}
                  onChange={(e) => setCaseSensitive(e.target.checked)}
                />
                区分大小写
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={useRegex}
                  onChange={(e) => setUseRegex(e.target.checked)}
                />
                正则
              </label>
              <button type="submit" className="fnos-mini-btn primary" disabled={searching}>
                {searching ? '搜索中…' : '搜索'}
              </button>
            </div>
          </form>

          {searchStats && (
            <div className="fnos-search-meta">
              命中 {searchHits.length} 处 · 已扫描 {searchStats.scannedFiles} 篇
              {searchStats.truncated ? '（结果已截断）' : ''}
            </div>
          )}

          <div className="fnos-search-results">
            {searchHits.map((hit, idx) => (
              <button
                type="button"
                key={`${hit.path}:${hit.line}:${idx}`}
                className="fnos-search-hit"
                onClick={() => onSelectSearchHit(hit)}
              >
                <div className="fnos-search-hit-head">
                  <span className="fnos-search-hit-name">{hit.name}</span>
                  <span className="fnos-search-hit-line">L{hit.line}</span>
                </div>
                <div className="fnos-search-hit-preview">{hit.preview}</div>
              </button>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
};
