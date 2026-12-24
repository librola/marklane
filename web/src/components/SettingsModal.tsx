import React, { useEffect, useState } from 'react';
import {
  FileCode2,
  Image as ImageIcon,
  Palette,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  DEFAULT_PREFERENCES,
  buildIndentationPreview,
  type BulletListMarker,
  type EditorPreferences,
  type FrontmatterType,
  type ImageInsertMode,
  type OrderListDelimiter,
  type PaperWidth,
  type ThemeId,
} from '../editor/preferences';

export type SettingsSectionId = 'general' | 'editor' | 'markdown' | 'image';

export interface SettingsModalProps {
  open: boolean;
  initialSection?: SettingsSectionId;
  prefs: EditorPreferences;
  onChange: (patch: Partial<EditorPreferences>) => void;
  onReset: () => void;
  onClose: () => void;
}

const SECTIONS: Array<{ id: SettingsSectionId; label: string; icon: React.ReactNode }> = [
  { id: 'general', label: '通用与外观', icon: <Palette size={15} /> },
  { id: 'editor', label: '编辑器', icon: <SlidersHorizontal size={15} /> },
  { id: 'markdown', label: 'Markdown 与缩进', icon: <FileCode2 size={15} /> },
  { id: 'image', label: '图像', icon: <ImageIcon size={15} /> },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialSection = 'general',
  prefs,
  onChange,
  onReset,
  onClose,
}) => {
  const [section, setSection] = useState<SettingsSectionId>(initialSection);

  useEffect(() => {
    if (open) {
      setSection(initialSection);
    }
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const indentPreview = buildIndentationPreview(
    prefs.indentWidth,
    prefs.alignListIndentation,
    prefs.bulletListMarker,
    prefs.orderListDelimiter,
  );

  const imagePreviewPath = (() => {
    const file = 'image-20261224.png';
    const prefix = prefs.imageUseDotSlashPrefix ? './' : '';
    const encodePart = (s: string) => (prefs.imageEscapeUrl ? encodeURIComponent(s) : s);
    const baseAbsDir = '/vol1/1000/notes';
    let folderParts: string[] = [];
    let customAbs: string | null = null;

    switch (prefs.imageInsertMode) {
      case 'same-folder':
        folderParts = [];
        break;
      case 'assets-folder':
        folderParts = ['assets'];
        break;
      case 'custom-folder': {
        const raw = (prefs.imageCustomFolder || './images')
          .replace(/\$\{filename\}/g, '示例文档')
          .replace(/\\/g, '/')
          .trim();
        if (raw.startsWith('/')) {
          customAbs = raw.replace(/\/+$/, '');
        } else {
          const cleaned = raw.replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
          folderParts = cleaned ? cleaned.split('/').filter(Boolean) : [];
        }
        break;
      }
      case 'doc-assets':
      default:
        folderParts = ['示例文档.assets'];
        break;
    }

    if (!prefs.imagePreferRelativePath) {
      const absDir = customAbs ?? [baseAbsDir, ...folderParts].join('/');
      const encodedAbs = absDir
        .split('/')
        .map((s) => (s ? encodePart(s) : ''))
        .join('/');
      return `${encodedAbs}/${file}`;
    }
    if (customAbs) {
      return `${customAbs}/${file}`;
    }
    if (folderParts.length === 0) {
      return `${prefix}${file}`;
    }
    return `${prefix}${folderParts.map(encodePart).join('/')}/${file}`;
  })();

  return (
    <div className="fnos-modal-backdrop" onClick={onClose}>
      <div
        className="fnos-modal fnos-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="偏好设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fnos-modal-header">
          <div className="fnos-modal-title">
            <Settings2 size={16} />
            <span>偏好设置</span>
          </div>
          <div className="fnos-modal-header-actions">
            <button
              type="button"
              className="fnos-btn ghost sm"
              onClick={() => {
                if (window.confirm('确认将所有偏好设置恢复为默认值？')) {
                  onReset();
                }
              }}
              title="恢复全部默认设置"
            >
              <RotateCcw size={13} /> 恢复默认
            </button>
            <button type="button" className="fnos-icon-btn" onClick={onClose} aria-label="关闭设置">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="fnos-settings-body">
          <nav className="fnos-settings-nav" aria-label="设置分类">
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`fnos-settings-nav-item ${section === s.id ? 'active' : ''}`}
                onClick={() => setSection(s.id)}
              >
                {s.icon}
                <span>{s.label}</span>
              </button>
            ))}
          </nav>

          <div className="fnos-settings-pane">
            {section === 'general' && (
              <div className="fnos-settings-group">
                <div className="fnos-settings-section-title">外观与主题</div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>界面皮肤</strong>
                    <span>实时切换浅色、护眼羊皮纸与深邃夜黑主题</span>
                  </div>
                  <div className="fnos-segmented">
                    {(
                      [
                        ['light', '浅色'],
                        ['sepia', '护眼'],
                        ['dark', '深色'],
                      ] as Array<[ThemeId, string]>
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={prefs.theme === id ? 'active' : ''}
                        onClick={() => onChange({ theme: id })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>编辑区页面宽度</strong>
                    <span>控制所见即所得与源码的阅读舒适列宽</span>
                  </div>
                  <div className="fnos-segmented">
                    {(
                      [
                        ['compact', '专注'],
                        ['normal', '标准'],
                        ['wide', '宽屏'],
                      ] as Array<[PaperWidth, string]>
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={prefs.paperWidth === id ? 'active' : ''}
                        onClick={() => onChange({ paperWidth: id })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>正文字号</strong>
                    <span>当前 {prefs.fontSize}px（默认 {DEFAULT_PREFERENCES.fontSize}px）</span>
                  </div>
                  <div className="fnos-setting-range">
                    <input
                      type="range"
                      min={13}
                      max={22}
                      step={1}
                      value={prefs.fontSize}
                      onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
                    />
                    <span className="fnos-setting-value">{prefs.fontSize}px</span>
                  </div>
                </div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>正文行高</strong>
                    <span>控制段落与列表的纵向呼吸感（默认 {DEFAULT_PREFERENCES.lineHeight}）</span>
                  </div>
                  <div className="fnos-setting-range">
                    <input
                      type="range"
                      min={1.4}
                      max={2.2}
                      step={0.05}
                      value={prefs.lineHeight}
                      onChange={(e) => onChange({ lineHeight: Number(e.target.value) })}
                    />
                    <span className="fnos-setting-value">{prefs.lineHeight.toFixed(2)}</span>
                  </div>
                </div>

                <div className="fnos-settings-section-title">阅读保护、保存与新建默认项</div>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.readOnlyMode}
                    onChange={(e) => onChange({ readOnlyMode: e.target.checked })}
                  />
                  <div>
                    <strong>只读模式（仅看效果，防止误触修改）</strong>
                    <span>
                      锁定编辑、粘贴与拖拽修改，且点击正文/公式/图表不展开原始语法；仍支持选中复制、点击链接与查找（快捷键 Ctrl+Shift+L）
                    </span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.autoSave}
                    onChange={(e) => onChange({ autoSave: e.target.checked })}
                  />
                  <div>
                    <strong>启用自动保存</strong>
                    <span>默认关闭；开启后在编辑停顿后自动原子写盘并留存本地时光机快照</span>
                  </div>
                </label>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>自动保存防抖延迟</strong>
                    <span>停止输入后等待写入磁盘的时长</span>
                  </div>
                  <select
                    className="fnos-setting-select"
                    value={prefs.autoSaveDelayMs}
                    disabled={!prefs.autoSave}
                    onChange={(e) => onChange({ autoSaveDelayMs: Number(e.target.value) })}
                  >
                    <option value={1000}>1 秒（实时）</option>
                    <option value={2500}>2.5 秒（推荐）</option>
                    <option value={5000}>5 秒</option>
                    <option value={10000}>10 秒</option>
                  </select>
                </div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>新建文档默认换行符</strong>
                    <span>已有文档会保持其原始换行符不变</span>
                  </div>
                  <select
                    className="fnos-setting-select"
                    value={prefs.defaultLineEnding}
                    onChange={(e) =>
                      onChange({ defaultLineEnding: e.target.value === 'CRLF' ? 'CRLF' : 'LF' })
                    }
                  >
                    <option value="LF">LF (\n · Linux / macOS)</option>
                    <option value="CRLF">CRLF (\r\n · Windows)</option>
                  </select>
                </div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>新建文件默认扩展名</strong>
                    <span>侧栏新建文档时默认预填的文件后缀</span>
                  </div>
                  <div className="fnos-segmented">
                    <button
                      type="button"
                      className={prefs.defaultFileExtension === '.md' ? 'active' : ''}
                      onClick={() => onChange({ defaultFileExtension: '.md' })}
                    >
                      .md
                    </button>
                    <button
                      type="button"
                      className={prefs.defaultFileExtension === '.txt' ? 'active' : ''}
                      onClick={() => onChange({ defaultFileExtension: '.txt' })}
                    >
                      .txt
                    </button>
                  </div>
                </div>
              </div>
            )}

            {section === 'editor' && (
              <div className="fnos-settings-group">
                <div className="fnos-settings-section-title">编辑交互（MarkText 完整项）</div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>制表符宽度（Tab Size）</strong>
                    <span>影响代码块与源码模式按下 Tab 时的空格缩进宽度</span>
                  </div>
                  <div className="fnos-segmented">
                    <button
                      type="button"
                      className={prefs.tabSize === 2 ? 'active' : ''}
                      onClick={() => onChange({ tabSize: 2 })}
                    >
                      2 空格
                    </button>
                    <button
                      type="button"
                      className={prefs.tabSize === 4 ? 'active' : ''}
                      onClick={() => onChange({ tabSize: 4 })}
                    >
                      4 空格
                    </button>
                  </div>
                </div>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.codeBlockLineNumbers}
                    onChange={(e) => onChange({ codeBlockLineNumbers: e.target.checked })}
                  />
                  <div>
                    <strong>代码块显示行号</strong>
                    <span>在所见即所得围栏代码块左侧展示行号</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.autoPairBracket}
                    onChange={(e) => onChange({ autoPairBracket: e.target.checked })}
                  />
                  <div>
                    <strong>自动补全括号</strong>
                    <span>{'输入 (、[、{ 时自动补全右括号'}</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.autoPairMarkdownSyntax}
                    onChange={(e) => onChange({ autoPairMarkdownSyntax: e.target.checked })}
                  />
                  <div>
                    <strong>自动补全 Markdown 语法符号</strong>
                    <span>输入 `*`、`_`、`` ` ``、`~`、`$` 时自动成对补全</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.autoPairQuote}
                    onChange={(e) => onChange({ autoPairQuote: e.target.checked })}
                  />
                  <div>
                    <strong>自动补全引号</strong>
                    <span>输入单引号或双引号时自动配对闭合</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.autoMoveCheckedToEnd}
                    onChange={(e) => onChange({ autoMoveCheckedToEnd: e.target.checked })}
                  />
                  <div>
                    <strong>任务项勾选后自动移至列表末尾</strong>
                    <span>勾选 `- [x]` 待办事项后自动沉底，保持未完成事项在上方</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.hideQuickInsertHint}
                    onChange={(e) => onChange({ hideQuickInsertHint: e.target.checked })}
                  />
                  <div>
                    <strong>隐藏空行「输入 / 插入段落」提示</strong>
                    <span>获得更纯粹无干扰的纸面写作视觉</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.spellcheckEnabled}
                    onChange={(e) => onChange({ spellcheckEnabled: e.target.checked })}
                  />
                  <div>
                    <strong>启用浏览器拼写检查</strong>
                    <span>对英文单词标注拼写波浪线提示</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.trimUnnecessaryCodeBlockEmptyLines}
                    onChange={(e) =>
                      onChange({ trimUnnecessaryCodeBlockEmptyLines: e.target.checked })
                    }
                  />
                  <div>
                    <strong>解析与粘贴代码块时自动清理首尾空行</strong>
                    <span>打开文档或粘贴代码时移除围栏代码块首尾多余空行</span>
                  </div>
                </label>
              </div>
            )}

            {section === 'markdown' && (
              <div className="fnos-settings-group">
                <div className="fnos-settings-section-title">非 .md 文件渲染策略</div>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.renderNonMdAsMarkdown}
                    onChange={(e) => onChange({ renderNonMdAsMarkdown: e.target.checked })}
                  />
                  <div>
                    <strong>对 .txt 等非 .md 文件默认启用 Markdown 渲染</strong>
                    <span>
                      默认关闭（以 Markdown 同款纸张样式纯净展示纯文本，不解析语法）；开启后非 .md 文件默认按 Markdown 渲染，单篇文档仍可在顶栏随时切换
                    </span>
                  </div>
                </label>

                <div className="fnos-settings-section-title">列表缩进与实时预览</div>

                <div className="fnos-indent-card">
                  <div className="fnos-indent-controls">
                    <div className="fnos-setting-label">
                      <strong>默认缩进</strong>
                      <span>控制多级嵌套列表与引用在 Markdown 源码中的空格缩进宽度</span>
                    </div>
                    <div className="fnos-indent-control-row">
                      <select
                        className="fnos-setting-select"
                        value={prefs.indentWidth}
                        onChange={(e) =>
                          onChange({
                            indentWidth: Number(e.target.value) as 1 | 2 | 3 | 4,
                          })
                        }
                      >
                        <option value={1}>1 个空格</option>
                        <option value={2}>2 个空格（推荐）</option>
                        <option value={3}>3 个空格</option>
                        <option value={4}>4 个空格</option>
                      </select>
                      <label className="fnos-inline-check">
                        <input
                          type="checkbox"
                          checked={prefs.alignListIndentation}
                          onChange={(e) =>
                            onChange({ alignListIndentation: e.target.checked })
                          }
                        />
                        <span>对齐缩进</span>
                      </label>
                    </div>
                  </div>
                  <pre className="fnos-indent-preview">{indentPreview}</pre>
                </div>

                <div className="fnos-settings-section-title">Markdown 语法偏好</div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>无序列表标记符</strong>
                    <span>新建或转换无序列表时优先使用的符号</span>
                  </div>
                  <div className="fnos-segmented">
                    {(['-', '*', '+'] as BulletListMarker[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={prefs.bulletListMarker === m ? 'active' : ''}
                        onClick={() => onChange({ bulletListMarker: m })}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>有序列表分隔符</strong>
                    <span>例如 `1.` 或 `1)`</span>
                  </div>
                  <div className="fnos-segmented">
                    {(['.', ')'] as OrderListDelimiter[]).map((d) => (
                      <button
                        key={d}
                        type="button"
                        className={prefs.orderListDelimiter === d ? 'active' : ''}
                        onClick={() => onChange({ orderListDelimiter: d })}
                      >
                        1{d}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="fnos-setting-row">
                  <div className="fnos-setting-label">
                    <strong>Front Matter 元数据格式</strong>
                    <span>插入文档头部元数据时的语法风格</span>
                  </div>
                  <select
                    className="fnos-setting-select"
                    value={prefs.frontmatterType}
                    onChange={(e) =>
                      onChange({ frontmatterType: e.target.value as FrontmatterType })
                    }
                  >
                    <option value="-">YAML (---)</option>
                    <option value="+">TOML (+++)</option>
                    <option value=";">JSON (;;;)</option>
                    <option value="{">{'JSON ({ ... })'}</option>
                  </select>
                </div>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.preferLooseListItem}
                    onChange={(e) => onChange({ preferLooseListItem: e.target.checked })}
                  />
                  <div>
                    <strong>偏好宽松列表项（Loose List）</strong>
                    <span>列表项之间保留空行，适合每项包含多段内容的写作</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.math}
                    onChange={(e) => onChange({ math: e.target.checked })}
                  />
                  <div>
                    <strong>启用 KaTeX 数学公式（$...$ 与 $$...$$）</strong>
                    <span>支持行内公式与块级 LaTeX 公式实时渲染</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.superSubScript}
                    onChange={(e) => onChange({ superSubScript: e.target.checked })}
                  />
                  <div>
                    <strong>启用上下标语法（^上标^ 与 ~下标~）</strong>
                    <span>例如 H~2~O 与 X^2^</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.footnote}
                    onChange={(e) => onChange({ footnote: e.target.checked })}
                  />
                  <div>
                    <strong>启用脚注语法（[^1]）</strong>
                    <span>支持文档底部学术脚注与跳转</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.disableHtml}
                    onChange={(e) => onChange({ disableHtml: e.target.checked })}
                  />
                  <div>
                    <strong>禁用内联 HTML 渲染</strong>
                    <span>将文档内的原始 HTML 标签按纯文本显示，提升防干扰安全性</span>
                  </div>
                </label>
              </div>
            )}

            {section === 'image' && (
              <div className="fnos-settings-group">
                <div className="fnos-settings-section-title">插入图片时的保存策略</div>

                <div className="fnos-setting-row vertical">
                  <div className="fnos-setting-label">
                    <strong>粘贴或拖拽图片时…</strong>
                    <span>严格保存在飞牛已授权的可写目录内，与 Typora / MarkText 习惯一致</span>
                  </div>
                  <select
                    className="fnos-setting-select wide"
                    value={prefs.imageInsertMode}
                    onChange={(e) =>
                      onChange({ imageInsertMode: e.target.value as ImageInsertMode })
                    }
                  >
                    <option value="same-folder">复制图片到当前文件夹 (./)</option>
                    <option value="assets-folder">复制图片到 ./assets 文件夹</option>
                    <option value="doc-assets">
                      复制图片到 ./{'${filename}'}.assets 文件夹（推荐）
                    </option>
                    <option value="custom-folder">复制到指定路径</option>
                  </select>
                </div>

                {prefs.imageInsertMode === 'custom-folder' && (
                  <div className="fnos-setting-row vertical">
                    <div className="fnos-setting-label">
                      <strong>指定保存路径</strong>
                      <span>
                        支持相对路径与变量 <code>{'${filename}'}</code>（例如{' '}
                        <code>./images</code> 或 <code>./img/{'${filename}'}</code>），也支持已授权的绝对路径
                      </span>
                    </div>
                    <input
                      type="text"
                      className="fnos-setting-input"
                      value={prefs.imageCustomFolder}
                      placeholder="./images 或 ./${filename}.images"
                      onChange={(e) => onChange({ imageCustomFolder: e.target.value })}
                    />
                  </div>
                )}

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.imageApplyToPasted}
                    onChange={(e) => onChange({ imageApplyToPasted: e.target.checked })}
                  />
                  <div>
                    <strong>对剪贴板粘贴的图片应用上述规则</strong>
                    <span>截图或复制图片后 Ctrl+V 自动保存到目标目录并插入 Markdown 链接</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.imageApplyToDropped}
                    onChange={(e) => onChange({ imageApplyToDropped: e.target.checked })}
                  />
                  <div>
                    <strong>对拖入编辑器的本地图片应用上述规则</strong>
                    <span>从桌面拖入图片文件时自动落盘到目标目录</span>
                  </div>
                </label>

                <div className="fnos-settings-section-title">图片语法偏好</div>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.imagePreferRelativePath}
                    onChange={(e) => onChange({ imagePreferRelativePath: e.target.checked })}
                  />
                  <div>
                    <strong>优先使用相对路径</strong>
                    <span>迁移笔记本或在其他设备打开 Markdown 时图片路径不会失效</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.imageUseDotSlashPrefix}
                    disabled={!prefs.imagePreferRelativePath}
                    onChange={(e) => onChange({ imageUseDotSlashPrefix: e.target.checked })}
                  />
                  <div>
                    <strong>为相对路径添加 ./ 前缀</strong>
                    <span>例如 `./assets/image.png` 而非 `assets/image.png`</span>
                  </div>
                </label>

                <label className="fnos-setting-toggle">
                  <input
                    type="checkbox"
                    checked={prefs.imageEscapeUrl}
                    onChange={(e) => onChange({ imageEscapeUrl: e.target.checked })}
                  />
                  <div>
                    <strong>插入时自动转义图片 URL</strong>
                    <span>对中文目录名及特殊字符进行百分号转义，兼容更多静态站点生成器</span>
                  </div>
                </label>

                <div className="fnos-image-preview-box">
                  <span className="fnos-image-preview-label">插入语法预览：</span>
                  <code>{`![image](${imagePreviewPath})`}</code>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
