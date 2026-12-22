import React, { useEffect } from 'react';
import { AlertTriangle, RefreshCw, Save, X } from 'lucide-react';
import type { ConflictPayload } from '../api/client';

export interface ConflictModalProps {
  conflict: ConflictPayload | null;
  docName?: string;
  localContent: string;
  busy?: boolean;
  onReloadDisk: () => void;
  onForceOverwrite: () => void;
  onClose: () => void;
}

export const ConflictModal: React.FC<ConflictModalProps> = ({
  conflict,
  docName,
  localContent,
  busy = false,
  onReloadDisk,
  onForceOverwrite,
  onClose,
}) => {
  useEffect(() => {
    if (!conflict) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [conflict, busy, onClose]);

  if (!conflict) return null;

  return (
    <div className="fnos-modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="fnos-modal large" onClick={(e) => e.stopPropagation()}>
        <div className="fnos-modal-header">
          <div className="fnos-modal-title warning">
            <AlertTriangle size={17} />
            <span>
              检测到 NAS 外部并发修改{docName ? `（${docName}）` : ''}，已阻止静默覆盖
            </span>
          </div>
          <button type="button" className="fnos-icon-btn" disabled={busy} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <p className="fnos-conflict-desc">
          磁盘上的原文件在你编辑期间已被其他设备（如 SMB 挂载或另一标签页）修改。请先核对两侧内容再决定如何处理：
        </p>

        <div className="fnos-conflict-compare">
          <div>
            <h4>你的当前草稿（{localContent.length} 字符）</h4>
            <pre>{localContent}</pre>
          </div>
          <div>
            <h4>磁盘最新版本（{conflict.diskContent.length} 字符）</h4>
            <pre>{conflict.diskContent}</pre>
          </div>
        </div>

        <div className="fnos-modal-footer">
          <button type="button" className="fnos-btn" disabled={busy} onClick={onClose}>
            稍后处理
          </button>
          <button type="button" className="fnos-btn" disabled={busy} onClick={onReloadDisk}>
            <RefreshCw size={14} /> 放弃草稿并加载磁盘最新
          </button>
          <button
            type="button"
            className="fnos-btn danger"
            disabled={busy}
            onClick={onForceOverwrite}
          >
            <Save size={14} /> {busy ? '正在覆盖…' : '以我的草稿覆盖磁盘（≤4 MiB 自动留存时光机）'}
          </button>
        </div>
      </div>
    </div>
  );
};
