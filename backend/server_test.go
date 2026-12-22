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

	trimClient := NewUnixSocketTrimClient("fnos-md-editor", mockSocket)

	// Non-whitelisted req must be rejected client-side
	if err := trimClient.callTrimAPI("trim.evil.exec", nil, nil); err == nil {
		t.Fatal("non-whitelisted Trim API req must be rejected")
	}

	app := NewAppServer(ServerConfig{
		AppName:        "fnos-md-editor",
		GatewayPrefix:  "/app/fnos-md-editor",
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
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		return rec
	}

	// 1. Health check works without auth
	if rec := doReq(http.MethodGet, "/app/fnos-md-editor/health", nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("expected health 200, got %d", rec.Code)
	}

	// 2. Missing X-Trim-Userid returns 401
	if rec := doReq(http.MethodGet, "/app/fnos-md-editor/api/me", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without header, got %d", rec.Code)
	}

	userHeaders := map[string]string{
		"X-Trim-Userid":   "1000",
		"X-Trim-Isadmin":  "0",
		"X-Trim-Username": "alice",
	}

	// 3. Regular user cannot delete shared folder
	if rec := doReq(http.MethodDelete, "/app/fnos-md-editor/api/roots/shared", map[string]any{"path": sharedDir}, userHeaders); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-admin shared root delete, got %d", rec.Code)
	}

	// 4. Read-only shared doc opens as read-only and blocks PUT
	sharedDoc := filepath.Join(sharedDir, "guide.md")
	recOpenRo := doReq(http.MethodGet, "/app/fnos-md-editor/api/file?path="+url.QueryEscape(sharedDoc), nil, userHeaders)
	if recOpenRo.Code != http.StatusOK {
		t.Fatalf("expected 200 opening read-only doc, got %d: %s", recOpenRo.Code, recOpenRo.Body.String())
	}
	if recPutRo := doReq(http.MethodPut, "/app/fnos-md-editor/api/file", map[string]any{
		"path": sharedDoc, "content": "hack", "encoding": "utf-8", "lineEnding": "LF",
	}, userHeaders); recPutRo.Code != http.StatusForbidden {
		t.Fatalf("expected 403 writing read-only doc, got %d", recPutRo.Code)
	}

	// 5. Writable doc open -> atomic save -> Time Machine -> full-text search
	helloDoc := filepath.Join(userNotesDir, "hello.md")
	recOpen := doReq(http.MethodGet, "/app/fnos-md-editor/api/file?path="+url.QueryEscape(helloDoc), nil, userHeaders)
	if recOpen.Code != http.StatusOK {
		t.Fatalf("expected 200 opening writable doc, got %d", recOpen.Code)
	}
	var openData map[string]any
	_ = json.Unmarshal(recOpen.Body.Bytes(), &openData)
	sha := openData["sha256"].(string)

	recSave := doReq(http.MethodPut, "/app/fnos-md-editor/api/file", map[string]any{
		"path":           helloDoc,
		"content":        "# 你好飞牛\n\n已更新内容 AlphaBeta\n",
		"encoding":       "utf-8",
		"lineEnding":     "LF",
		"expectedSha256": sha,
	}, userHeaders)
	if recSave.Code != http.StatusOK {
		t.Fatalf("expected 200 saving doc, got %d: %s", recSave.Code, recSave.Body.String())
	}

	recHist := doReq(http.MethodGet, "/app/fnos-md-editor/api/history?path="+url.QueryEscape(helloDoc), nil, userHeaders)
	if recHist.Code != http.StatusOK || !strings.Contains(recHist.Body.String(), "snapshots") {
		t.Fatalf("unexpected history response: %d %s", recHist.Code, recHist.Body.String())
	}

	recSearch := doReq(http.MethodGet, "/app/fnos-md-editor/api/search?root="+url.QueryEscape(userNotesDir)+"&q=AlphaBeta", nil, userHeaders)
	if recSearch.Code != http.StatusOK || !strings.Contains(recSearch.Body.String(), "hello.md") {
		t.Fatalf("unexpected search response: %d %s", recSearch.Code, recSearch.Body.String())
	}

	// 6. SVG image must include sandbox CSP
	recSVG := doReq(http.MethodGet, "/app/fnos-md-editor/api/image?docPath="+url.QueryEscape(helloDoc)+"&src=./diagram.svg", nil, userHeaders)
	if recSVG.Code != http.StatusOK || !strings.Contains(recSVG.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("expected sandboxed SVG 200, got %d csp=%q", recSVG.Code, recSVG.Header().Get("Content-Security-Policy"))
	}

	// 7. Single-file open followed by relative image returns IMAGE_DIR_NOT_AUTHORIZED
	singleDoc := filepath.Join(unauthDir, "single.md")
	recSingle := doReq(http.MethodGet, "/app/fnos-md-editor/api/file?path="+url.QueryEscape(singleDoc)+"&entry=1", nil, userHeaders)
	if recSingle.Code != http.StatusOK {
		t.Fatalf("expected 200 for single-file entry, got %d", recSingle.Code)
	}
	recImgDeny := doReq(http.MethodGet, "/app/fnos-md-editor/api/image?docPath="+url.QueryEscape(singleDoc)+"&src=./pic.png", nil, userHeaders)
	if recImgDeny.Code != http.StatusForbidden || !strings.Contains(recImgDeny.Body.String(), "IMAGE_DIR_NOT_AUTHORIZED") {
		t.Fatalf("expected 403 IMAGE_DIR_NOT_AUTHORIZED, got %d: %s", recImgDeny.Code, recImgDeny.Body.String())
	}
}
