# 飞牛 Markdown 编辑器（MarkLane for fnOS）

面向 **飞牛 fnOS** 打造的极速所见即所得（WYSIWYG）Markdown 编辑器应用。项目在架构上融合了多款开源编辑器的核心优势，并严格遵循 fnOS 统一网关、最小权限、开放 API 与多端 WebUI 规范：

- **双引擎高性能编辑**：
  - 日常所见即所得采用 **Tiptap / ProseMirror**（桌面浏览器与飞牛 App 手机端 WebView 触屏均流畅稳定），支持 `/` 斜杠插入菜单、选中文字浮动格式条、表格行列快捷条、代码块语言选择与两段式 `Ctrl+A` 全选；
  - 源码与大文件模式（> 2 MiB 自动降级保护）采用按需加载的 **CodeMirror 6**，支持左右分屏对照与段落比例同步滚动；
  - **按需懒加载**：KaTeX 数学公式（兼容 `$...$` / `$$...$$` / `\(...\)` / `\[...\]`）、Mermaid 图表、代码高亮与 Word (`.docx`) 导出均采用动态分包按需加载，保障 FN Connect 外网首屏秒开。
- **NAS 级数据安全与无损体验**：
  - **原子保存 + 并发冲突拦截**：保存前校验磁盘 SHA-256，使用相邻临时文件写入 + `fsync` + 原子 `rename`；若文件已被 SMB 或其他终端修改，立即弹出对比弹窗阻止静默覆盖；
  - **多编码与换行符保留**：支持 UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE / GB18030 / GBK / Big5 / Shift-JIS / Windows-1252 探测与往返无损检查（无法表示的字符拒绝静默丢字），原样保留 LF / CRLF；
  - **本地时光机**：按用户 UID 隔离存储于 `TRIM_PKGVAR/history/`，内容寻址去重、最多保留 100 份历史快照，支持逐行红绿 Diff 对比与一键恢复（恢复前自动备份当前草稿）。
- **写作与发布闭环**：
  - 极简原生三套主题（浅色 / 护眼 / 深色，自动跟随 fnOS 明暗模式）、三档版心宽度、专注模式、打字机模式与 `F11` 沉浸模式；
  - 中文一键排版（`Ctrl+Shift+T`）、大纲跳转（`Ctrl+J`）、授权目录全文正则搜索（`Ctrl+Shift+F`）、命令面板（`Ctrl+K`）；
  - 一稿多发与导出工作台（`Ctrl+Shift+C`）：375px 手机框预览、一键复制微信公众号（外链自动转文末脚注）/ 知乎 / 掘金、免依赖导出单文件 HTML / Word (`.docx`) / 干净 PDF / 2× 金句卡片 PNG。
- **深度接入 fnOS 规范**：
  - 统一网关 `/app/fnos-md-editor` + Unix Socket（`app.sock`），零原生二进制依赖（`install_dep_apps=nodejs_v22`，`platform=all`）；
  - `config/privilege` 严格 `run-as=package` 最小权限；
  - 声明最小 `api-scope`（`trim.file.userAccess` / `trim.file.sharedAccess` / `trim.file.userAcl` / `trim.file.path` / `trim.system.getPlatformConfig`）；
  - 支持文件管理器双击 `.md` 自动单文件打开，以及只读 ACL 自适应查看、语义路径展示、相对图片安全代理（SVG 强制 `sandbox` CSP）与单文件模式下的一键授权父目录引导。

---

## 目录结构

```text
fnos-md-editor/
├── server/                 # 统一网关 Node.js 后端源码（编译为单文件 fpk/app/server/index.mjs）
│   ├── app.ts              # 统一网关路由、静态托管、安全头与错误处理
│   ├── auth.ts             # 可信 X-Trim-Userid / Isadmin / Username 身份提取
│   ├── trimApi.ts          # Unix Socket Open API 白名单客户端（实时读取 TRIM_API_TOKEN）
│   ├── pathSecurity.ts     # 真实 /vol* 卷校验、单次解码、realpath 防符号链接逃逸与 ACL 守卫
│   ├── encoding.ts         # 多编码探测、无损往返校验与换行符保留
│   ├── atomicFile.ts       # 原子写盘（temp + fsync + rename）与 SHA-256 并发冲突拦截
│   ├── historyStore.ts     # 按 UID 隔离的 SHA-256 内容寻址时光机快照库
│   ├── workspaceService.ts # 目录树过滤与工作区正则全文搜索
│   └── imageService.ts     # 受控本地图片代理（SVG sandbox）与粘贴上传
├── web/                    # React 19 + TypeScript + Vite 多端响应式前端
│   ├── index.html
│   ├── callback.html       # 同域独立浏览器授权回调页
│   └── src/
│       ├── fnos/           # @trimjs/web-app 宿主/独立浏览器双态封装
│       ├── api/            # 统一网关前端 API 客户端
│       ├── editor/         # Tiptap + CodeMirror 6 双引擎、编解码、懒渲染与发布导出
│       ├── components/     # 侧栏、发布导出、时光机、并发冲突、命令面板
│       └── styles/         # 原生风浅色/护眼/深色主题与移动端响应式样式
├── fpk/                    # 标准 fnOS 应用包目录（供 fnpack build 打包）
│   ├── manifest
│   ├── ICON.PNG            # 64×64 应用图标
│   ├── ICON_256.PNG        # 256×256 应用图标
│   ├── config/             # privilege & resource
│   ├── wizard/             # install / upgrade / uninstall 向导
│   ├── cmd/                # main / install_callback / upgrade_callback / uninstall_callback
│   └── app/ui/             # 桌面入口、fileTypes 与飞牛 App 1.36.0+ feature.app 配置
├── scripts/                # 图标生成、服务端单文件打包、fnOS 预检与本地开发脚本
└── tests/                  # 路径安全、编码与并发冲突、Mock Unix Socket API、编解码与 E2E 冒烟测试
```

---

## 本地开发与预览（无需 NAS 真机）

本地开发模式会自动在 `.local-dev-data/vol1` 初始化示例文档与只读共享目录，模拟 fnOS 多用户 ACL 与语义路径：

```bash
npm install
npm run dev
```

启动后访问 `http://127.0.0.1:5173` 即可体验完整读写、只读保护、分屏同步滚动、时光机、公式、Mermaid 与发布导出。

---

## 构建、校验与测试

```bash
# 1. 类型检查 + 前端懒分包构建 + 后端无依赖单文件打包 + 图标生成 + fnOS 规范校验
npm run build:fpk

# 2. 运行全部单元测试、安全边界测试与 Mock Unix Socket 集成测试
npm test

# 3. 启动真实构建产物验证 Unix Socket 健康检查、页面与优雅停机
npm run test:smoke
```

---

## 飞牛 fnOS 打包、签名与真机安装

### 1. 本地调试包（仅限本地测试，不可提交上架）

```bash
npm run build:fpk
fnpack build --directory ./fpk --nosign
```

### 2. 正式上架签名包

> 私钥 `developer.key` 仅保存在本地签名目录，**严禁**提交到 Git 仓库或打入 `.fpk`。

```bash
fnpack cert import -key ./developer.key -crt ./developer.crt
fnpack cert status
npm run build:fpk
fnpack build --directory ./fpk
```

### 3. 在 fnOS 测试设备安装与启停

```bash
appcenter-cli install-fpk fnos-md-editor.fpk
appcenter-cli list
appcenter-cli start fnos-md-editor
appcenter-cli stop fnos-md-editor
```

---

## 真机验收与安全测试清单

1. **正向功能验收**：
   - 应用中心安装（依赖 `nodejs_v22`）、启动后确认 `TRIM_APPDEST/app.sock` 存在且 `/app/fnos-md-editor/health` 返回 200；
   - 桌面 Web 入口打开，点击「+ 授权目录」授权个人目录，验证语义路径展示（不暴露 `/vol1/...`）、文档新建/编辑/原子保存/重命名/删除、粘贴图片、时光机快照 Diff 与恢复；
   - 从飞牛文件管理器双击任意 `.md` 直接打开，若含未授权同级图片验证「一键授权所在目录」引导；
   - 在飞牛 App `1.36.0+` 手机端验证 WebUI 容器自适应与触屏编辑，在独立浏览器验证 `openAppAuth` 回调与手动刷新按钮。
2. **权限与安全拒绝验收**：
   - 使用普通用户账号验证无法添加/移除管理员共享目录；
   - 打开他人共享的只读 `.md`，确认自动进入只读模式且 `PUT/DELETE /api/file` 返回 403；
   - 验证 `/volume-fake`、目录前缀伪装、符号链接逃逸、`..` 与客户端伪造 UID/管理员标记全部被拒；
   - 另一终端通过 SMB 修改同一 `.md` 后在编辑器保存，确认触发 409 并发冲突对比弹窗而非静默覆盖；
   - 验证依赖 `nodejs_v22` 缺失或 Socket 不可用时错误清晰写入 `TRIM_TEMP_LOGFILE` 且 `status` 返回 3。
3. **升级与卸载验收**：
   - 覆盖升级保留 `TRIM_PKGVAR/history`；
   - 卸载勾选/不勾选清除时光机快照均符合预期，且不触碰 NAS 用户目录中的任何文档。

## License

MIT
