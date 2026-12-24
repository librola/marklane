<p align="center">
  <img src="fpk/app/ui/images/icon_256.png" alt="MarkLane Logo" width="96" height="96" />
</p>

<h1 align="center">MarkLane - Markdown 编辑器（for fnOS）</h1>

<p align="center">
  无需安装 Node.js 等额外依赖，即装即用的飞牛 NAS Markdown 与纯文本写作工具。<br/>
  支持所见即所得实时排版、只读预览防误触、数学公式与流程图、历史版本快照与多格式导出，桌面端、平板端与飞牛手机 App 均可流畅使用。
</p>

---

## 界面预览

### 桌面端

| 所见即所得 · 多级嵌套列表与待办清单 | 深色模式 · 左右分屏对照与查找替换 |
| :---: | :---: |
| ![桌面端浅色所见即所得](store-screenshots/desktop-01-light-wysiwyg.png) | ![桌面端深色分屏与查找](store-screenshots/desktop-02-dark-split-find.png) |

| 护眼主题 · 只读模式、大纲与公式/流程图 | 偏好设置中心 · 缩进与非 `.md` 策略 |
| :---: | :---: |
| ![桌面端护眼只读模式](store-screenshots/desktop-03-sepia-readonly-outline.png) | ![桌面端偏好设置](store-screenshots/desktop-04-settings-markdown.png) |

<details>
<summary>查看更多桌面端与平板端截图</summary>

#### 桌面端 · 纯文本 `.txt` 纸张阅读模式
![桌面端纯文本模式](store-screenshots/desktop-05-light-plaintext.png)

#### 平板端
| 浅色所见即所得 | 护眼只读 · 大纲与流程图 |
| :---: | :---: |
| ![平板浅色所见即所得](store-screenshots/tablet-01-light-wysiwyg.png) | ![平板护眼只读](store-screenshots/tablet-03-sepia-readonly-outline.png) |

</details>

### 手机端（飞牛 App 适配）

| 浅色所见即所得 | 深色只读 · 公式与流程图 | 侧滑文件树 | 护眼 `.txt` 纯文本 |
| :---: | :---: | :---: | :---: |
| ![手机浅色所见即所得](store-screenshots/mobile-01-light-wysiwyg.png) | ![手机深色只读](store-screenshots/mobile-02-dark-readonly.png) | ![手机侧滑文件树](store-screenshots/mobile-03-sidebar-files.png) | ![手机纯文本纸张](store-screenshots/mobile-04-sepia-plaintext.png) |

---

## 核心特性

- **零额外依赖，双架构即装即用**
  - Go 静态单二进制后端（`CGO_ENABLED=0`），无需安装 Node.js 或 Docker，低内存常驻、毫秒级冷启动；
  - 原生支持飞牛统一网关 `/app/marklane-md` 与 Unix Socket（`app.sock`），提供 `x86` 与 `arm` 双架构安装包；
  - 遵循 `run-as=package` 最小权限模型，严格执行飞牛目录授权与用户级文件 ACL 校验。
- **所见即所得与高效写作**
  - 光标移入标题、加粗、公式（`$x$` / `$$...$$`）、链接、表格或 Mermaid / Vega / PlantUML 图表时即时展开编辑，移出立即渲染；
  - 支持多级嵌套列表符号（实心圆 / 空心圆 / 方块）、`/` 快捷插入菜单、选中文字浮动格式栏、文档内查找替换（支持大小写/全词/正则）与左右分屏同步滚动。
- **只读预览与 `.txt` 纯文本纸张模式**
  - **纯只读模式（`Ctrl+Shift+L`）**：顶栏与状态栏一键锁定，只展示最终排版效果、不展开原始 Markdown 标记，阅读时不误触修改，同时保留复制、点击链接与查找；
  - **`.txt` 纸张模式**：打开 `.txt` 等非 `.md` 文件时默认采用与 Markdown 一致的居中纸张样式纯粹阅读编辑，并支持单篇或全局按需开启 Markdown 渲染。
- **完整偏好设置与图片自动归档**
  - 偏好设置中心（`Ctrl+,`）支持自定义浅色 / 护眼 / 深色主题、字号、行高、版心、列表缩进宽与对齐方式；
  - 粘贴或拖拽图片支持 4 种归档规则（当前目录 / `./assets` / `./<文档名>.assets` / 自定义相对目录），自动保存并插入相对路径。
- **NAS 级数据安全与多格式导出**
  - **自动保存默认关闭**，防止无意改写文件，需要时可在状态栏随时开启；
  - **原子保存 + 并发冲突拦截**：保存前校验磁盘 SHA-256，防止覆盖 SMB 或其他终端的外部修改；
  - **多编码无损读写**：兼容 UTF-8 / UTF-8 BOM / UTF-16 / GB18030 / GBK / Big5 / Shift-JIS / Windows-1252，原样保留 LF / CRLF；
  - **本地时光机**：按用户隔离存储历史版本快照，支持逐行 Diff 对比与一键恢复；
  - **多格式导出（`Ctrl+Shift+E`）**：支持 PDF 打印、单文件 HTML、本地 Word (`.docx`) 与 Markdown 源文件导出。

---

## 目录结构

```text
marklane-md/
├── backend/                # 零依赖 Go 静态单二进制后端源码与全量测试
│   ├── main.go             # CLI 入口（--socket / --port / --dev）、TRIM_* 环境变量与优雅停机
│   ├── server.go           # 统一网关路由、静态前端托管、REST API 与错误处理
│   ├── auth.go             # 仅从 X-Trim-Userid / Isadmin / Username 提取可信网关身份
│   ├── trim_api.go         # Unix Socket Open API 白名单客户端（实时读取 TRIM_API_TOKEN）
│   ├── path_security.go    # 真实 /vol* 卷校验、单次解码、EvalSymlinks 防逃逸与 ACL 守卫
│   ├── encoding.go         # 多编码探测、BOM/CRLF 保留与往返无损检查
│   ├── atomic_file.go      # 原子写盘（temp + fsync + rename）与 SHA-256 并发冲突拦截
│   ├── history_store.go    # 按 UID 隔离的 SHA-256 内容寻址时光机快照库
│   ├── workspace.go        # 目录树过滤与工作区正则全文搜索
│   ├── image_service.go    # 受控本地图片代理（SVG sandbox）与粘贴上传
│   └── *_test.go           # 路径安全、编码与并发冲突、Mock Unix Socket Open API 集成测试
├── web/                    # React 19 + TypeScript + Vite 多端响应式前端
├── fpk/                    # 标准 fnOS 应用包模板（manifest / config / wizard / cmd / app/ui / icons）
├── scripts/                # 图标生成、双架构交叉编译打包、fnOS 规范预检与开发启动脚本
├── store-screenshots/      # 桌面端 / 平板端 / 手机端应用界面截图
└── tests/                  # 前端编解码/排版单元测试与 Go 二进制 Unix Socket E2E 冒烟测试
```

---

## 本地开发与预览（无需 NAS 真机）

本地开发需要 Node.js 22+（用于构建前端）和 Go 1.22+（用于运行/交叉编译后端）：

```bash
npm install
npm run dev
```

启动后访问 `http://127.0.0.1:5173`（后端自动在 `.local-dev-data/vol1` 初始化示例文档与只读共享目录）。

---

## 构建、测试与双架构打包

```bash
# 1. 运行全部前端单元测试 + Go 竞态检测测试 (-race)
npm test

# 2. 一键构建前端、交叉编译 Linux x86/arm64 静态二进制、校验并打包双架构 .fpk
#    - 本机未配置证书时输出无签名调试包（仅限测试）
#    - 本机已导入开发者证书时自动输出正式签名包
npm run build:fpk

# 3. 编译并运行真实 Go 二进制 Unix Socket 端到端冒烟测试
npm run test:smoke
```

---

## 正式发布与开发者签名流程

> 私钥 `developer.key` 仅保存在项目外的独立安全目录，**严禁**入库或打入 `.fpk`。

```bash
# 1. 在独立目录生成私钥与 CSR
mkdir -p ~/.fnos-signing && cd ~/.fnos-signing
openssl req -new -newkey rsa:2048 -nodes -keyout developer.key -out developer.csr \
  -subj "/CN=fnOS Development/O=fnOS/OU=P1"
chmod 600 developer.key

# 2. 在飞牛开发者中心上传 developer.csr 并下载签发后的 developer.crt 到 ~/.fnos-signing/

# 3. 导入证书并确认状态
~/.local/bin/fnpack cert import -key ~/.fnos-signing/developer.key -crt ~/.fnos-signing/developer.crt
~/.local/bin/fnpack cert status

# 4. 回到项目目录一键打出正式签名的 marklane-md-<ver>-x86.fpk 与 marklane-md-<ver>-arm.fpk
npm run build:fpk
```

### 在 fnOS 测试设备安装与启停

```bash
# x86 设备安装 marklane-md-<ver>-x86.fpk；ARM 设备安装 marklane-md-<ver>-arm.fpk
appcenter-cli install-fpk marklane-md-1.1.3-x86.fpk
appcenter-cli list
appcenter-cli start marklane-md
appcenter-cli stop marklane-md
```

## 致谢

MarkLane 的设计与实现离不开以下优秀产品与开源项目的启发和支撑，在此一并致以诚挚感谢：

- **[Typora](https://typora.io/)** — 启发了 MarkLane 的极简纸张阅读美学、多级嵌套列表视觉样式、文档导出体验以及粘贴图片自动归档等交互设计；
- **[MarkText](https://github.com/marktext/marktext) & [Muya (`@muyajs/core`)](https://github.com/marktext/muya)** — 提供核心所见即所得（WYSIWYG）Markdown 编辑引擎与丰富的块级编辑交互参考；
- **[CodeMirror 6](https://codemirror.net/)** — 为源码编辑、左右分屏对照、大文件降级保护与 `.txt` 纯文本纸张模式提供高效可靠的编辑内核；
- **[Mermaid](https://mermaid.js.org/)** & **[KaTeX](https://katex.org/)** — 提供流程图、图表与 LaTeX 数学公式的高质量渲染能力；
- **[docx](https://github.com/dolanmiu/docx)**、**[DOMPurify](https://github.com/cure53/DOMPurify)**、**[Lucide](https://lucide.dev/)**、**[markdown-it](https://github.com/markdown-it/markdown-it)** 与 **[golang.org/x/text](https://pkg.go.dev/golang.org/x/text)** — 分别支撑了本地 Word 导出、安全过滤、图标系统、Markdown 解析与多字符编码无损读写；
- **[飞牛 fnOS 应用开放平台](https://developer.fnnas.com/)** — 提供统一网关、文件目录授权机制与 `@trimjs/web-app` SDK，让纯本地 NAS 写作工具能够无缝融入桌面端与手机 App。

## License

[MIT](./LICENSE)
