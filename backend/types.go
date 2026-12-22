package main

import (
	"fmt"
	"net/http"
)

type TrimUserContext struct {
	UID      int64
	Username string
	IsAdmin  bool
}

type AclPermission struct {
	Path      string `json:"path"`
	Readable  bool   `json:"readable"`
	Writable  bool   `json:"writable"`
	Deletable bool   `json:"deletable"`
}

type SemanticPathItem struct {
	Path         string `json:"path"`
	SemanticPath string `json:"semanticPath"`
}

type PlatformConfig struct {
	SystemLanguage string `json:"systemLanguage,omitempty"`
	SystemVersion  string `json:"systemVersion,omitempty"`
}

type TrimOpenApiClient interface {
	GetPlatformConfig() (PlatformConfig, error)
	GetSharedAccessibleFolders() ([]string, error)
	DelSharedAccessibleFolder(targetPath string) error
	GetUserAccessibleFolders(uid int64) ([]string, error)
	DelUserAccessibleFolder(uid int64, targetPath string) error
	CheckUserACL(uid int64, paths []string) ([]AclPermission, error)
	ConvertPath(paths []string, language string) ([]SemanticPathItem, error)
}

type DirectoryEntry struct {
	Name         string `json:"name"`
	Path         string `json:"path"`
	SemanticPath string `json:"semanticPath"`
	IsDirectory  bool   `json:"isDirectory"`
	IsMarkdown   bool   `json:"isMarkdown"`
	IsSymlink    bool   `json:"isSymlink"`
	Size         int64  `json:"size"`
	MtimeMs      int64  `json:"mtimeMs"`
	Writable     bool   `json:"writable"`
	Deletable    bool   `json:"deletable"`
}

type SearchHit struct {
	Path         string `json:"path"`
	SemanticPath string `json:"semanticPath"`
	Name         string `json:"name"`
	Line         int    `json:"line"`
	Column       int    `json:"column"`
	Preview      string `json:"preview"`
}

type HistorySnapshotMeta struct {
	ID         string `json:"id"`
	CreatedAt  int64  `json:"createdAt"`
	Reason     string `json:"reason"`
	SHA256     string `json:"sha256"`
	ByteLength int    `json:"byteLength"`
	LineCount  int    `json:"lineCount"`
	Summary    string `json:"summary"`
}

type ServerConfig struct {
	AppName        string
	GatewayPrefix  string
	WwwDir         string
	DataDir        string
	EtcDir         string
	TmpDir         string
	DevMode        bool
	DevStorageRoot string
	TrimAPI        TrimOpenApiClient
}

// AppError represents a structured HTTP error returned to the frontend.
type AppError struct {
	Status  int
	Code    string
	Message string
	Details map[string]any
}

func (e *AppError) Error() string {
	return fmt.Sprintf("%s (%d): %s", e.Code, e.Status, e.Message)
}

func newAppError(status int, code, msg string, details map[string]any) *AppError {
	return &AppError{Status: status, Code: code, Message: msg, Details: details}
}

type FileConflictError struct {
	DiskSHA256  string
	DiskContent string
	DiskMtimeMs int64
}

func (e *FileConflictError) Error() string {
	return "文件已被外部程序或其他设备修改，已阻止静默覆盖"
}

type TrimApiError struct {
	HTTPStatus int
	Code       int
	ReqID      string
	Message    string
}

func (e *TrimApiError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return http.StatusText(e.HTTPStatus)
}
