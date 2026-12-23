import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Replace, ReplaceAll, X } from 'lucide-react';

export interface FindReplaceState {
  open: boolean;
  showReplace: boolean;
  query: string;
  replacement: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  isRegexp: boolean;
}

export interface FindReplaceBarProps {
  state: FindReplaceState;
  focusSeq: number;
  matchCount: number;
  activeIndex: number; // 0-based, or -1 if none
  editable: boolean;
  onChange: (patch: Partial<FindReplaceState>) => void;
  onFindNext: () => void;
  onFindPrev: () => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

export const FindReplaceBar: React.FC<FindReplaceBarProps> = ({
  state,
  focusSeq,
  matchCount,
  activeIndex,
  editable,
  onChange,
  onFindNext,
  onFindPrev,
  onReplaceOne,
  onReplaceAll,
  onClose,
}) => {
  const findInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (state.open) {
      requestAnimationFrame(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      });
    }
  }, [state.open, state.showReplace, focusSeq]);

  useEffect(() => {
    if (!state.open) return;
    const onWinKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onWinKey, true);
    return () => window.removeEventListener('keydown', onWinKey, true);
  }, [state.open, onClose]);

  if (!state.open) return null;

  const counterText = !state.query
    ? ''
    : matchCount === 0
      ? '0 / 0'
      : `${Math.max(1, activeIndex + 1)} / ${matchCount}`;

  return (
    <div
      className="fnos-find-bar"
      role="search"
      aria-label="文档内查找与替换"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="fnos-find-row">
        <input
          ref={findInputRef}
          type="text"
          className="fnos-find-input"
          placeholder="在当前文档中查找…"
          value={state.query}
          onChange={(e) => onChange({ query: e.target.value })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onFindPrev();
              else onFindNext();
            }
          }}
        />
        <span className={`fnos-find-count ${state.query && matchCount === 0 ? 'empty' : ''}`}>
          {counterText}
        </span>
        <button
          type="button"
          className={`fnos-find-flag ${state.caseSensitive ? 'active' : ''}`}
          onClick={() => onChange({ caseSensitive: !state.caseSensitive })}
          title="区分大小写"
        >
          Aa
        </button>
        <button
          type="button"
          className={`fnos-find-flag ${state.wholeWord ? 'active' : ''}`}
          onClick={() => onChange({ wholeWord: !state.wholeWord })}
          title="全词匹配"
        >
          ab
        </button>
        <button
          type="button"
          className={`fnos-find-flag ${state.isRegexp ? 'active' : ''}`}
          onClick={() => onChange({ isRegexp: !state.isRegexp })}
          title="正则表达式"
        >
          .*
        </button>
        <button
          type="button"
          className="fnos-icon-btn sm"
          onClick={onFindPrev}
          disabled={matchCount === 0}
          title="上一个 (Shift+Enter)"
        >
          <ChevronUp size={14} />
        </button>
        <button
          type="button"
          className="fnos-icon-btn sm"
          onClick={onFindNext}
          disabled={matchCount === 0}
          title="下一个 (Enter)"
        >
          <ChevronDown size={14} />
        </button>
        {editable && (
          <button
            type="button"
            className={`fnos-find-flag ${state.showReplace ? 'active' : ''}`}
            onClick={() => onChange({ showReplace: !state.showReplace })}
            title="展开/收起替换"
          >
            替换
          </button>
        )}
        <button
          type="button"
          className="fnos-icon-btn sm"
          onClick={onClose}
          title="关闭 (Esc)"
          aria-label="关闭查找栏"
        >
          <X size={14} />
        </button>
      </div>

      {state.showReplace && editable && (
        <div className="fnos-find-row">
          <input
            type="text"
            className="fnos-find-input"
            placeholder="替换为…"
            value={state.replacement}
            onChange={(e) => onChange({ replacement: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                onReplaceOne();
              }
            }}
          />
          <button
            type="button"
            className="fnos-btn ghost sm"
            onClick={onReplaceOne}
            disabled={matchCount === 0}
            title="替换当前匹配"
          >
            <Replace size={13} /> 替换
          </button>
          <button
            type="button"
            className="fnos-btn ghost sm"
            onClick={onReplaceAll}
            disabled={matchCount === 0}
            title="全部替换"
          >
            <ReplaceAll size={13} /> 全部
          </button>
        </div>
      )}
    </div>
  );
};
