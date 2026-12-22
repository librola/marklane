package main

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

const maxJSONBodyBytes = 18 * 1024 * 1024

var staticMimeTypes = map[string]string{
	".html":  "text/html; charset=utf-8",
	".js":    "text/javascript; charset=utf-8",
	".mjs":   "text/javascript; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".json":  "application/json; charset=utf-8",
	".svg":   "image/svg+xml",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".webp":  "image/webp",
	".ico":   "image/x-icon",
	".woff":  "font/woff",
	".woff2": "font/woff2",
	".ttf":   "font/ttf",
}

type AppServer struct {
	cfg          ServerConfig
	prefix       string
	guard        *PathAccessGuard
	historyStore *HistoryStore
	wwwAbs       string
}

func NewAppServer(cfg ServerConfig) *AppServer {
	wwwAbs, _ := filepath.Abs(cfg.WwwDir)
	return &AppServer{
		cfg:          cfg,
		prefix:       strings.TrimRight(cfg.GatewayPrefix, "/"),
		guard:        NewPathAccessGuard(cfg.TrimAPI, cfg.DevStorageRoot),
		historyStore: NewHistoryStore(cfg.DataDir),
		wwwAbs:       wwwAbs,
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	raw, _ := json.Marshal(payload)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_, _ = w.Write(raw)
}

func readJSONBody(r *http.Request, dst any) error {
	limited := io.LimitReader(r.Body, maxJSONBodyBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		return newAppError(http.StatusBadRequest, "INVALID_JSON", "读取请求体失败", nil)
	}
	if len(raw) > maxJSONBodyBytes {
		return newAppError(http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "请求体过大", nil)
	}
	if len(raw) == 0 {
		return nil
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return newAppError(http.StatusBadRequest, "INVALID_JSON", "JSON 解析失败", nil)
	}
	return nil
}

func requestLanguage(r *http.Request) string {
	raw := r.Header.Get("X-Fnos-Language")
	if raw == "" {
		raw = r.Header.Get("Accept-Language")
	}
	if raw == "" {
		return "zh-CN"
	}
	primary := strings.TrimSpace(strings.Split(raw, ",")[0])
	if primary == "" || len(primary) > 32 {
		return "zh-CN"
	}
	return primary
}

func (s *AppServer) writeError(w http.ResponseWriter, err error) {
	var appErr *AppError
	if errors.As(err, &appErr) {
		body := map[string]any{
			"code":    appErr.Code,
			"message": appErr.Message,
		}
		if appErr.Details != nil {
			body["details"] = appErr.Details
		}
		writeJSON(w, appErr.Status, body)
		return
	}

	var conflictErr *FileConflictError
	if errors.As(err, &conflictErr) {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":        "FILE_CONFLICT",
			"message":     conflictErr.Error(),
			"diskSha256":  conflictErr.DiskSHA256,
			"diskContent": conflictErr.DiskContent,
			"diskMtimeMs": conflictErr.DiskMtimeMs,
		})
		return
	}

	var trimErr *TrimApiError
	if errors.As(err, &trimErr) {
		status := trimErr.HTTPStatus
		if status < 400 {
			status = http.StatusBadGateway
		}
		log.Printf("[trim-api] status=%d code=%d reqId=%s", status, trimErr.Code, trimErr.ReqID)
		writeJSON(w, status, map[string]any{
			"code":    "TRIM_API_ERROR",
			"apiCode": trimErr.Code,
			"reqId":   trimErr.ReqID,
			"message": trimErr.Message,
		})
		return
	}

	log.Printf("[server] unhandled error: %v", err)
	writeJSON(w, http.StatusInternalServerError, map[string]any{
		"code":    "INTERNAL_ERROR",
		"message": "服务器内部错误",
	})
}

func (s *AppServer) serveStatic(relPath string, w http.ResponseWriter) {
	cleanRel := strings.TrimLeft(relPath, "/")
	if cleanRel == "" {
		cleanRel = "index.html"
	}
	if strings.Contains(cleanRel, "..") || hasControlOrBackslash(cleanRel) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"code": "INVALID_PATH", "message": "Invalid asset path"})
		return
	}

	candidate, err := filepath.Abs(filepath.Join(s.wwwAbs, cleanRel))
	if err != nil || !isPathWithinRoot(candidate, s.wwwAbs) {
		writeJSON(w, http.StatusForbidden, map[string]any{"code": "FORBIDDEN", "message": "Asset outside web root"})
		return
	}

	target := candidate
	st, err := os.Stat(target)
	if err != nil {
		if filepath.Ext(cleanRel) == "" {
			target = filepath.Join(s.wwwAbs, "index.html")
		} else {
			writeJSON(w, http.StatusNotFound, map[string]any{"code": "NOT_FOUND", "message": "Static asset not found"})
			return
		}
	} else if st.IsDir() {
		target = filepath.Join(target, "index.html")
	}

	data, err := os.ReadFile(target)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"code": "NOT_FOUND", "message": "Static asset not found"})
		return
	}

	ext := strings.ToLower(filepath.Ext(target))
	mime := staticMimeTypes[ext]
	if mime == "" {
		mime = "application/octet-stream"
	}
	cacheControl := "no-cache"
	if strings.HasPrefix(cleanRel, "assets/") {
		cacheControl = "public, max-age=31536000, immutable"
	}

	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *AppServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	pathname := r.URL.Path

	var subPath string
	switch {
	case pathname == s.prefix || pathname == s.prefix+"/":
		subPath = "/"
	case strings.HasPrefix(pathname, s.prefix+"/"):
		subPath = pathname[len(s.prefix):]
	case s.cfg.DevMode:
		subPath = pathname
	default:
		writeJSON(w, http.StatusNotFound, map[string]any{"code": "NOT_FOUND", "message": "Route outside gateway prefix"})
		return
	}

	// Lightweight health probe for cmd/main Unix Socket readiness check.
	if subPath == "/health" && r.Method == http.MethodGet {
		mode := "fnos"
		if s.cfg.DevMode {
			mode = "dev"
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"appName": s.cfg.AppName,
			"mode":    mode,
		})
		return
	}

	// Static frontend assets & same-origin callback.html.
	if !strings.HasPrefix(subPath, "/api/") {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"code": "METHOD_NOT_ALLOWED", "message": "Method not allowed"})
			return
		}
		s.serveStatic(subPath, w)
		return
	}

	// All API routes require trusted gateway user context.
	user, err := extractGatewayUser(r, s.cfg.DevMode)
	if err != nil {
		s.writeError(w, err)
		return
	}
	lang := requestLanguage(r)

	if err := s.routeAPI(w, r, subPath, user, lang); err != nil {
		s.writeError(w, err)
	}
}

func (s *AppServer) routeAPI(
	w http.ResponseWriter,
	r *http.Request,
	subPath string,
	user TrimUserContext,
	lang string,
) error {
	switch {
	case subPath == "/api/me" && r.Method == http.MethodGet:
		platform, _ := s.cfg.TrimAPI.GetPlatformConfig()
		writeJSON(w, http.StatusOK, map[string]any{
			"user": map[string]any{
				"username": user.Username,
				"isAdmin":  user.IsAdmin,
			},
			"devMode":       s.cfg.DevMode,
			"appName":       s.cfg.AppName,
			"gatewayPrefix": s.prefix,
			"platform":      platform,
		})
		return nil

	case subPath == "/api/roots" && r.Method == http.MethodGet:
		userRoots, sharedRoots, allRoots := s.guard.GetAuthorizedRoots(user.UID)
		acls, _ := s.cfg.TrimAPI.CheckUserACL(user.UID, allRoots)
		aclMap := make(map[string]AclPermission, len(acls))
		for _, a := range acls {
			aclMap[a.Path] = a
		}
		semMap := convertPathsSafely(s.cfg.TrimAPI, allRoots, lang)

		buildItems := func(paths []string, scope string) []map[string]any {
			out := make([]map[string]any, 0, len(paths))
			for _, p := range paths {
				acl := aclMap[p]
				if !acl.Readable {
					continue
				}
				out = append(out, map[string]any{
					"path":         p,
					"semanticPath": semMap[p],
					"name":         filepath.Base(p),
					"scope":        scope,
					"writable":     acl.Writable,
					"deletable":    acl.Deletable,
				})
			}
			return out
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"userRoots":   buildItems(userRoots, "user"),
			"sharedRoots": buildItems(sharedRoots, "shared"),
		})
		return nil

	case subPath == "/api/roots/user" && r.Method == http.MethodDelete:
		var body struct {
			Path string `json:"path"`
		}
		if err := readJSONBody(r, &body); err != nil {
			return err
		}
		if body.Path == "" {
			return newAppError(http.StatusBadRequest, "INVALID_PARAMS", "缺少目录路径", nil)
		}
		if err := s.cfg.TrimAPI.DelUserAccessibleFolder(user.UID, body.Path); err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return nil

	case subPath == "/api/roots/shared" && r.Method == http.MethodDelete:
		if !user.IsAdmin {
			return newAppError(http.StatusForbidden, "ADMIN_REQUIRED", "仅管理员可移除共享授权目录", nil)
		}
		var body struct {
			Path string `json:"path"`
		}
		if err := readJSONBody(r, &body); err != nil {
			return err
		}
		if body.Path == "" {
			return newAppError(http.StatusBadRequest, "INVALID_PARAMS", "缺少目录路径", nil)
		}
		if err := s.cfg.TrimAPI.DelSharedAccessibleFolder(body.Path); err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return nil

	case subPath == "/api/tree" && r.Method == http.MethodGet:
		dir := r.URL.Query().Get("dir")
		result, err := listDirectoryEntries(s.guard, s.cfg.TrimAPI, user.UID, dir, lang)
		if err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, result)
		return nil

	case subPath == "/api/file" && r.Method == http.MethodGet:
		rawPath := r.URL.Query().Get("path")
		rawEnc := r.URL.Query().Get("encoding")
		isEntry := r.URL.Query().Get("entry") == "1"

		if rawEnc != "" && !isSupportedEncoding(rawEnc) {
			return newAppError(http.StatusBadRequest, "UNSUPPORTED_ENCODING", "不支持的编码: "+rawEnc, nil)
		}

		authRes, err := s.guard.AuthorizeExistingPath(user.UID, rawPath, "read", isEntry)
		if err != nil {
			return err
		}
		doc, err := readDocumentFile(authRes.RealPath, rawEnc)
		if err != nil {
			return err
		}
		semMap := convertPathsSafely(s.cfg.TrimAPI, []string{authRes.RealPath}, lang)

		if len(s.historyStore.ListSnapshots(user.UID, authRes.RealPath)) == 0 {
			_, _ = s.historyStore.RecordSnapshot(user.UID, authRes.RealPath, doc.Content, "initial")
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"path":             authRes.RealPath,
			"semanticPath":     semMap[authRes.RealPath],
			"name":             filepath.Base(authRes.RealPath),
			"content":          doc.Content,
			"encoding":         doc.Encoding,
			"lineEnding":       doc.LineEnding,
			"byteLength":       doc.ByteLength,
			"mtimeMs":          doc.MtimeMs,
			"sha256":           doc.SHA256,
			"hasLossyBytes":    doc.HasLossyBytes,
			"largeFileMode":    doc.LargeFileMode,
			"withinFolderRoot": authRes.WithinFolderRoot,
			"permissions": map[string]any{
				"readable":  authRes.ACL.Readable,
				"writable":  authRes.ACL.Writable,
				"deletable": authRes.ACL.Deletable,
			},
		})
		return nil

	case subPath == "/api/file" && r.Method == http.MethodPut:
		var body struct {
			Path           string  `json:"path"`
			Content        *string `json:"content"`
			Encoding       string  `json:"encoding"`
			LineEnding     string  `json:"lineEnding"`
			ExpectedSHA256 string  `json:"expectedSha256"`
			ForceOverwrite bool    `json:"forceOverwrite"`
		}
		if err := readJSONBody(r, &body); err != nil {
			return err
		}
		if body.Content == nil {
			return newAppError(http.StatusBadRequest, "INVALID_PARAMS", "缺少正文内容", nil)
		}
		enc := body.Encoding
		if enc == "" {
			enc = "utf-8"
		}
		if !isSupportedEncoding(enc) {
			return newAppError(http.StatusBadRequest, "UNSUPPORTED_ENCODING", "不支持的编码: "+enc, nil)
		}
		le := "LF"
		if body.LineEnding == "CRLF" {
			le = "CRLF"
		}

		authRes, err := s.guard.AuthorizeExistingPath(user.UID, body.Path, "write", false)
		if err != nil {
			return err
		}

		saved, err := atomicSaveDocumentFile(AtomicSaveOptions{
			RealPath:       authRes.RealPath,
			Content:        *body.Content,
			Encoding:       enc,
			LineEnding:     le,
			ExpectedSHA256: body.ExpectedSHA256,
			ForceOverwrite: body.ForceOverwrite,
		})
		if err != nil {
			return err
		}

		if len(saved.PreviousBuffer) > 0 {
			prev := decodeDocumentBuffer(saved.PreviousBuffer, enc)
			if prev.Content != *body.Content {
				_, _ = s.historyStore.RecordSnapshot(user.UID, authRes.RealPath, prev.Content, "auto")
			}
		}
		_, _ = s.historyStore.RecordSnapshot(user.UID, authRes.RealPath, *body.Content, "auto")

		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"path":       authRes.RealPath,
			"sha256":     saved.SHA256,
			"byteLength": saved.ByteLength,
			"mtimeMs":    saved.MtimeMs,
		})
		return nil

	case subPath == "/api/file/create" && r.Method == http.MethodPost:
		var body struct {
			ParentDir string `json:"parentDir"`
			Name      string `json:"name"`
			Kind      string `json:"kind"`
			Content   string `json:"content"`
		}
		if err := readJSONBody(r, &body); err != nil {
			return err
		}
		safeName, err := validateSafeEntryName(body.Name)
		if err != nil {
			return err
		}
		kind := "file"
		if body.Kind == "directory" {
			kind = "directory"
		}
		finalName := safeName
		if kind == "file" && filepath.Ext(finalName) == "" {
			finalName += ".md"
		}

		_, targetPath, err := s.guard.AuthorizeNewChildPath(user.UID, body.ParentDir, finalName)
		if err != nil {
			return err
		}
		if _, lerr := os.Lstat(targetPath); lerr == nil {
			return newAppError(http.StatusConflict, "ALREADY_EXISTS", "同名文件或目录已存在", nil)
		}

		if kind == "directory" {
			if err := os.Mkdir(targetPath, 0o755); err != nil {
				return newAppError(http.StatusInternalServerError, "WRITE_FAILED", "创建目录失败", nil)
			}
		} else {
			f, err := os.OpenFile(targetPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
			if err != nil {
				return newAppError(http.StatusInternalServerError, "WRITE_FAILED", "创建文件失败", nil)
			}
			_, werr := f.WriteString(body.Content)
			_ = f.Close()
			if werr != nil {
				return newAppError(http.StatusInternalServerError, "WRITE_FAILED", "写入新文件失败", nil)
			}
		}

		semMap := convertPathsSafely(s.cfg.TrimAPI, []string{targetPath}, lang)
		writeJSON(w, http.StatusCreated, map[string]any{
			"ok":           true,
			"path":         targetPath,
			"name":         finalName,
			"kind":         kind,
			"semanticPath": semMap[targetPath],
		})
		return nil

	case subPath == "/api/file/rename" && r.Method == http.MethodPost:
		var body struct {
			Path    string `json:"path"`
			NewName string `json:"newName"`
		}
		if err := readJSONBody(r, &body); err != nil {
			return err
		}
		safeName, err := validateSafeEntryName(body.NewName)
		if err != nil {
			return err
		}
		authRes, err := s.guard.AuthorizeExistingPath(user.UID, body.Path, "write", false)
		if err != nil {
			return err
		}
		_, targetPath, err := s.guard.AuthorizeNewChildPath(user.UID, filepath.Dir(authRes.RealPath), safeName)
		if err != nil {
			return err
		}
		if targetPath == authRes.RealPath {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": authRes.RealPath, "name": safeName})
			return nil
		}
		if _, lerr := os.Lstat(targetPath); lerr == nil {
			return newAppError(http.StatusConflict, "ALREADY_EXISTS", "目标名称已存在", nil)
		}
		if err := os.Rename(authRes.RealPath, targetPath); err != nil {
			return newAppError(http.StatusInternalServerError, "WRITE_FAILED", "重命名失败", nil)
		}
		semMap := convertPathsSafely(s.cfg.TrimAPI, []string{targetPath}, lang)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"path":         targetPath,
			"name":         safeName,
			"semanticPath": semMap[targetPath],
		})
		return nil

	case subPath == "/api/file" && r.Method == http.MethodDelete:
		var body struct {
			Path string `json:"path"`
		}
		if err := readJSONBody(r, &body); err != nil {
			return err
		}
		authRes, err := s.guard.AuthorizeExistingPath(user.UID, body.Path, "delete", false)
		if err != nil {
			return err
		}
		st, err := os.Lstat(authRes.RealPath)
		if err != nil {
			return newAppError(http.StatusNotFound, "NOT_FOUND", "目标不存在", nil)
		}
		if st.Mode()&os.ModeSymlink != 0 {
			return newAppError(http.StatusForbidden, "SYMLINK_BLOCKED", "不支持删除符号链接", nil)
		}
		if st.IsDir() {
			items, rerr := os.ReadDir(authRes.RealPath)
			if rerr != nil {
				return newAppError(http.StatusInternalServerError, "READ_FAILED", "读取目录失败", nil)
			}
			if len(items) > 0 {
				return newAppError(http.StatusConflict, "DIR_NOT_EMPTY", "为防止误删，仅允许删除空文件夹", nil)
			}
			if err := os.Remove(authRes.RealPath); err != nil {
				return newAppError(http.StatusInternalServerError, "DELETE_FAILED", "删除目录失败", nil)
			}
		} else {
			if err := os.Remove(authRes.RealPath); err != nil {
				return newAppError(http.StatusInternalServerError, "DELETE_FAILED", "删除文件失败", nil)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return nil

	case subPath == "/api/search" && r.Method == http.MethodGet:
		q := r.URL.Query()
		result, err := searchWorkspaceFiles(
			s.guard,
			s.cfg.TrimAPI,
			user.UID,
			q.Get("root"),
			q.Get("q"),
			q.Get("regex") == "1",
			q.Get("caseSensitive") == "1",
			lang,
		)
		if err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, result)
		return nil

	case subPath == "/api/history" && r.Method == http.MethodGet:
		rawPath := r.URL.Query().Get("path")
		authRes, err := s.guard.AuthorizeExistingPath(user.UID, rawPath, "read", false)
		if err != nil {
			return err
		}
		snapshots := s.historyStore.ListSnapshots(user.UID, authRes.RealPath)
		writeJSON(w, http.StatusOK, map[string]any{
			"path":      authRes.RealPath,
			"snapshots": snapshots,
		})
		return nil

	case subPath == "/api/history/content" && r.Method == http.MethodGet:
		rawPath := r.URL.Query().Get("path")
		id := r.URL.Query().Get("id")
		authRes, err := s.guard.AuthorizeExistingPath(user.UID, rawPath, "read", false)
		if err != nil {
			return err
		}
		meta, content, ok := s.historyStore.GetSnapshotContent(user.UID, authRes.RealPath, id)
		if !ok {
			return newAppError(http.StatusNotFound, "NOT_FOUND", "未找到对应的历史快照", nil)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"meta":    meta,
			"content": content,
		})
		return nil

	case subPath == "/api/history/snapshot" && r.Method == http.MethodPost:
		var body struct {
			Path    string `json:"path"`
			Content string `json:"content"`
			Reason  string `json:"reason"`
		}
		if err := readJSONBody(r, &body); err != nil {
			return err
		}
		reason := "manual"
		if body.Reason == "pre-restore" {
			reason = "pre-restore"
		}
		authRes, err := s.guard.AuthorizeExistingPath(user.UID, body.Path, "read", false)
		if err != nil {
			return err
		}
		meta, err := s.historyStore.RecordSnapshot(user.UID, authRes.RealPath, body.Content, reason)
		if err != nil {
			return err
		}
		writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "snapshot": meta})
		return nil

	case subPath == "/api/image" && (r.Method == http.MethodGet || r.Method == http.MethodHead):
		docPath := r.URL.Query().Get("docPath")
		src := r.URL.Query().Get("src")
		img, err := readDocumentImage(s.guard, s.cfg.TrimAPI, user.UID, docPath, src, lang)
		if err != nil {
			return err
		}
		w.Header().Set("Content-Type", img.MimeType)
		w.Header().Set("Cache-Control", "private, max-age=60")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if img.IsSVG {
			w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
		}
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(img.Data)
		}
		return nil

	case subPath == "/api/image/upload" && r.Method == http.MethodPost:
		var body ImageUploadRequest
		if err := readJSONBody(r, &body); err != nil {
			return err
		}
		saved, err := saveUploadedImage(s.guard, user.UID, body)
		if err != nil {
			return err
		}
		writeJSON(w, http.StatusCreated, map[string]any{
			"ok":                   true,
			"relativeMarkdownPath": saved.RelativeMarkdownPath,
			"absolutePath":         saved.AbsolutePath,
			"byteLength":           saved.ByteLength,
		})
		return nil
	}

	return newAppError(http.StatusNotFound, "NOT_FOUND", "API route not found", nil)
}
