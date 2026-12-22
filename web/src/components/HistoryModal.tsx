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
  const [selectedContent, setSelectedContent] = useState<string>('');
  const [loading, setLoading] = useState(false);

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
        setSelectedContent('');
      }
    } catch {
      onToast('读取本地时光机失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && filePath) {
      void loadList();
    }
  }, [open, filePath]);

  useEffect(() => {
    if (!open || !filePath || !selectedId) return;
    let active = true;
    api
      .getHistoryContent(filePath, selectedId)
      .then((res) => {
        if (active) setSelectedContent(res.content);
      })
      .catch(() => {
        if (active) setSelectedContent('');
      });
    return () => {
      active = false;
    };
  }, [open, filePath, selectedId]);

  const diffs = useMemo(() => {
    if (!selectedId) return [];
    const dmp = new DiffMatchPatch();
    const raw = dmp.diff_main(selectedContent, currentContent);
    dmp.diff_cleanupSemantic(raw);
    return raw;
  }, [selectedId, selectedContent, currentContent]);

  if (!open) return null;

  const handleManualSnapshot = async () => {
    if (!filePath) return;
    try {
      await api.createSnapshot(filePath, currentContent, 'manual');
      onToast('已创建手动历史快照');
      await loadList();
    } catch {
      onToast('创建快照失败');
    }
  };

  const handleRestore = async () => {
    if (!selectedId || !filePath) return;
    // Safely back up current buffer before restoring older snapshot
    await api.createSnapshot(filePath, currentContent, 'pre-restore').catch(() => undefined);
    await onRestore(selectedContent);
    onClose();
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
            <button type="button" className="fnos-mini-btn" onClick={handleManualSnapshot}>
              <Save size={13} /> 记录当前快照
            </button>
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
                <button type="button" className="fnos-mini-btn primary" onClick={handleRestore}>
                  <RotateCcw size={13} /> 恢复此快照
                </button>
              )}
            </div>
            <pre className="fnos-diff-body">
              {diffs.map(([op, text], idx) => (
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
