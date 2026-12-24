package main

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// 36 MiB accommodates 16 MiB documents with JSON escaping overhead.
const maxJSONBodyBytes = 36 * 1024 * 1024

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
	if realWww, err := filepath.EvalSymlinks(wwwAbs); err == nil {
		wwwAbs = realWww
	}
	return &AppServer{
		cfg:          cfg,
		prefix:       strings.TrimRight(cfg.GatewayPrefix, "/"),
		guard:        NewPathAccessGuard(cfg.TrimAPI, cfg.DevStorageRoot),
		historyStore: NewHistoryStore(cfg.DataDir),
		wwwAbs:       wwwAbs,
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"code":"INTERNAL_ERROR","message":"JSON 序列化失败"}`))
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_, _ = w.Write(raw)
}

func verifyMutationCSRF(r *http.Request) error {
	// 1. Require application/json Content-Type to block cross-origin/cross-port simple form & text/plain CSRF.
	ct := r.Header.Get("Content-Type")
	if ct != "" {
		mediaType, _, err := mime.ParseMediaType(ct)
		if err != nil || mediaType != "application/json" {
			return newAppError(http.StatusUnsupportedMediaType, "INVALID_CONTENT_TYPE", "仅接受 application/json 请求体", nil)
		}
	} else if r.ContentLength > 0 {
		return newAppError(http.StatusUnsupportedMediaType, "INVALID_CONTENT_TYPE", "缺少 application/json Content-Type", nil)
	}

	// 2. Enforce Fetch Metadata when supplied by browser (exact scheme+host+port, immune to proxy Host rewriting).
	if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs != "" {
		if sfs != "same-origin" && sfs != "none" {
			return newAppError(http.StatusForbidden, "CSRF_BLOCKED", "跨源写操作已被拒绝", nil)
		}
	}

	// 3. For browser requests carrying Origin, require a non-CORS-safelisted custom header
	// (X-Requested-With or X-Fnos-Language). Because this server emits zero Access-Control-Allow-Origin
	// headers, browsers block any cross-origin or cross-port site from attaching custom headers at preflight,
	// while fnOS Nginx Unix Socket ($host stripping :5666), fnConnect, and reverse proxies work seamlessly.
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		if origin == "null" {
			return newAppError(http.StatusForbidden, "CSRF_BLOCKED", "请求来源 Origin 无效", nil)
		}
		parsedOrigin, err := url.Parse(origin)
		if err != nil || parsedOrigin.Host == "" {
			return newAppError(http.StatusForbidden, "CSRF_BLOCKED", "请求来源 Origin 无效", nil)
		}
		hasCustomHeader := strings.TrimSpace(r.Header.Get("X-Requested-With")) != "" ||
			strings.TrimSpace(r.Header.Get("X-Fnos-Language")) != ""
		if !hasCustomHeader {
			return newAppError(http.StatusForbidden, "CSRF_BLOCKED", "缺少同源校验请求头，跨源写操作已被拒绝", nil)
		}
	}
	return nil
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

func (s *AppServer) serveStatic(relPath, method string, w http.ResponseWriter) {
	cleanRel := strings.TrimLeft(relPath, "/")
	if cleanRel == "" {
		cleanRel = "index.html"
	}
	if hasControlOrBackslash(cleanRel) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"code": "INVALID_PATH", "message": "Invalid asset path"})
		return
	}
	for _, seg := range strings.Split(cleanRel, "/") {
		if seg == ".." {
			writeJSON(w, http.StatusBadRequest, map[string]any{"code": "INVALID_PATH", "message": "Invalid asset path"})
			return
		}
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

	realTarget, rerr := filepath.EvalSymlinks(target)
	if rerr != nil || !isPathWithinRoot(realTarget, s.wwwAbs) {
		writeJSON(w, http.StatusNotFound, map[string]any{"code": "NOT_FOUND", "message": "Static asset not found"})
		return
	}

	data, err := os.ReadFile(realTarget)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"code": "NOT_FOUND", "message": "Static asset not found"})
		return
	}

	ext := strings.ToLower(filepath.Ext(realTarget))
	mimeType := staticMimeTypes[ext]
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	cacheControl := "no-cache"
	if strings.HasPrefix(cleanRel, "assets/") {
		cacheControl = "public, max-age=31536000, immutable"
	}

	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	if method != http.MethodHead {
		_, _ = w.Write(data)
	}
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

	// Reject malformed double-slash paths before routing
	if strings.Contains(subPath, "//") {
		writeJSON(w, http.StatusNotFound, map[string]any{"code": "NOT_FOUND", "message": "Invalid route"})
		return
	}

	// Lightweight health probe for cmd/main Unix Socket readiness check.
	if subPath == "/health" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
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
		s.serveStatic(subPath, r.Method, w)
		return
	}

	// All API routes require trusted gateway user context.
	user, err := extractGatewayUser(r, s.cfg.DevMode)
	if err != nil {
		s.writeError(w, err)
		return
	}

	// CSRF protection for all mutating API methods.
	if r.Method == http.MethodPost || r.Method == http.MethodPut ||
		r.Method == http.MethodDelete || r.Method == http.MethodPatch {
		if err := verifyMutationCSRF(r); err != nil {
			s.writeError(w, err)
			return
		}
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
		userRoots, sharedRoots, allRoots, err := s.guard.GetAuthorizedRootsStrict(user.UID)
		if err != nil {
			return err
		}
		acls, err := s.cfg.TrimAPI.CheckUserACL(user.UID, allRoots)
		if err != nil {
			return err
		}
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
		cleanRoot, err := validateCanonicalPrefix(body.Path, s.cfg.DevStorageRoot)
		if err != nil {
			return err
		}
		if err := s.cfg.TrimAPI.DelUserAccessibleFolder(user.UID, cleanRoot); err != nil {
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
		cleanRoot, err := validateCanonicalPrefix(body.Path, s.cfg.DevStorageRoot)
		if err != nil {
			return err
		}
		if err := s.cfg.TrimAPI.DelSharedAccessibleFolder(cleanRoot); err != nil {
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

		authRes, err := s.guard.AuthorizePathWithOptions(user.UID, rawPath, AuthorizeOptions{
			RequiredOp:               "read",
			AllowSingleFileEntry:     isEntry,
			AllowExistingSingleGrant: true,
			Language:                 lang,
		})
		if err != nil {
			return err
		}
		doc, err := readDocumentFile(authRes.RealPath, rawEnc)
		if err != nil {
			var appErr *AppError
			if errors.As(err, &appErr) && appErr.Code == "FS_PERMISSION_DENIED" {
				// User ACL already passed (authRes.ACL.Readable == true), so an OS EACCES means
				// the app process lacks POSIX/folder authorization on this path.
				s.guard.RevokeSingleFileGrant(user.UID, authRes.RealPath)
				parentDir := filepath.Dir(authRes.RealPath)
				semMap := convertPathsSafely(s.cfg.TrimAPI, []string{parentDir}, lang)
				return newAppError(
					http.StatusForbidden,
					"NOT_AUTHORIZED",
					"应用暂未获得该文件所在目录的读取授权，请授权目录后再打开",
					map[string]any{
						"parentDir":         parentDir,
						"semanticParentDir": semMap[parentDir],
					},
				)
			}
			return err
		}
		semMap := convertPathsSafely(s.cfg.TrimAPI, []string{authRes.RealPath}, lang)

		s.historyStore.RecordInitialIfEmpty(user.UID, authRes.RealPath, doc.Content)

		writeJSON(w, http.StatusOK, map[string]any{
			"path":             authRes.RealPath,
			"semanticPath":     semMap[authRes.RealPath],
			"name":             filepath.Base(authRes.RealPath),
			"content":          doc.Content,
			"encoding":         doc.Encoding,
			"hasBom":           doc.HasBOM,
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
			Path             string  `json:"path"`
			Content          *string `json:"content"`
			Encoding         string  `json:"encoding"`
			OriginalEncoding string  `json:"originalEncoding"`
			HasBOM           *bool   `json:"hasBom"`
			LineEnding       string  `json:"lineEnding"`
			ExpectedSHA256   string  `json:"expectedSha256"`
			ForceOverwrite   bool    `json:"forceOverwrite"`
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

		authRes, err := s.guard.AuthorizePathWithOptions(user.UID, body.Path, AuthorizeOptions{
			RequiredOp:               "write",
			AllowSingleFileEntry:     false,
			AllowExistingSingleGrant: true,
			RejectSymlinkLeaf:        true,
			Language:                 lang,
		})
		if err != nil {
			return err
		}

		snapshotRecorded := false
		recoveryDir := filepath.Join(s.cfg.TmpDir, "recovery")
		if s.cfg.TmpDir == "" {
			recoveryDir = filepath.Join(s.cfg.DataDir, "recovery")
		}

		saved, err := atomicSaveDocumentFile(AtomicSaveOptions{
			RealPath:         authRes.RealPath,
			Content:          *body.Content,
			Encoding:         enc,
			OriginalEncoding: body.OriginalEncoding,
			HasBOM:           body.HasBOM,
			LineEnding:       le,
			ExpectedSHA256:   body.ExpectedSHA256,
			ForceOverwrite:   body.ForceOverwrite,
			WithinFolderRoot: authRes.WithinFolderRoot,
			RecoveryDir:      recoveryDir,
			OnCommitted: func(prevBuf []byte) {
				if len(prevBuf) > 0 {
					prevEnc := ""
					if isSupportedEncoding(body.OriginalEncoding) {
						prevEnc = body.OriginalEncoding
					}
					prev := decodeDocumentBuffer(prevBuf, prevEnc)
					if prev.Content != *body.Content {
						_, _ = s.historyStore.RecordSnapshot(user.UID, authRes.RealPath, prev.Content, "auto")
					}
				}
				if meta, serr := s.historyStore.RecordSnapshot(user.UID, authRes.RealPath, *body.Content, "auto"); serr == nil && meta != nil {
					snapshotRecorded = true
				}
			},
		})
		if err != nil {
			return err
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"ok":               true,
			"path":             authRes.RealPath,
			"sha256":           saved.SHA256,
			"byteLength":       saved.ByteLength,
			"mtimeMs":          saved.MtimeMs,
			"atomicWrite":      saved.AtomicWrite,
			"snapshotRecorded": snapshotRecorded,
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
		if len(body.Content) > maxOpenFileBytes {
			return newAppError(http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "初始内容超过 16 MiB 上限", nil)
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
		if kind == "file" && !isMarkdownFilename(finalName) {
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
			cerr := f.Close()
			if werr != nil || cerr != nil {
				_ = os.Remove(targetPath)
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
		authRes, err := s.guard.AuthorizePathWithOptions(user.UID, body.Path, AuthorizeOptions{
			RequiredOp:               "write",
			AllowSingleFileEntry:     false,
			AllowExistingSingleGrant: false,
			RejectSymlinkLeaf:        true,
			Language:                 lang,
		})
		if err != nil {
			return err
		}
		if authRes.IsRootFolder {
			return newAppError(http.StatusForbidden, "ROOT_PROTECTED", "不能直接重命名授权根目录", nil)
		}
		if !authRes.ACL.Deletable {
			return newAppError(http.StatusForbidden, "ACL_DENIED", "当前用户无权移动或重命名该条目", nil)
		}
		if st, serr := os.Lstat(authRes.RealPath); serr == nil && st.Mode().IsRegular() {
			if !isMarkdownFilename(safeName) {
				return newAppError(
					http.StatusBadRequest,
					"UNSUPPORTED_EXTENSION",
					"文件名必须保留受支持的文档后缀（.md / .markdown / .mdown / .mkd / .mdx / .txt）",
					nil,
				)
			}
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
		s.guard.RevokeSingleFileGrant(user.UID, authRes.RealPath)
		s.historyStore.MigrateDocumentPath(user.UID, authRes.RealPath, targetPath)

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
		authRes, err := s.guard.AuthorizePathWithOptions(user.UID, body.Path, AuthorizeOptions{
			RequiredOp:               "delete",
			AllowSingleFileEntry:     false,
			AllowExistingSingleGrant: false,
			RejectSymlinkLeaf:        true,
			Language:                 lang,
		})
		if err != nil {
			return err
		}
		if authRes.IsRootFolder {
			return newAppError(http.StatusForbidden, "ROOT_PROTECTED", "不能删除已授权的根目录本身，请在目录管理中取消授权", nil)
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
			s.guard.RevokeSingleFileGrant(user.UID, authRes.RealPath)
			s.historyStore.RemoveDocumentHistory(user.UID, authRes.RealPath)
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return nil

	case subPath == "/api/search" && r.Method == http.MethodGet:
		q := r.URL.Query()
		result, err := searchWorkspaceFiles(
			r.Context(),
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
		authRes, err := s.guard.AuthorizePathWithOptions(user.UID, rawPath, AuthorizeOptions{
			RequiredOp:               "read",
			AllowSingleFileEntry:     false,
			AllowExistingSingleGrant: true,
			Language:                 lang,
		})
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
		authRes, err := s.guard.AuthorizePathWithOptions(user.UID, rawPath, AuthorizeOptions{
			RequiredOp:               "read",
			AllowSingleFileEntry:     false,
			AllowExistingSingleGrant: true,
			Language:                 lang,
		})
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
		// Require write permission so read-only users cannot fill TRIM_PKGVAR with arbitrary payloads
		authRes, err := s.guard.AuthorizePathWithOptions(user.UID, body.Path, AuthorizeOptions{
			RequiredOp:               "write",
			AllowSingleFileEntry:     false,
			AllowExistingSingleGrant: true,
			Language:                 lang,
		})
		if err != nil {
			return err
		}
		meta, err := s.historyStore.RecordSnapshotStrict(user.UID, authRes.RealPath, body.Content, reason)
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
		w.Header().Set("Cache-Control", "private, no-store")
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
