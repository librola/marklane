package main

import (
	"bytes"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestServerAndUnixSocketTrimAPIIntegration(t *testing.T) {
	t.Setenv("TRIM_API_TOKEN", "test-ephemeral-token-secret")

	tmpRoot, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	userNotesDir := filepath.Join(tmpRoot, "notes")
	sharedDir := filepath.Join(tmpRoot, "shared")
	unauthDir := filepath.Join(tmpRoot, "unauth")
	wwwDir := filepath.Join(tmpRoot, "www")
	dataDir := filepath.Join(tmpRoot, "var")
	for _, d := range []string{userNotesDir, sharedDir, unauthDir, wwwDir, dataDir} {
		_ = os.MkdirAll(d, 0o755)
	}

	_ = os.WriteFile(filepath.Join(wwwDir, "index.html"), []byte("<html><body>OK</body></html>"), 0o644)
	_ = os.WriteFile(filepath.Join(userNotesDir, "hello.md"), []byte("# 你好飞牛\n\n搜索关键词 AlphaBeta\n"), 0o644)
	_ = os.WriteFile(filepath.Join(userNotesDir, "diagram.svg"), []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), 0o644)
	_ = os.WriteFile(filepath.Join(sharedDir, "guide.md"), []byte("# 只读指南\n"), 0o644)
	_ = os.WriteFile(filepath.Join(unauthDir, "single.md"), []byte("# 单文件\n![p](./pic.png)\n"), 0o644)
	_ = os.WriteFile(filepath.Join(unauthDir, "pic.png"), []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}, 0o644)

	// Mock fnOS Open API Unix Socket server (use short /tmp path to respect macOS 104-byte sun_path limit)
	mockSocket := filepath.Join("/tmp", "fnos-trim-"+randomHexID(4)+".sock")
	_ = os.Remove(mockSocket)
	defer os.Remove(mockSocket)
	ln, err := net.Listen("unix", mockSocket)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	mockSrv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer test-ephemeral-token-secret" {
				writeJSON(w, http.StatusUnauthorized, map[string]any{"code": 200004, "msg": "Unauthorized"})
				return
			}
			var payload struct {
				ReqID string         `json:"reqId"`
				Req   string         `json:"req"`
				Data  map[string]any `json:"data"`
			}
			_ = json.NewDecoder(r.Body).Decode(&payload)
			ok := func(data any) {
				writeJSON(w, http.StatusOK, map[string]any{"reqId": payload.ReqID, "code": 0, "msg": "", "data": data})
			}

			switch payload.Req {
			case "trim.system.getPlatformConfig":
				ok(map[string]any{"systemLanguage": "zh-CN", "systemVersion": "1.2.1200"})
			case "trim.file.getUserAccessibleFolders":
				uidFloat, _ := payload.Data["uid"].(float64)
				if int64(uidFloat) == 1000 {
					ok(map[string]any{"paths": []string{userNotesDir}})
				} else {
					ok(map[string]any{"paths": []string{}})
				}
			case "trim.file.getSharedAccessibleFolders":
				ok(map[string]any{"paths": []string{sharedDir}})
			case "trim.file.checkUserACL":
				rawPaths, _ := payload.Data["path"].([]any)
				perms := make([]AclPermission, 0, len(rawPaths))
				for _, rp := range rawPaths {
					p, _ := rp.(string)
					isShared := isPathWithinRoot(p, sharedDir)
					isUser := isPathWithinRoot(p, userNotesDir)
					isSingle := p == filepath.Join(unauthDir, "single.md")
					perms = append(perms, AclPermission{
						Path:      p,
						Readable:  isUser || isShared || isSingle,
						Writable:  isUser,
						Deletable: isUser,
					})
				}
				ok(perms)
			case "trim.file.convertPath":
				rawPaths, _ := payload.Data["path"].([]any)
				items := make([]SemanticPathItem, 0, len(rawPaths))
				for _, rp := range rawPaths {
					p, _ := rp.(string)
					items = append(items, SemanticPathItem{Path: p, SemanticPath: "我的文件/" + filepath.Base(p)})
				}
				ok(items)
			default:
				writeJSON(w, http.StatusNotFound, map[string]any{"reqId": payload.ReqID, "code": 200005, "msg": "Not Found"})
			}
		}),
	}
	go func() { _ = mockSrv.Serve(ln) }()
	defer mockSrv.Close()

	trimClient := NewUnixSocketTrimClient("marklane-md", mockSocket)

	// Non-whitelisted req must be rejected client-side
	if err := trimClient.callTrimAPI("trim.evil.exec", nil, nil); err == nil {
		t.Fatal("non-whitelisted Trim API req must be rejected")
	}

	app := NewAppServer(ServerConfig{
		AppName:        "marklane-md",
		GatewayPrefix:  "/app/marklane-md",
		WwwDir:         wwwDir,
		DataDir:        dataDir,
		DevMode:        false,
		DevStorageRoot: tmpRoot,
		TrimAPI:        trimClient,
	})

	doReq := func(method, target string, body any, headers map[string]string) *httptest.ResponseRecorder {
		var reader *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			reader = bytes.NewReader(b)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, target, reader)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		return rec
	}

	// 1. Health check works without auth
	if rec := doReq(http.MethodGet, "/app/marklane-md/health", nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("expected health 200, got %d", rec.Code)
	}

	// 2. Missing X-Trim-Userid returns 401
	if rec := doReq(http.MethodGet, "/app/marklane-md/api/me", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without header, got %d", rec.Code)
	}

	userHeaders := map[string]string{
		"X-Trim-Userid":   "1000",
		"X-Trim-Isadmin":  "0",
		"X-Trim-Username": "alice",
	}

	// 3. Regular user cannot delete shared folder
	if rec := doReq(http.MethodDelete, "/app/marklane-md/api/roots/shared", map[string]any{"path": sharedDir}, userHeaders); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-admin shared root delete, got %d", rec.Code)
	}

	// 4. Read-only shared doc opens as read-only and blocks PUT
	sharedDoc := filepath.Join(sharedDir, "guide.md")
	recOpenRo := doReq(http.MethodGet, "/app/marklane-md/api/file?path="+url.QueryEscape(sharedDoc), nil, userHeaders)
	if recOpenRo.Code != http.StatusOK {
		t.Fatalf("expected 200 opening read-only doc, got %d: %s", recOpenRo.Code, recOpenRo.Body.String())
	}
	if recPutRo := doReq(http.MethodPut, "/app/marklane-md/api/file", map[string]any{
		"path": sharedDoc, "content": "hack", "encoding": "utf-8", "lineEnding": "LF",
	}, userHeaders); recPutRo.Code != http.StatusForbidden {
		t.Fatalf("expected 403 writing read-only doc, got %d", recPutRo.Code)
	}

	// 5. Writable doc open -> atomic save -> Time Machine -> full-text search
	helloDoc := filepath.Join(userNotesDir, "hello.md")
	recOpen := doReq(http.MethodGet, "/app/marklane-md/api/file?path="+url.QueryEscape(helloDoc), nil, userHeaders)
	if recOpen.Code != http.StatusOK {
		t.Fatalf("expected 200 opening writable doc, got %d", recOpen.Code)
	}
	var openData map[string]any
	_ = json.Unmarshal(recOpen.Body.Bytes(), &openData)
	sha := openData["sha256"].(string)

	recSave := doReq(http.MethodPut, "/app/marklane-md/api/file", map[string]any{
		"path":           helloDoc,
		"content":        "# 你好飞牛\n\n已更新内容 AlphaBeta\n",
		"encoding":       "utf-8",
		"lineEnding":     "LF",
		"expectedSha256": sha,
	}, userHeaders)
	if recSave.Code != http.StatusOK {
		t.Fatalf("expected 200 saving doc, got %d: %s", recSave.Code, recSave.Body.String())
	}

	recHist := doReq(http.MethodGet, "/app/marklane-md/api/history?path="+url.QueryEscape(helloDoc), nil, userHeaders)
	if recHist.Code != http.StatusOK || !strings.Contains(recHist.Body.String(), "snapshots") {
		t.Fatalf("unexpected history response: %d %s", recHist.Code, recHist.Body.String())
	}

	recSearch := doReq(http.MethodGet, "/app/marklane-md/api/search?root="+url.QueryEscape(userNotesDir)+"&q=AlphaBeta", nil, userHeaders)
	if recSearch.Code != http.StatusOK || !strings.Contains(recSearch.Body.String(), "hello.md") {
		t.Fatalf("unexpected search response: %d %s", recSearch.Code, recSearch.Body.String())
	}

	// 6. SVG image must include sandbox CSP
	recSVG := doReq(http.MethodGet, "/app/marklane-md/api/image?docPath="+url.QueryEscape(helloDoc)+"&src=./diagram.svg", nil, userHeaders)
	if recSVG.Code != http.StatusOK || !strings.Contains(recSVG.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("expected sandboxed SVG 200, got %d csp=%q", recSVG.Code, recSVG.Header().Get("Content-Security-Policy"))
	}

	// 7. Single-file open followed by relative image returns IMAGE_DIR_NOT_AUTHORIZED
	singleDoc := filepath.Join(unauthDir, "single.md")
	recSingle := doReq(http.MethodGet, "/app/marklane-md/api/file?path="+url.QueryEscape(singleDoc)+"&entry=1", nil, userHeaders)
	if recSingle.Code != http.StatusOK {
		t.Fatalf("expected 200 for single-file entry, got %d", recSingle.Code)
	}
	recImgDeny := doReq(http.MethodGet, "/app/marklane-md/api/image?docPath="+url.QueryEscape(singleDoc)+"&src=./pic.png", nil, userHeaders)
	if recImgDeny.Code != http.StatusForbidden || !strings.Contains(recImgDeny.Body.String(), "IMAGE_DIR_NOT_AUTHORIZED") {
		t.Fatalf("expected 403 IMAGE_DIR_NOT_AUTHORIZED, got %d: %s", recImgDeny.Code, recImgDeny.Body.String())
	}

	// 8. C-1: single-file entry MUST NOT grant directory access (/api/tree, /api/file/create, /api/file DELETE)
	if recDirEntry := doReq(http.MethodGet, "/app/marklane-md/api/file?path="+url.QueryEscape(unauthDir)+"&entry=1", nil, userHeaders); recDirEntry.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for directory entry=1, got %d", recDirEntry.Code)
	}
	if recTreeUnauth := doReq(http.MethodGet, "/app/marklane-md/api/tree?dir="+url.QueryEscape(unauthDir), nil, userHeaders); recTreeUnauth.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for /api/tree on unauthDir, got %d", recTreeUnauth.Code)
	}
	if recDelSingle := doReq(http.MethodDelete, "/app/marklane-md/api/file", map[string]any{"path": singleDoc}, userHeaders); recDelSingle.Code != http.StatusForbidden {
		t.Fatalf("expected 403 deleting single-file-only doc, got %d", recDelSingle.Code)
	}

	// 9. H-7: cross-port simple text/plain CSRF POST must be rejected with 415
	csrfReq := httptest.NewRequest(http.MethodPost, "/app/marklane-md/api/file/create", strings.NewReader(`{"parentDir":"`+userNotesDir+`","name":"csrf.md"}`))
	csrfReq.Header.Set("Content-Type", "text/plain")
	for k, v := range userHeaders {
		csrfReq.Header.Set(k, v)
	}
	csrfRec := httptest.NewRecorder()
	app.ServeHTTP(csrfRec, csrfReq)
	if csrfRec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 for text/plain CSRF POST, got %d", csrfRec.Code)
	}

	// 9b. fnOS Nginx Unix Socket strips :5666 from Host ($host) or rewrites Host under fnConnect:
	// same-origin JSON + X-Requested-With must succeed, while Sec-Fetch-Site: cross-site/same-site must be rejected.
	fnosProxyReq := httptest.NewRequest(http.MethodPost, "/app/marklane-md/api/file/create", strings.NewReader(`{"parentDir":"`+userNotesDir+`","name":"proxy-ok.md"}`))
	fnosProxyReq.Host = "192.168.1.10" // Nginx $host without :5666
	fnosProxyReq.Header.Set("Content-Type", "application/json")
	fnosProxyReq.Header.Set("Origin", "http://192.168.1.10:5666")
	fnosProxyReq.Header.Set("Sec-Fetch-Site", "same-origin")
	fnosProxyReq.Header.Set("X-Requested-With", "marklane-md")
	for k, v := range userHeaders {
		fnosProxyReq.Header.Set(k, v)
	}
	fnosProxyRec := httptest.NewRecorder()
	app.ServeHTTP(fnosProxyRec, fnosProxyReq)
	if fnosProxyRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for fnOS Nginx stripped-port Host request, got %d: %s", fnosProxyRec.Code, fnosProxyRec.Body.String())
	}

	crossSiteReq := httptest.NewRequest(http.MethodPost, "/app/marklane-md/api/file/create", strings.NewReader(`{"parentDir":"`+userNotesDir+`","name":"evil.md"}`))
	crossSiteReq.Header.Set("Content-Type", "application/json")
	crossSiteReq.Header.Set("Origin", "http://evil.example")
	crossSiteReq.Header.Set("Sec-Fetch-Site", "cross-site")
	crossSiteReq.Header.Set("X-Requested-With", "marklane-md")
	for k, v := range userHeaders {
		crossSiteReq.Header.Set(k, v)
	}
	crossSiteRec := httptest.NewRecorder()
	app.ServeHTTP(crossSiteRec, crossSiteReq)
	if crossSiteRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-site request, got %d", crossSiteRec.Code)
	}

	// 10. H-1: Deleting authorized root folder itself must be rejected with 403 ROOT_PROTECTED
	emptyRoot := filepath.Join(tmpRoot, "empty-root")
	_ = os.MkdirAll(emptyRoot, 0o755)
	if recDelRoot := doReq(http.MethodDelete, "/app/marklane-md/api/file", map[string]any{"path": userNotesDir}, userHeaders); recDelRoot.Code != http.StatusForbidden {
		t.Fatalf("expected 403 deleting authorized root folder, got %d", recDelRoot.Code)
	}

	// 11. H-6: C#笔记.md image upload & read round-trip (percent-encoded # must not truncate)
	csharpDoc := filepath.Join(userNotesDir, "C#笔记.md")
	_ = os.WriteFile(csharpDoc, []byte("# C#\n"), 0o644)
	// Minimal valid 1x1 PNG
	pngB64 := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
	recUp := doReq(http.MethodPost, "/app/marklane-md/api/image/upload", map[string]any{
		"docPath":    csharpDoc,
		"mimeType":   "image/png",
		"base64Data": pngB64,
	}, userHeaders)
	if recUp.Code != http.StatusCreated {
		t.Fatalf("expected 201 uploading image for C#笔记.md, got %d: %s", recUp.Code, recUp.Body.String())
	}
	var upResp map[string]any
	_ = json.Unmarshal(recUp.Body.Bytes(), &upResp)
	relImg := upResp["relativeMarkdownPath"].(string)
	recImgGet := doReq(http.MethodGet, "/app/marklane-md/api/image?docPath="+url.QueryEscape(csharpDoc)+"&src="+url.QueryEscape(relImg), nil, userHeaders)
	if recImgGet.Code != http.StatusOK {
		t.Fatalf("expected 200 loading uploaded C#笔记 image (%s), got %d: %s", relImg, recImgGet.Code, recImgGet.Body.String())
	}

	// 11b. Typora-style multi-mode image upload: same-folder, assets-folder, custom-folder (${filename}), and reject .. traversal
	useDotFalse := false
	recSame := doReq(http.MethodPost, "/app/marklane-md/api/image/upload", map[string]any{
		"docPath":           helloDoc,
		"mimeType":          "image/png",
		"base64Data":        pngB64,
		"mode":              "same-folder",
		"useDotSlashPrefix": useDotFalse,
	}, userHeaders)
	if recSame.Code != http.StatusCreated {
		t.Fatalf("expected 201 for same-folder image upload, got %d: %s", recSame.Code, recSame.Body.String())
	}
	var samePayload map[string]any
	_ = json.Unmarshal(recSame.Body.Bytes(), &samePayload)
	sameRel, _ := samePayload["relativeMarkdownPath"].(string)
	if strings.HasPrefix(sameRel, "./") || strings.Contains(sameRel, "/") {
		t.Fatalf("expected bare filename for same-folder without ./ prefix, got %q", sameRel)
	}
	if recGet := doReq(http.MethodGet, "/app/marklane-md/api/image?docPath="+url.QueryEscape(helloDoc)+"&src="+url.QueryEscape(sameRel), nil, userHeaders); recGet.Code != http.StatusOK {
		t.Fatalf("expected 200 GET for same-folder image (%s), got %d: %s", sameRel, recGet.Code, recGet.Body.String())
	}

	recAssets := doReq(http.MethodPost, "/app/marklane-md/api/image/upload", map[string]any{
		"docPath":    helloDoc,
		"mimeType":   "image/png",
		"base64Data": pngB64,
		"mode":       "assets-folder",
	}, userHeaders)
	if recAssets.Code != http.StatusCreated {
		t.Fatalf("expected 201 for assets-folder image upload, got %d: %s", recAssets.Code, recAssets.Body.String())
	}
	var assetsPayload map[string]any
	_ = json.Unmarshal(recAssets.Body.Bytes(), &assetsPayload)
	assetsRel, _ := assetsPayload["relativeMarkdownPath"].(string)
	if !strings.HasPrefix(assetsRel, "./assets/") {
		t.Fatalf("expected ./assets/ prefix, got %q", assetsRel)
	}
	if recGet := doReq(http.MethodGet, "/app/marklane-md/api/image?docPath="+url.QueryEscape(helloDoc)+"&src="+url.QueryEscape(assetsRel), nil, userHeaders); recGet.Code != http.StatusOK {
		t.Fatalf("expected 200 GET for assets-folder image (%s), got %d: %s", assetsRel, recGet.Code, recGet.Body.String())
	}

	recCustom := doReq(http.MethodPost, "/app/marklane-md/api/image/upload", map[string]any{
		"docPath":      helloDoc,
		"mimeType":     "image/png",
		"base64Data":   pngB64,
		"mode":         "custom-folder",
		"customFolder": "./img/${filename}",
	}, userHeaders)
	if recCustom.Code != http.StatusCreated {
		t.Fatalf("expected 201 for custom-folder image upload, got %d: %s", recCustom.Code, recCustom.Body.String())
	}
	var customPayload map[string]any
	_ = json.Unmarshal(recCustom.Body.Bytes(), &customPayload)
	customRel, _ := customPayload["relativeMarkdownPath"].(string)
	if !strings.HasPrefix(customRel, "./img/hello/") {
		t.Fatalf("expected ./img/hello/ prefix, got %q", customRel)
	}
	if recGet := doReq(http.MethodGet, "/app/marklane-md/api/image?docPath="+url.QueryEscape(helloDoc)+"&src="+url.QueryEscape(customRel), nil, userHeaders); recGet.Code != http.StatusOK {
		t.Fatalf("expected 200 GET for custom-folder image (%s), got %d: %s", customRel, recGet.Code, recGet.Body.String())
	}

	// Absolute path + escapeUrl:false must still encode #, ?, spaces so Markdown & /api/image round-trip cleanly
	preferRelFalse := false
	escapeFalse := false
	recAbsSpecial := doReq(http.MethodPost, "/app/marklane-md/api/image/upload", map[string]any{
		"docPath":            csharpDoc,
		"mimeType":           "image/png",
		"base64Data":         pngB64,
		"mode":               "doc-assets",
		"preferRelativePath": preferRelFalse,
		"escapeUrl":          escapeFalse,
	}, userHeaders)
	if recAbsSpecial.Code != http.StatusCreated {
		t.Fatalf("expected 201 for absolute C# image upload, got %d: %s", recAbsSpecial.Code, recAbsSpecial.Body.String())
	}
	var absPayload map[string]any
	_ = json.Unmarshal(recAbsSpecial.Body.Bytes(), &absPayload)
	absRel, _ := absPayload["relativeMarkdownPath"].(string)
	if !strings.HasPrefix(absRel, "/") || strings.Contains(absRel, "#") {
		t.Fatalf("expected encoded absolute path without raw #, got %q", absRel)
	}
	if recGet := doReq(http.MethodGet, "/app/marklane-md/api/image?docPath="+url.QueryEscape(csharpDoc)+"&src="+url.QueryEscape(absRel), nil, userHeaders); recGet.Code != http.StatusOK {
		t.Fatalf("expected 200 GET for absolute C# image (%s), got %d: %s", absRel, recGet.Code, recGet.Body.String())
	}

	recTraversal := doReq(http.MethodPost, "/app/marklane-md/api/image/upload", map[string]any{
		"docPath":      helloDoc,
		"mimeType":     "image/png",
		"base64Data":   pngB64,
		"mode":         "custom-folder",
		"customFolder": "../escape",
	}, userHeaders)
	if recTraversal.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 rejecting .. in customFolder, got %d: %s", recTraversal.Code, recTraversal.Body.String())
	}

	// 12. M-4: creating "2026.12.22" auto-appends .md so it remains visible in file tree
	recCreateDot := doReq(http.MethodPost, "/app/marklane-md/api/file/create", map[string]any{
		"parentDir": userNotesDir,
		"name":      "2026.12.22",
		"kind":      "file",
		"content":   "# Diary\n",
	}, userHeaders)
	if recCreateDot.Code != http.StatusCreated || !strings.Contains(recCreateDot.Body.String(), "2026.12.22.md") {
		t.Fatalf("expected 2026.12.22.md to be created, got %d: %s", recCreateDot.Code, recCreateDot.Body.String())
	}

	// 13. H-4: GBK document must be searchable via /api/search
	gbkBytes, _ := encodeDocumentContent("# 飞牛中文编码搜索测试\n", "gbk", "LF")
	_ = os.WriteFile(filepath.Join(userNotesDir, "gbk-doc.md"), gbkBytes, 0o644)
	recGbkSearch := doReq(http.MethodGet, "/app/marklane-md/api/search?root="+url.QueryEscape(userNotesDir)+"&q="+url.QueryEscape("中文编码搜索"), nil, userHeaders)
	if recGbkSearch.Code != http.StatusOK || !strings.Contains(recGbkSearch.Body.String(), "gbk-doc.md") {
		t.Fatalf("expected GBK search hit, got %d: %s", recGbkSearch.Code, recGbkSearch.Body.String())
	}
}
