package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

const gatewayPrefix = "/app/fnos-md-editor"

func seedDevWorkspace(storageRoot string) error {
	notesDir := filepath.Join(storageRoot, "notes")
	sharedDir := filepath.Join(storageRoot, "shared-readonly")
	assetsDir := filepath.Join(notesDir, "欢迎使用.assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		return err
	}
	if err := os.MkdirAll(sharedDir, 0o755); err != nil {
		return err
	}

	welcomePath := filepath.Join(notesDir, "欢迎使用.md")
	if _, err := os.Stat(welcomePath); os.IsNotExist(err) {
		sample := `---
title: 飞牛 Markdown 编辑器上手指南
tags: [fnOS, Markdown, WYSIWYG]
---

# 飞牛 Markdown 编辑器（MarkLane）

欢迎使用面向 **飞牛 fnOS** 打造的零依赖所见即所得 Markdown 编辑器（Go 静态单二进制后端 + 双引擎前端）：

- **极速启动与轻量运行**：Go 零依赖单二进制后端，无需额外安装 Node.js 运行时，冷启动毫秒级；前端 KaTeX / Mermaid / CodeMirror 6 / Word 导出全部按需加载。
- **NAS 级数据安全**：多编码无损读写（UTF-8 / GBK / UTF-16）、原子写盘 + SHA-256 并发冲突拦截、大文件降级保护与按用户隔离的本地时光机快照。
- **沉浸写作与纯文本兼容**：MarkText 同款斜杠菜单 ` + "`/`" + `、表格快捷条、` + "`F11`" + ` 沉浸模式、Typora 风格导出（PDF / HTML / Word / Markdown），以及 ` + "`.txt`" + ` 真·纯文本无损编辑模式。

## 1. 数学公式（KaTeX 实时渲染，点击可展开编辑）

行内公式：质能方程 $E = mc^2$，以及 $\alpha + \beta = \gamma$。将光标移入公式即可直接修改 ` + "`$...$`" + ` 源码，移出立即渲染。

$$
\int_{-\infty}^{+\infty} e^{-x^2} \, dx = \sqrt{\pi}
$$

## 2. 原生 Mermaid 流程图

` + "```mermaid" + `
flowchart LR
  A["飞牛文件管理器双击 .md"] --> B["统一网关 /app/fnos-md-editor"]
  B --> C{"ACL 权限校验"}
  C -->|读写| D["MarkText 内核所见即所得"]
  C -->|只读| E["沉浸阅读模式"]
  D --> F["原子保存 + 时光机快照"]
` + "```" + `

## 3. 表格与任务列表

| 特性 | 桌面浏览器 | 飞牛手机 App |
| :--- | :---: | :---: |
| 所见即所得编辑 | 支持 | 支持（触屏优化） |
| 左右分屏同步滚动 | 支持 | 自适应切换 |
| 并发冲突保护 | 支持 | 支持 |

- [x] 零运行时依赖，Go 静态单二进制直接运行
- [x] 统一网关会话与最小权限 ` + "`run-as=package`" + `
- [x] 文件授权与 ` + "`trim.file.checkUserACL`" + ` 读写删校验
`
		if err := os.WriteFile(welcomePath, []byte(sample), 0o644); err != nil {
			return err
		}
	}

	sharedGuide := filepath.Join(sharedDir, "只读共享文档示例.md")
	if _, err := os.Stat(sharedGuide); os.IsNotExist(err) {
		text := "# 只读共享文档示例\n\n此目录在开发沙箱中模拟 **ACL 只读权限（readable=true, writable=false）**。\n\n你可以自由切换主题、查看大纲、复制排版或导出，但编辑与保存按钮会自动锁定为只读保护状态。\n"
		if err := os.WriteFile(sharedGuide, []byte(text), 0o644); err != nil {
			return err
		}
	}

	plainTxt := filepath.Join(notesDir, "纯文本日志示例.txt")
	if _, err := os.Stat(plainTxt); os.IsNotExist(err) {
		txt := "# 这是一份纯文本 .txt 示例\n价格区间：$100 - $200\n**星号和井号保持原样，不会被当作 Markdown 渲染或改写**\n\n    保留缩进与连续空行。\n"
		if err := os.WriteFile(plainTxt, []byte(txt), 0o644); err != nil {
			return err
		}
	}
	return nil
}

func resolveWwwDir(appDest string) string {
	candidates := []string{
		filepath.Join(appDest, "www"),
	}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "..", "www"))
	}
	candidates = append(candidates, filepath.Join("fpk", "app", "www"), filepath.Join("..", "fpk", "app", "www"))
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && st.IsDir() {
			return c
		}
	}
	return candidates[0]
}

func main() {
	socketFlag := flag.String("socket", "", "Unix domain socket path to listen on")
	portFlag := flag.Int("port", 0, "TCP port to listen on (local dev mode)")
	hostFlag := flag.String("host", "127.0.0.1", "TCP host to bind when --port is set")
	devFlag := flag.Bool("dev", false, "Run in local sandbox dev mode with mock Trim Open API")
	flag.Parse()

	appName := os.Getenv("TRIM_APPNAME")
	if appName == "" {
		appName = "fnos-md-editor"
	}

	cwd, _ := os.Getwd()
	appDest := os.Getenv("TRIM_APPDEST")
	if appDest == "" {
		appDest = filepath.Join(cwd, "fpk", "app")
	}
	dataDir := os.Getenv("TRIM_PKGVAR")
	if dataDir == "" {
		dataDir = filepath.Join(cwd, ".local-dev-data", "var")
	}
	etcDir := os.Getenv("TRIM_PKGETC")
	if etcDir == "" {
		etcDir = filepath.Join(cwd, ".local-dev-data", "etc")
	}
	tmpDir := os.Getenv("TRIM_PKGTMP")
	if tmpDir == "" {
		tmpDir = filepath.Join(cwd, ".local-dev-data", "tmp")
	}

	for _, dir := range []string{dataDir, etcDir, tmpDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			log.Fatalf("[fnos-md-editor] failed to create dir %s: %v", dir, err)
		}
	}

	var devStorageRoot string
	var trimClient TrimOpenApiClient
	if *devFlag {
		devStorageRoot = filepath.Join(cwd, ".local-dev-data", "vol1")
		if err := seedDevWorkspace(devStorageRoot); err != nil {
			log.Fatalf("[fnos-md-editor] failed seeding dev workspace: %v", err)
		}
		if realDev, err := filepath.EvalSymlinks(devStorageRoot); err == nil {
			devStorageRoot = realDev
		}
		trimClient = NewDevMockTrimClient(devStorageRoot)
	} else {
		trimClient = NewUnixSocketTrimClient(appName, "")
	}

	app := NewAppServer(ServerConfig{
		AppName:        appName,
		GatewayPrefix:  gatewayPrefix,
		WwwDir:         resolveWwwDir(appDest),
		DataDir:        dataDir,
		EtcDir:         etcDir,
		TmpDir:         tmpDir,
		DevMode:        *devFlag,
		DevStorageRoot: devStorageRoot,
		TrimAPI:        trimClient,
	})

	httpServer := &http.Server{
		Handler:           app,
		ReadHeaderTimeout: 15 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	socketPath := *socketFlag
	if socketPath == "" && *portFlag == 0 {
		socketPath = filepath.Join(appDest, "app.sock")
	}

	var ln net.Listener
	var err error
	if socketPath != "" && *portFlag == 0 {
		_ = os.Remove(socketPath)
		ln, err = net.Listen("unix", socketPath)
		if err != nil {
			log.Fatalf("[fnos-md-editor] failed listening on unix socket %s: %v", socketPath, err)
		}
		if cerr := os.Chmod(socketPath, 0o666); cerr != nil {
			log.Printf("[fnos-md-editor] warning: chmod 0666 %s failed: %v", socketPath, cerr)
		}
		log.Printf("[fnos-md-editor] listening on unix socket %s", socketPath)
	} else {
		port := *portFlag
		if port == 0 {
			port = 5178
		}
		addr := fmt.Sprintf("%s:%d", *hostFlag, port)
		ln, err = net.Listen("tcp", addr)
		if err != nil {
			log.Fatalf("[fnos-md-editor] failed listening on %s: %v", addr, err)
		}
		log.Printf("[fnos-md-editor] listening on http://%s%s/ (dev=%v)", addr, gatewayPrefix, *devFlag)
	}

	stopCh := make(chan os.Signal, 1)
	signal.Notify(stopCh, syscall.SIGINT, syscall.SIGTERM)
	shutdownDone := make(chan struct{})

	go func() {
		defer close(shutdownDone)
		sig := <-stopCh
		log.Printf("[fnos-md-editor] received %v, shutting down...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
		if socketPath != "" && *portFlag == 0 {
			_ = os.Remove(socketPath)
		}
	}()

	if err := httpServer.Serve(ln); err != nil && err != http.ErrServerClosed {
		log.Fatalf("[fnos-md-editor] server error: %v", err)
	}
	<-shutdownDone
}
