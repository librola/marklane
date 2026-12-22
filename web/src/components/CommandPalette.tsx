import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Command, X } from 'lucide-react';

export interface PaletteCommand {
  id: string;
  label: string;
  shortcut?: string;
  category: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, commands, onClose }) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        (c.shortcut ?? '').toLowerCase().includes(q),
    );
  }, [commands, query]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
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
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const selectedEl = listRef.current.querySelector<HTMLElement>('.fnos-palette-item.selected');
    selectedEl?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  if (!open) return null;

  const safeIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  return (
    <div className="fnos-modal-backdrop" onClick={onClose}>
      <div className="fnos-palette" onClick={(e) => e.stopPropagation()}>
        <div className="fnos-palette-input-row">
          <Command size={15} />
          <input
            type="text"
            autoFocus
            value={query}
            placeholder="输入命令或快捷键（如 分屏、专注、沉浸、导出、主题）…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((prev) =>
                  filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0,
                );
              } else if (e.key === 'Enter' && filtered[safeIndex]) {
                e.preventDefault();
                filtered[safeIndex]!.run();
                onClose();
              }
            }}
          />
          <button type="button" className="fnos-icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="fnos-palette-list" ref={listRef}>
          {filtered.map((cmd, idx) => (
            <button
              type="button"
              key={cmd.id}
              className={`fnos-palette-item ${idx === safeIndex ? 'selected' : ''}`}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => {
                cmd.run();
                onClose();
              }}
            >
              <span className="fnos-palette-cat">{cmd.category}</span>
              <span className="fnos-palette-label">{cmd.label}</span>
              {cmd.shortcut && <kbd className="fnos-kbd">{cmd.shortcut}</kbd>}
            </button>
          ))}
          {filtered.length === 0 && <div className="fnos-empty-box">未找到匹配的命令</div>}
        </div>
      </div>
    </div>
  );
};
