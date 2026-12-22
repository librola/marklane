import React, { useMemo, useState } from 'react';
import { Copy, Download, FileCode, FileText, Printer, Sparkles, X } from 'lucide-react';
import {
  buildPublishHtml,
  copyRichHtmlToClipboard,
  exportStandaloneHtml,
  exportWordDocx,
  printCleanPdf,
  renderQuoteCardPng,
  type PublishTarget,
} from '../editor/exportPublish';

export interface PublishModalProps {
  open: boolean;
  markdown: string;
  docTitle: string;
  initialQuoteText?: string;
  onFormatChinese: () => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export const PublishModal: React.FC<PublishModalProps> = ({
  open,
  markdown,
  docTitle,
  initialQuoteText,
  onFormatChinese,
  onClose,
  onToast,
}) => {
  const [tab, setTab] = useState<'publish' | 'export' | 'quote'>(
    initialQuoteText ? 'quote' : 'publish',
  );
  const [target, setTarget] = useState<PublishTarget>('wechat');
  const [quoteText, setQuoteText] = useState(
    initialQuoteText ||
      markdown
        .replace(/^---[\s\S]*?---\n/, '')
        .replace(/[#>*_`]/g, '')
        .trim()
        .slice(0, 140),
  );
  const [quoteTheme, setQuoteTheme] = useState<'light' | 'sepia' | 'dark'>('light');
  const [exportingDocx, setExportingDocx] = useState(false);

  const preview = useMemo(() => buildPublishHtml(markdown, target), [markdown, target]);
  const quoteDataUrl = useMemo(() => {
    if (!open || tab !== 'quote') return '';
    return renderQuoteCardPng(quoteText || '在这里输入你想分享的金句…', docTitle, quoteTheme);
  }, [open, tab, quoteText, docTitle, quoteTheme]);

  if (!open) return null;

  const handleCopyRich = async () => {
    try {
      await copyRichHtmlToClipboard(preview.html, markdown);
      const labels: Record<PublishTarget, string> = {
        wechat: `已复制公众号排版${preview.footnotesCount > 0 ? `（含 ${preview.footnotesCount} 条外链脚注）` : ''}`,
        zhihu: '已复制知乎富文本排版',
        juejin: '已复制掘金富文本排版',
      };
      onToast(labels[target]);
    } catch {
      onToast('复制失败，请检查浏览器剪贴板权限');
    }
  };

  const handleExportDocx = async () => {
    setExportingDocx(true);
    try {
      await exportWordDocx(markdown, docTitle);
      onToast('已导出 Word (.docx) 文档');
    } catch {
      onToast('导出 Word 失败');
    } finally {
      setExportingDocx(false);
    }
  };

  const handleDownloadQuote = () => {
    if (!quoteDataUrl) return;
    const a = document.createElement('a');
    a.href = quoteDataUrl;
    a.download = `${docTitle.replace(/\.[^.]+$/, '')}-金句卡片.png`;
    a.click();
    onToast('已保存 2× 高清金句卡片 PNG');
  };

  return (
    <div className="fnos-modal-backdrop" onClick={onClose}>
      <div className="fnos-modal large" onClick={(e) => e.stopPropagation()}>
        <div className="fnos-modal-header">
          <div className="fnos-modal-tabs">
            <button
              type="button"
              className={tab === 'publish' ? 'active' : ''}
              onClick={() => setTab('publish')}
            >
              一稿多发
            </button>
            <button
              type="button"
              className={tab === 'export' ? 'active' : ''}
              onClick={() => setTab('export')}
            >
              导出文件
            </button>
            <button
              type="button"
              className={tab === 'quote' ? 'active' : ''}
              onClick={() => setTab('quote')}
            >
              金句卡片
            </button>
          </div>
          <button type="button" className="fnos-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        {tab === 'publish' && (
          <div className="fnos-publish-grid">
            <div className="fnos-publish-controls">
              <div className="fnos-control-group">
                <label>目标平台</label>
                <div className="fnos-segmented">
                  <button
                    type="button"
                    className={target === 'wechat' ? 'active' : ''}
                    onClick={() => setTarget('wechat')}
                  >
                    微信公众号
                  </button>
                  <button
                    type="button"
                    className={target === 'zhihu' ? 'active' : ''}
                    onClick={() => setTarget('zhihu')}
                  >
                    知乎
                  </button>
                  <button
                    type="button"
                    className={target === 'juejin' ? 'active' : ''}
                    onClick={() => setTarget('juejin')}
                  >
                    掘金
                  </button>
                </div>
              </div>

              <p className="fnos-muted">
                {target === 'wechat'
                  ? `公众号模式自动将外部链接转为文末参考脚注（当前识别 ${preview.footnotesCount} 条外链），右侧为 375px 手机阅读实景预览。`
                  : '已内联关键排版样式与代码块样式，可直接粘贴到目标平台编辑器。'}
              </p>

              <div className="fnos-action-stack">
                <button type="button" className="fnos-btn primary" onClick={handleCopyRich}>
                  <Copy size={15} />
                  <span>一键复制富文本排版</span>
                </button>
                <button type="button" className="fnos-btn" onClick={onFormatChinese}>
                  <Sparkles size={15} />
                  <span>整理中文排版（中英空格与标点）</span>
                </button>
              </div>
            </div>

            <div className="fnos-phone-frame">
              <div className="fnos-phone-bar">375px 手机视图预览</div>
              <div
                className="fnos-phone-content"
                dangerouslySetInnerHTML={{ __html: preview.html }}
              />
            </div>
          </div>
        )}

        {tab === 'export' && (
          <div className="fnos-export-grid">
            <div className="fnos-export-card">
              <FileCode size={22} />
              <h4>独立单文件 HTML</h4>
              <p>自包含样式、移动端响应式与打印优化，离线浏览器直接打开。</p>
              <button
                type="button"
                className="fnos-btn primary"
                onClick={() => {
                  exportStandaloneHtml(markdown, docTitle);
                  onToast('已导出独立 HTML 文件');
                }}
              >
                <Download size={14} /> 导出 HTML
              </button>
            </div>

            <div className="fnos-export-card">
              <FileText size={22} />
              <h4>Word 文档 (.docx)</h4>
              <p>无需安装 Office 或 Pandoc，按需加载引擎在本地直接生成 .docx。</p>
              <button
                type="button"
                className="fnos-btn primary"
                disabled={exportingDocx}
                onClick={handleExportDocx}
              >
                <Download size={14} /> {exportingDocx ? '生成中…' : '导出 Word'}
              </button>
            </div>

            <div className="fnos-export-card">
              <Printer size={22} />
              <h4>干净 PDF 打印</h4>
              <p>自动隐藏顶栏与侧栏，仅保留纸页正文输出为矢量 PDF。</p>
              <button
                type="button"
                className="fnos-btn primary"
                onClick={() => {
                  onClose();
                  window.setTimeout(() => printCleanPdf(), 120);
                }}
              >
                <Printer size={14} /> 打印 / 存为 PDF
              </button>
            </div>
          </div>
        )}

        {tab === 'quote' && (
          <div className="fnos-publish-grid">
            <div className="fnos-publish-controls">
              <label>金句文案</label>
              <textarea
                className="fnos-quote-input"
                rows={5}
                value={quoteText}
                onChange={(e) => setQuoteText(e.target.value)}
                placeholder="输入或粘贴想要生成卡片的文字…"
              />
              <label>卡片风格</label>
              <div className="fnos-segmented">
                <button
                  type="button"
                  className={quoteTheme === 'light' ? 'active' : ''}
                  onClick={() => setQuoteTheme('light')}
                >
                  浅色
                </button>
                <button
                  type="button"
                  className={quoteTheme === 'sepia' ? 'active' : ''}
                  onClick={() => setQuoteTheme('sepia')}
                >
                  护眼
                </button>
                <button
                  type="button"
                  className={quoteTheme === 'dark' ? 'active' : ''}
                  onClick={() => setQuoteTheme('dark')}
                >
                  深色
                </button>
              </div>
              <button type="button" className="fnos-btn primary" onClick={handleDownloadQuote}>
                <Download size={15} />
                <span>下载 2× 高清 PNG 金句卡</span>
              </button>
            </div>
            <div className="fnos-quote-preview">
              {quoteDataUrl && <img src={quoteDataUrl} alt="金句卡片预览" />}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
