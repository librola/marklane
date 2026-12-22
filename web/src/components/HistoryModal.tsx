import React, { useEffect, useMemo, useState } from 'react';
import DiffMatchPatch from 'diff-match-patch';
import { History, RotateCcw, Save, X } from 'lucide-react';
import { api, type HistorySnapshotMeta } from '../api/client';

export interface HistoryModalProps {
  open: boolean;
  filePath: string | null;
  currentContent: string;
  writable: boolean;
  onRestore: (content: string) => Promise<void>;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const REASON_LABEL: Record<HistorySnapshotMeta['reason'], string> = {
  initial: '首次打开基线',
  auto: '自动保存快照',
  manual: '手动里程碑',
  'pre-restore': '恢复前备份',
};

const MAX_DIFF_CHARS = 180_000;

export const HistoryModal: React.FC<HistoryModalProps> = ({
  open,
  filePath,
  currentContent,
  writable,
  onRestore,
  onClose,
  onToast,
}) => {
  const [snapshots, setSnapshots] = useState<HistorySnapshotMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadedSnap, setLoadedSnap] = useState<{
    id: string;
    filePath: string;
    content: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const loadList = async () => {
    if (!filePath) return;
    setLoading(true);
    try {
      const res = await api.listHistory(filePath);
      setSnapshots(res.snapshots);
      if (res.snapshots[0]) {
        setSelectedId(res.snapshots[0].id);
      } else {
        setSelectedId(null);
        setLoadedSnap(null);
      }
    } catch {
      onToast('读取本地时光机失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) {
      setLoadedSnap(null);
      setContentError(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    setLoadedSnap(null);
    setContentError(null);
    setSelectedId(null);
    if (open && filePath) {
      void loadList();
    }
  }, [open, filePath]);

  useEffect(() => {
    if (!open || !filePath || !selectedId) return;
    let active = true;
    setContentLoading(true);
    setContentError(null);
    api
      .getHistoryContent(filePath, selectedId)
      .then((res) => {
        if (!active) return;
        setLoadedSnap({ id: selectedId, filePath, content: res.content });
      })
      .catch((err) => {
        if (!active) return;
        setLoadedSnap(null);
        setContentError(err instanceof Error ? err.message : '读取快照正文失败');
      })
      .finally(() => {
        if (active) setContentLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, filePath, selectedId]);

  const isSelectedLoaded =
    Boolean(selectedId && filePath && loadedSnap) &&
    loadedSnap!.id === selectedId &&
    loadedSnap!.filePath === filePath &&
    !contentLoading &&
    !contentError;

  const isDiffTooLarge =
    isSelectedLoaded && loadedSnap!.content.length + currentContent.length > MAX_DIFF_CHARS;

  const diffs = useMemo(() => {
    if (!isSelectedLoaded || isDiffTooLarge || !loadedSnap) return [];
    const dmp = new DiffMatchPatch();
    const raw = dmp.diff_main(loadedSnap.content, currentContent);
    dmp.diff_cleanupSemantic(raw);
    return raw;
  }, [isSelectedLoaded, isDiffTooLarge, loadedSnap, currentContent]);

  if (!open) return null;

  const handleManualSnapshot = async () => {
    if (!filePath || !writable) return;
    try {
      await api.createSnapshot(filePath, currentContent, 'manual');
      onToast('已创建手动历史快照');
      await loadList();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '创建快照失败');
    }
  };

  const handleRestore = async () => {
    if (!isSelectedLoaded || !loadedSnap || !filePath || restoring) return;
    setRestoring(true);
    try {
      await api.createSnapshot(filePath, currentContent, 'pre-restore').catch(() => undefined);
      await onRestore(loadedSnap.content);
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '恢复快照失败');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="fnos-modal-backdrop" onClick={onClose}>
      <div className="fnos-modal large" onClick={(e) => e.stopPropagation()}>
        <div className="fnos-modal-header">
          <div className="fnos-modal-title">
            <History size={16} />
            <span>本地时光机（最多保留 100 份历史快照）</span>
          </div>
          <div className="fnos-modal-header-actions">
            {writable && (
              <button
                type="button"
                className="fnos-mini-btn"
                disabled={!filePath}
                onClick={handleManualSnapshot}
              >
                <Save size={13} /> 记录当前快照
              </button>
            )}
            <button type="button" className="fnos-icon-btn" onClick={onClose} aria-label="关闭">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="fnos-history-layout">
          <div className="fnos-history-list">
            {loading && <div className="fnos-muted">加载中…</div>}
            {!loading && snapshots.length === 0 && (
              <div className="fnos-muted">暂无历史记录，保存文档后会自动生成快照。</div>
            )}
            {snapshots.map((snap) => (
              <button
                type="button"
                key={snap.id}
                className={`fnos-history-item ${snap.id === selectedId ? 'active' : ''}`}
                onClick={() => setSelectedId(snap.id)}
              >
                <div className="fnos-history-item-top">
                  <span className="fnos-history-reason">{REASON_LABEL[snap.reason]}</span>
                  <span className="fnos-history-time">
                    {new Date(snap.createdAt).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div className="fnos-history-summary">{snap.summary}</div>
                <div className="fnos-history-meta">
                  {snap.lineCount} 行 · {(snap.byteLength / 1024).toFixed(1)} KB
                </div>
              </button>
            ))}
          </div>

          <div className="fnos-history-diff-pane">
            <div className="fnos-diff-legend">
              <span>对比视图（历史快照 → 当前内容）</span>
              <span className="legend-del">红色：历史旧内容</span>
              <span className="legend-ins">绿色：当前新增内容</span>
              {writable && selectedId && (
                <button
                  type="button"
                  className="fnos-mini-btn primary"
                  disabled={!isSelectedLoaded || restoring}
                  onClick={handleRestore}
                >
                  <RotateCcw size={13} /> {restoring ? '恢复中…' : '恢复此快照'}
                </button>
              )}
            </div>
            <pre className="fnos-diff-body">
              {contentLoading && <span className="fnos-muted">正在加载快照正文…</span>}
              {!contentLoading && contentError && (
                <span className="fnos-muted">加载失败：{contentError}</span>
              )}
              {isSelectedLoaded && isDiffTooLarge && loadedSnap && (
                <>
                  <div className="fnos-muted" style={{ marginBottom: 8 }}>
                    （文档体积较大，已跳过逐字差异高亮，直接展示历史快照全文）
                  </div>
                  {loadedSnap.content}
                </>
              )}
              {isSelectedLoaded &&
                !isDiffTooLarge &&
                diffs.map(([op, text], idx) => (
                  <span
                    key={idx}
                    className={op === -1 ? 'diff-del' : op === 1 ? 'diff-ins' : 'diff-eq'}
                  >
                    {text}
                  </span>
                ))}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
