import React, { useEffect, useState } from 'react';
import { Code, FileDown, FileText, Printer, X } from 'lucide-react';
import {
  exportMarkdownFile,
  exportStandaloneHtml,
  exportWordDocx,
  type ExportSyntaxOptions,
  type HtmlExportTheme,
} from '../editor/exportDocument';

export interface ExportModalProps {
  open: boolean;
  markdown: string;
  docTitle: string;
  docPath?: string | null;
  currentTheme: HtmlExportTheme;
  isPlainText?: boolean;
  syntaxOpts?: ExportSyntaxOptions;
  onClose: () => void;
  onToast: (msg: string) => void;
}

/**
 * Clean Typora-style export dialog supporting PDF, standalone HTML (with KaTeX & inlined NAS images),
 * Word (.docx), and Markdown / plain-text copy.
 */
export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  markdown,
  docTitle,
  docPath,
  currentTheme,
  isPlainText = false,
  syntaxOpts,
  onClose,
  onToast,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [htmlTheme, setHtmlTheme] = useState<'follow' | 'light'>('light');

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

  const runAction = async (id: string, task: () => Promise<void> | void, doneMsg?: string) => {
    setBusyId(id);
    try {
      await task();
      if (doneMsg) onToast(doneMsg);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导出失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fnos-modal-backdrop" onClick={onClose}>
      <div className="fnos-modal fnos-export-modal" onClick={(e) => e.stopPropagation()}>
        <div className="fnos-modal-header">
          <div>
            <h3>导出文档</h3>
            <span className="fnos-modal-subtitle">{docTitle}</span>
          </div>
          <button type="button" className="fnos-icon-btn" onClick={onClose} title="关闭 (Esc)">
            <X size={16} />
          </button>
        </div>

        <div className="fnos-export-list">
          <button
            type="button"
            className="fnos-export-row"
            disabled={busyId !== null}
            onClick={() => {
              onClose();
              window.setTimeout(() => window.print(), 160);
            }}
          >
            <span className="fnos-export-row-icon">
              <Printer size={18} />
            </span>
            <span className="fnos-export-row-body">
              <strong>PDF</strong>
              <small>
                {isPlainText
                  ? '完整纯文本打印 / 另存为 PDF'
                  : '干净排版打印 / 另存为 PDF，完整保留公式、表格与流程图'}
              </small>
            </span>
            <span className="fnos-export-row-ext">.pdf</span>
          </button>

          {!isPlainText && (
            <>
              <button
                type="button"
                className="fnos-export-row"
                disabled={busyId !== null}
                onClick={() =>
                  void runAction(
                    'html',
                    () =>
                      exportStandaloneHtml(
                        markdown,
                        docTitle,
                        htmlTheme === 'follow' ? currentTheme : 'light',
                        docPath,
                        syntaxOpts,
                      ),
                    '已导出独立 HTML 文件',
                  )
                }
              >
                <span className="fnos-export-row-icon">
                  <Code size={18} />
                </span>
                <span className="fnos-export-row-body">
                  <strong>{busyId === 'html' ? '正在生成 HTML…' : 'HTML'}</strong>
                  <small>内嵌样式、本地图片与 KaTeX 公式，浏览器离线打开即看</small>
                </span>
                <span className="fnos-export-row-ext">.html</span>
              </button>

              <button
                type="button"
                className="fnos-export-row"
                disabled={busyId !== null}
                onClick={() =>
                  void runAction(
                    'docx',
                    () => exportWordDocx(markdown, docTitle),
                    '已导出 Word (.docx) 文档',
                  )
                }
              >
                <span className="fnos-export-row-icon">
                  <FileText size={18} />
                </span>
                <span className="fnos-export-row-body">
                  <strong>{busyId === 'docx' ? '正在生成 Word…' : 'Word (.docx)'}</strong>
                  <small>纯本地生成标准 Word 文档，保留标题、多级列表、超链接、代码块与表格</small>
                </span>
                <span className="fnos-export-row-ext">.docx</span>
              </button>
            </>
          )}

          <button
            type="button"
            className="fnos-export-row"
            disabled={busyId !== null}
            onClick={() =>
              void runAction(
                'md',
                () => exportMarkdownFile(markdown, docTitle, isPlainText),
                isPlainText ? '已下载纯文本副本' : '已下载 Markdown 源文件',
              )
            }
          >
            <span className="fnos-export-row-icon">
              <FileDown size={18} />
            </span>
            <span className="fnos-export-row-body">
              <strong>{isPlainText ? '纯文本副本' : 'Markdown 副本'}</strong>
              <small>
                {isPlainText
                  ? '下载当前完整纯文本内容（UTF-8）'
                  : '下载当前完整 Markdown 文本（UTF-8）'}
              </small>
            </span>
            <span className="fnos-export-row-ext">{isPlainText ? '.txt' : '.md'}</span>
          </button>
        </div>

        {!isPlainText && (
          <div className="fnos-export-footer">
            <span className="fnos-export-opt-label">HTML 导出外观：</span>
            <div className="fnos-export-opt-pills">
              <button
                type="button"
                className={htmlTheme === 'light' ? 'active' : ''}
                onClick={() => setHtmlTheme('light')}
              >
                浅色文档（推荐）
              </button>
              <button
                type="button"
                className={htmlTheme === 'follow' ? 'active' : ''}
                onClick={() => setHtmlTheme('follow')}
              >
                跟随当前主题
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
