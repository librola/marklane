import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from './app.js';
import { createDevMockTrimClient, createUnixSocketTrimClient } from './trimApi.js';

const APP_NAME = process.env.TRIM_APPNAME || 'fnos-md-editor';
const GATEWAY_PREFIX = '/app/fnos-md-editor';

interface CliArgs {
  socket?: string;
  port?: number;
  host: string;
  dev: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { host: '127.0.0.1', dev: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--socket' && argv[i + 1]) {
      args.socket = argv[++i];
    } else if (token === '--port' && argv[i + 1]) {
      args.port = Number(argv[++i]);
    } else if (token === '--host' && argv[i + 1]) {
      args.host = argv[++i]!;
    } else if (token === '--dev') {
      args.dev = true;
    }
  }
  return args;
}

async function seedDevWorkspace(storageRoot: string): Promise<void> {
  const notesDir = path.join(storageRoot, 'notes');
  const sharedDir = path.join(storageRoot, 'shared-readonly');
  const assetsDir = path.join(notesDir, '欢迎使用.assets');
  await fs.mkdir(assetsDir, { recursive: true });
  await fs.mkdir(sharedDir, { recursive: true });

  const welcomePath = path.join(notesDir, '欢迎使用.md');
  try {
    await fs.access(welcomePath);
  } catch {
    const sample = `---
title: 飞牛 Markdown 编辑器上手指南
tags: [fnOS, Markdown, WYSIWYG]
---

# 飞牛 Markdown 编辑器（MarkLane）

欢迎使用面向 **飞牛 fnOS** 打造的极速所见即所得 Markdown 编辑器。它融合了三款优秀开源编辑器的架构优势：

- **轻量阅读与发布工作流**：清爽纸页版心、\`Ctrl+Shift+T\` 一键中文排版、\`F11\` 沉浸模式、一稿多发（公众号 / 知乎 / 掘金）与金句卡片。
- **Open Markdown Lane 理念**：多编码无损读写（UTF-8 / GBK / UTF-16）、原子写盘 + SHA-256 并发冲突拦截、大文件降级保护与本地时光机快照。
- **MarkText 体验**：流畅的行内所见即所得编辑、\`/\` 斜杠快捷插入、丰富语法（表格、任务列表、KaTeX 公式、Mermaid 图表）。

## 1. 数学公式（KaTeX 按需渲染）

行内公式：质能方程 $E = mc^2$，也支持 \\(\\alpha + \\beta = \\gamma\\)。

$$
\\int_{-\\infty}^{+\\infty} e^{-x^2} \\, dx = \\sqrt{\\pi}
$$

## 2. 原生 Mermaid 流程图（按需懒加载）

\`\`\`mermaid
flowchart LR
  A[飞牛文件管理器双击 .md] --> B[统一网关 /app/fnos-md-editor]
  B --> C{ACL 权限校验}
  C -->|读写| D[所见即所得 / 分屏编辑]
  C -->|只读| E[高颜值沉浸阅读]
  D --> F[原子保存 + 时光机快照]
\`\`\`

## 3. 表格与任务列表

| 特性 | 桌面浏览器 | 飞牛手机 App |
| :--- | :---: | :---: |
| 所见即所得编辑 | 支持 | 支持（触屏优化） |
| 左右分屏同步滚动 | 支持 | 自适应切换 |
| 并发冲突保护 | 支持 | 支持 |

- [x] 统一网关会话与最小权限 \`run-as=package\`
- [x] 文件授权与 \`trim.file.checkUserACL\` 读写删校验
- [x] 支持导出独立 HTML、Word (.docx)、高清长图与金句卡片

## 4. 代码块示例

\`\`\`typescript
export function greet(name: string): string {
  return \`Hello, \${name} from fnOS!\`;
}
\`\`\`

> 提示：按 \`Ctrl+K\`（macOS 为 \`Cmd+K\`）打开命令面板，按 \`Ctrl+\\\\\` 开启左右分屏同步滚动，按 \`F11\` 进入沉浸模式。
`;
    await fs.writeFile(welcomePath, sample, 'utf8');
  }

  const readmeShared = path.join(sharedDir, '只读共享文档示例.md');
  try {
    await fs.access(readmeShared);
  } catch {
    await fs.writeFile(
      readmeShared,
      `# 只读共享文档示例\n\n此目录在开发沙箱中模拟 **ACL 只读权限（readable=true, writable=false）**。\n\n你可以自由切换皮肤、查看大纲、复制排版或导出，但编辑与保存按钮会自动锁定为只读保护状态。\n`,
      'utf8',
    );
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(currentDir, '..');

  const appDest = process.env.TRIM_APPDEST || path.join(projectRoot, 'fpk', 'app');
  const dataDir =
    process.env.TRIM_PKGVAR || path.join(projectRoot, '.local-dev-data', 'var');
  const etcDir =
    process.env.TRIM_PKGETC || path.join(projectRoot, '.local-dev-data', 'etc');
  const tmpDir =
    process.env.TRIM_PKGTMP || path.join(projectRoot, '.local-dev-data', 'tmp');

  // Determine built web static directory cleanly in both repo dev and installed fnOS app.
  let wwwDir = path.join(appDest, 'www');
  try {
    await fs.access(wwwDir);
  } catch {
    wwwDir = path.resolve(currentDir, '../www');
  }

  await Promise.all([
    fs.mkdir(dataDir, { recursive: true }),
    fs.mkdir(etcDir, { recursive: true }),
    fs.mkdir(tmpDir, { recursive: true }),
  ]);

  let devStorageRoot: string | undefined;
  let trimApi;

  if (args.dev) {
    devStorageRoot = path.join(projectRoot, '.local-dev-data', 'vol1');
    await seedDevWorkspace(devStorageRoot);
    trimApi = createDevMockTrimClient(devStorageRoot);
  } else {
    trimApi = createUnixSocketTrimClient(APP_NAME);
  }

  const server = createAppServer({
    appName: APP_NAME,
    gatewayPrefix: GATEWAY_PREFIX,
    wwwDir,
    dataDir,
    etcDir,
    tmpDir,
    devMode: args.dev,
    devStorageRoot,
    trimApi,
  });

  const socketPath = args.socket || (!args.port ? path.join(appDest, 'app.sock') : undefined);

  const shutdown = (signal: string) => {
    console.log(`[fnos-md-editor] received ${signal}, shutting down...`);
    server.close(async () => {
      if (socketPath) {
        await fs.unlink(socketPath).catch(() => undefined);
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  if (socketPath && !args.port) {
    await fs.unlink(socketPath).catch(() => undefined);
    server.listen(socketPath, async () => {
      try {
        await fs.chmod(socketPath, 0o666);
      } catch {
        // Ignore chmod failure if overridden by host script.
      }
      console.log(`[fnos-md-editor] listening on unix socket ${socketPath}`);
    });
  } else {
    const port = args.port || 5178;
    server.listen(port, args.host, () => {
      console.log(
        `[fnos-md-editor] listening on http://${args.host}:${port}${GATEWAY_PREFIX}/ (dev=${args.dev})`,
      );
    });
  }
}

main().catch((err) => {
  console.error('[fnos-md-editor] fatal startup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
