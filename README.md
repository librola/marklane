# 飞牛 Markdown 编辑器（MarkLane for fnOS）

面向 **飞牛 fnOS** 打造的**零运行时依赖**所见即所得（WYSIWYG）Markdown 编辑器应用。后端采用 **Go 静态单二进制（`CGO_ENABLED=0`）**，无需用户安装 Node.js 或 Docker，安装即用、常驻内存低、冷启动毫秒级。

- **零依赖双架构运行**：
  - 统一网关 `/app/fnos-md-editor` + Unix Socket（`app.sock`），不依赖 `nodejs_v22` 等第三方运行时；
  - 分别提供 `platform=x86`（`fnos-md-editor-x86.fpk`，约 6.0 MB）与 `platform=arm`（`fnos-md-editor-arm.fpk`，约 5.7 MB）两个安装包；
  - `config/privilege` 严格遵循 `run-as=package` 最小权限，声明最小 `api-scope`（`trim.file.userAccess` / `trim.file.sharedAccess` / `trim.file.userAcl` / `trim.file.path` / `trim.system.getPlatformConfig`）。
- **MarkText 同款双引擎编辑体验**：
  - 日常所见即所得直接采用 **MarkText 官方内核 `@muyajs/core`**：光标移入公式（`$x$` / `$$...$$`）、标题（`#`）、加粗（`**...**`）、链接、表格、YAML Front Matter 或 Mermaid/Vega/PlantUML 图表时自动展开原始 Markdown 标记直接编辑，光标移出即刻实时渲染，支持 `/` 快捷插入菜单、选中文字浮动格式栏与表格行列拖拽工具条；
  - 源码与大文件模式（> 2 MiB 自动降级保护）采用按需加载的 **CodeMirror 6**，支持左右分屏对照与同步滚动。
- **NAS 级数据安全与无损体验**：
  - **原子保存 + 并发冲突拦截**：保存前校验磁盘 SHA-256，相邻临时文件写入 + `fsync` + 二次校验后原子 `rename`；若文件已被 SMB 或其他终端修改，立即弹出对比弹窗阻止静默覆盖；
  - **多编码无损保留**：基于 `golang.org/x/text` 支持 UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE / GB18030 / GBK / Big5 / Shift-JIS / Windows-1252 探测与往返无损检查（无法表示的字符拒绝静默丢字），原样保留 LF / CRLF；
  - **本地时光机**：按可信网关 UID 隔离存储于 `TRIM_PKGVAR/history/`，内容寻址去重、最多保留 100 份快照，支持逐行红绿 Diff 对比与一键恢复（恢复前自动备份当前稿）。
- **专注写作与 Typora 风格导出**：
  - 原创极简三套主题（浅色 / 护眼 / 深色，自动跟随 fnOS 系统明暗模式）、三档版心宽度、专注/打字机模式与 `F11` 沉浸模式；
  - 大纲跳转（`Ctrl+J`）、工作区正则全文搜索（`Ctrl+Shift+F`）、命令面板（`Ctrl+Shift+P`）；
  - **真·纯文本 `.txt` 模式**：打开 `.txt` 自动启用 CodeMirror 6 纯文本无损编辑/阅读（不经过 Markdown 解析与序列化，原样保留符号、缩进与空行，支持多编码 UTF-8/GBK/UTF-16 与原子保存）；
  - Typora 风格导出面板（`Ctrl+Shift+E`）：支持干净 PDF 打印、含 KaTeX 数学公式的单文件 HTML、纯本地 Word (`.docx`) 与 Markdown 源文件导出。

---

## 目录结构

```text
fnos-md-editor/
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

# 4. 回到项目目录一键打出正式签名的 fnos-md-editor-x86.fpk 与 fnos-md-editor-arm.fpk
npm run build:fpk
```

### 在 fnOS 测试设备安装与启停

```bash
# x86 设备安装 fnos-md-editor-x86.fpk；ARM 设备安装 fnos-md-editor-arm.fpk
appcenter-cli install-fpk fnos-md-editor-x86.fpk
appcenter-cli list
appcenter-cli start fnos-md-editor
appcenter-cli stop fnos-md-editor
```

## License

MIT
