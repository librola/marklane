import React, { useMemo, useState } from 'react';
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

  if (!open) return null;

  return (
    <div className="fnos-modal-backdrop" onClick={onClose}>
      <div className="fnos-palette" onClick={(e) => e.stopPropagation()}>
        <div className="fnos-palette-input-row">
          <Command size={15} />
          <input
            type="text"
            autoFocus
            value={query}
            placeholder="输入命令或快捷键（如 分屏、排版、沉浸、导出、主题）…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && filtered[0]) {
                filtered[0].run();
                onClose();
              }
            }}
          />
          <button type="button" className="fnos-icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="fnos-palette-list">
          {filtered.map((cmd) => (
            <button
              type="button"
              key={cmd.id}
              className="fnos-palette-item"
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
