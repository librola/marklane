package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	defaultTrimSocketPath = "/var/run/trim_open_gateway_apiscope.socket"
	trimAPIEndpoint       = "/api/v1/trimapp"
	maxTrimResponseBytes  = 2 * 1024 * 1024
	trimPathBatchSize     = 100
)

var allowedTrimRequests = map[string]struct{}{
	"trim.system.getPlatformConfig":        {},
	"trim.file.getSharedAccessibleFolders": {},
	"trim.file.delSharedAccessibleFolder":  {},
	"trim.file.getUserAccessibleFolders":   {},
	"trim.file.delUserAccessibleFolder":    {},
	"trim.file.checkUserACL":               {},
	"trim.file.convertPath":                {},
}

func randomHexID(numBytes int) string {
	b := make([]byte, numBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

type UnixSocketTrimClient struct {
	appName    string
	socketPath string
	httpClient *http.Client
}

func NewUnixSocketTrimClient(appName, socketPath string) *UnixSocketTrimClient {
	if socketPath == "" {
		socketPath = defaultTrimSocketPath
	}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socketPath)
		},
	}
	return &UnixSocketTrimClient{
		appName:    appName,
		socketPath: socketPath,
		httpClient: &http.Client{
			Transport: transport,
			Timeout:   10 * time.Second,
		},
	}
}

// callTrimAPI sends a whitelisted Open API request through the fnOS Unix Socket.
// Always reads TRIM_API_TOKEN directly from process environment without caching or logging.
func (c *UnixSocketTrimClient) callTrimAPI(reqName string, data map[string]any, out any) error {
	if c.appName == "" {
		return fmt.Errorf("appName must be non-empty")
	}
	if _, ok := allowedTrimRequests[reqName]; !ok {
		return &TrimApiError{
			HTTPStatus: http.StatusBadRequest,
			Message:    "Unsupported or non-whitelisted req: " + reqName,
		}
	}

	token := os.Getenv("TRIM_API_TOKEN")
	if token == "" {
		return &TrimApiError{
			HTTPStatus: http.StatusUnauthorized,
			Code:       200004,
			Message:    "Trim Open API token is unavailable",
		}
	}

	reqID := randomHexID(16)
	if data == nil {
		data = map[string]any{}
	}
	bodyBytes, err := json.Marshal(map[string]any{
		"reqId":   reqID,
		"req":     reqName,
		"appName": c.appName,
		"data":    data,
	})
	if err != nil {
		return err
	}

	httpReq, err := http.NewRequestWithContext(
		context.Background(),
		http.MethodPost,
		"http://unix"+trimAPIEndpoint,
		bytes.NewReader(bodyBytes),
	)
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+token)

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		log.Printf("[trim-api] socket transport error req=%s reqId=%s: %v", reqName, reqID, err)
		return &TrimApiError{
			HTTPStatus: http.StatusBadGateway,
			ReqID:      reqID,
			Message:    "Trim API socket error",
		}
	}
	defer resp.Body.Close()

	limited := io.LimitReader(resp.Body, maxTrimResponseBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		return &TrimApiError{HTTPStatus: http.StatusBadGateway, ReqID: reqID, Message: "Failed reading Trim API response"}
	}
	if len(raw) > maxTrimResponseBytes {
		return &TrimApiError{HTTPStatus: http.StatusBadGateway, ReqID: reqID, Message: "Trim API response exceeded limit"}
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		if resp.StatusCode >= 200 && resp.StatusCode < 300 && out == nil {
			return nil
		}
		return &TrimApiError{HTTPStatus: http.StatusBadGateway, ReqID: reqID, Message: "Trim API returned empty response"}
	}

	var envelope struct {
		ReqID string          `json:"reqId"`
		Code  int             `json:"code"`
		Msg   string          `json:"msg"`
		Data  json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return &TrimApiError{HTTPStatus: resp.StatusCode, ReqID: reqID, Message: "Trim API returned invalid JSON"}
	}

	finalReqID := envelope.ReqID
	if finalReqID == "" {
		finalReqID = reqID
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := envelope.Msg
		if msg == "" {
			msg = "Trim API HTTP error"
		}
		return &TrimApiError{HTTPStatus: resp.StatusCode, Code: envelope.Code, ReqID: finalReqID, Message: msg}
	}

	if envelope.Code != 0 {
		msg := envelope.Msg
		if msg == "" {
			msg = "Trim API business error"
		}
		return &TrimApiError{HTTPStatus: resp.StatusCode, Code: envelope.Code, ReqID: finalReqID, Message: msg}
	}

	trimmedData := bytes.TrimSpace(envelope.Data)
	if out != nil && len(trimmedData) > 0 && !bytes.Equal(trimmedData, []byte("null")) {
		if err := json.Unmarshal(trimmedData, out); err != nil {
			return &TrimApiError{HTTPStatus: resp.StatusCode, ReqID: finalReqID, Message: "Failed decoding Trim API payload"}
		}
	}
	return nil
}

func (c *UnixSocketTrimClient) GetPlatformConfig() (PlatformConfig, error) {
	var cfg PlatformConfig
	err := c.callTrimAPI("trim.system.getPlatformConfig", map[string]any{}, &cfg)
	return cfg, err
}

func (c *UnixSocketTrimClient) GetSharedAccessibleFolders() ([]string, error) {
	var res struct {
		Paths []string `json:"paths"`
	}
	if err := c.callTrimAPI("trim.file.getSharedAccessibleFolders", map[string]any{}, &res); err != nil {
		return nil, err
	}
	return res.Paths, nil
}

func (c *UnixSocketTrimClient) DelSharedAccessibleFolder(targetPath string) error {
	return c.callTrimAPI("trim.file.delSharedAccessibleFolder", map[string]any{"path": targetPath}, nil)
}

func (c *UnixSocketTrimClient) GetUserAccessibleFolders(uid int64) ([]string, error) {
	var res struct {
		Paths []string `json:"paths"`
	}
	if err := c.callTrimAPI("trim.file.getUserAccessibleFolders", map[string]any{"uid": uid}, &res); err != nil {
		return nil, err
	}
	return res.Paths, nil
}

func (c *UnixSocketTrimClient) DelUserAccessibleFolder(uid int64, targetPath string) error {
	return c.callTrimAPI("trim.file.delUserAccessibleFolder", map[string]any{"uid": uid, "path": targetPath}, nil)
}

func (c *UnixSocketTrimClient) CheckUserACL(uid int64, paths []string) ([]AclPermission, error) {
	if len(paths) == 0 {
		return []AclPermission{}, nil
	}
	byPath := make(map[string]AclPermission, len(paths))
	for start := 0; start < len(paths); start += trimPathBatchSize {
		end := start + trimPathBatchSize
		if end > len(paths) {
			end = len(paths)
		}
		chunk := paths[start:end]
		var raw []AclPermission
		if err := c.callTrimAPI("trim.file.checkUserACL", map[string]any{"uid": uid, "path": chunk}, &raw); err != nil {
			return nil, err
		}
		for _, item := range raw {
			cleanKey := path.Clean(item.Path)
			byPath[cleanKey] = item
		}
	}
	out := make([]AclPermission, len(paths))
	for i, p := range paths {
		if item, ok := byPath[path.Clean(p)]; ok {
			out[i] = item
		} else {
			out[i] = AclPermission{Path: p}
		}
	}
	return out, nil
}

func (c *UnixSocketTrimClient) ConvertPath(paths []string, language string) ([]SemanticPathItem, error) {
	if len(paths) == 0 {
		return []SemanticPathItem{}, nil
	}
	if language == "" {
		language = "zh-CN"
	}
	out := make([]SemanticPathItem, 0, len(paths))
	for start := 0; start < len(paths); start += trimPathBatchSize {
		end := start + trimPathBatchSize
		if end > len(paths) {
			end = len(paths)
		}
		var chunkOut []SemanticPathItem
		if err := c.callTrimAPI("trim.file.convertPath", map[string]any{
			"path":     paths[start:end],
			"language": language,
		}, &chunkOut); err != nil {
			return nil, err
		}
		out = append(out, chunkOut...)
	}
	return out, nil
}

// DevMockTrimClient simulates fnOS Open APIs strictly when launched with explicit --dev.
type DevMockTrimClient struct {
	mu           sync.RWMutex
	personalRoot string
	sharedRoot   string
	userFolders  map[int64]map[string]struct{}
	sharedSet    map[string]struct{}
}

func NewDevMockTrimClient(storageRoot string) *DevMockTrimClient {
	personalRoot := filepath.Join(storageRoot, "notes")
	sharedRoot := filepath.Join(storageRoot, "shared-readonly")
	return &DevMockTrimClient{
		personalRoot: personalRoot,
		sharedRoot:   sharedRoot,
		userFolders: map[int64]map[string]struct{}{
			1000: {personalRoot: {}},
		},
		sharedSet: map[string]struct{}{
			sharedRoot: {},
		},
	}
}

func (m *DevMockTrimClient) GetPlatformConfig() (PlatformConfig, error) {
	return PlatformConfig{SystemLanguage: "zh-CN", SystemVersion: "1.2.1200-dev"}, nil
}

func (m *DevMockTrimClient) GetSharedAccessibleFolders() ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]string, 0, len(m.sharedSet))
	for p := range m.sharedSet {
		out = append(out, p)
	}
	return out, nil
}

func (m *DevMockTrimClient) DelSharedAccessibleFolder(targetPath string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.sharedSet, targetPath)
	return nil
}

func (m *DevMockTrimClient) GetUserAccessibleFolders(uid int64) ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	set := m.userFolders[uid]
	out := make([]string, 0, len(set))
	for p := range set {
		out = append(out, p)
	}
	return out, nil
}

func (m *DevMockTrimClient) DelUserAccessibleFolder(uid int64, targetPath string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if set, ok := m.userFolders[uid]; ok {
		delete(set, targetPath)
	}
	return nil
}

func (m *DevMockTrimClient) CheckUserACL(_ int64, paths []string) ([]AclPermission, error) {
	out := make([]AclPermission, 0, len(paths))
	for _, p := range paths {
		if _, err := os.Stat(p); err != nil {
			out = append(out, AclPermission{Path: p})
			continue
		}
		isReadOnly := isPathWithinRoot(p, m.sharedRoot)
		out = append(out, AclPermission{
			Path:      p,
			Readable:  true,
			Writable:  !isReadOnly,
			Deletable: !isReadOnly,
		})
	}
	return out, nil
}

func (m *DevMockTrimClient) ConvertPath(paths []string, language string) ([]SemanticPathItem, error) {
	isZh := strings.HasPrefix(strings.ToLower(language), "zh")
	out := make([]SemanticPathItem, 0, len(paths))
	for _, p := range paths {
		switch {
		case isPathWithinRoot(p, m.personalRoot):
			rel, _ := filepath.Rel(m.personalRoot, p)
			prefix := "My Files/Notes"
			if isZh {
				prefix = "我的文件/笔记库"
			}
			sem := prefix
			if rel != "" && rel != "." {
				sem = prefix + "/" + filepath.ToSlash(rel)
			}
			out = append(out, SemanticPathItem{Path: p, SemanticPath: sem})
		case isPathWithinRoot(p, m.sharedRoot):
			rel, _ := filepath.Rel(m.sharedRoot, p)
			prefix := "Shared/ReadOnly"
			if isZh {
				prefix = "共享文档/只读参考"
			}
			sem := prefix
			if rel != "" && rel != "." {
				sem = prefix + "/" + filepath.ToSlash(rel)
			}
			out = append(out, SemanticPathItem{Path: p, SemanticPath: sem})
		default:
			out = append(out, SemanticPathItem{Path: p, SemanticPath: filepath.Base(p)})
		}
	}
	return out, nil
}
