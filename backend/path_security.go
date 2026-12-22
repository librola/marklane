package main

import (
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

var validFnosVolRe = regexp.MustCompile(`^/vol[0-9]+(?:/|$)`)

func hasControlOrBackslash(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c < 0x20 || c == 0x7f || c == '\\' {
			return true
		}
	}
	return false
}

// decodePathOnce decodes a URI component once and rejects malformed encodings or control bytes.
func decodePathOnce(raw string) (string, error) {
	if raw == "" {
		return "", newAppError(http.StatusBadRequest, "INVALID_PATH", "文件路径不能为空", nil)
	}
	if len(raw) > 4096 {
		return "", newAppError(http.StatusBadRequest, "INVALID_PATH", "文件路径过长", nil)
	}
	decoded, err := url.PathUnescape(raw)
	if err != nil {
		return "", newAppError(http.StatusBadRequest, "INVALID_ENCODING", "文件路径包含非法编码", nil)
	}
	if hasControlOrBackslash(decoded) {
		return "", newAppError(http.StatusBadRequest, "INVALID_PATH", "文件路径包含非法字符", nil)
	}
	return decoded, nil
}

// validateCanonicalPrefix enforces absolute real /vol[0-9]+/ paths (blocks /volume-fake and '..').
func validateCanonicalPrefix(candidate, devStorageRoot string) (string, error) {
	if !strings.HasPrefix(candidate, "/") {
		return "", newAppError(http.StatusBadRequest, "INVALID_PATH", "仅允许绝对路径", nil)
	}
	if hasControlOrBackslash(candidate) {
		return "", newAppError(http.StatusBadRequest, "INVALID_PATH", "路径包含非法字符", nil)
	}
	for _, seg := range strings.Split(candidate, "/") {
		if seg == ".." || seg == "." {
			return "", newAppError(http.StatusBadRequest, "PATH_TRAVERSAL", "路径不得包含相对跳转段", nil)
		}
	}

	cleaned := path.Clean(candidate)
	if devStorageRoot != "" {
		devAbs, err := filepath.Abs(devStorageRoot)
		if err != nil {
			return "", newAppError(http.StatusInternalServerError, "INTERNAL_ERROR", "开发沙箱目录无效", nil)
		}
		if isPathWithinRoot(cleaned, devAbs) {
			return cleaned, nil
		}
		return "", newAppError(http.StatusForbidden, "OUTSIDE_VOLUME", "路径不在开发沙箱允许目录内", nil)
	}

	if !validFnosVolRe.MatchString(cleaned) {
		return "", newAppError(http.StatusForbidden, "OUTSIDE_VOLUME", "仅允许访问真实 /vol* 存储卷路径", nil)
	}
	return cleaned, nil
}

func isPathWithinRoot(realTarget, realRoot string) bool {
	if realTarget == realRoot {
		return true
	}
	prefix := realRoot
	if !strings.HasSuffix(prefix, string(os.PathSeparator)) {
		prefix += string(os.PathSeparator)
	}
	return strings.HasPrefix(realTarget, prefix)
}

func validateSafeEntryName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || trimmed == "." || trimmed == ".." || len(trimmed) > 255 ||
		strings.Contains(trimmed, "/") || hasControlOrBackslash(trimmed) {
		return "", newAppError(http.StatusBadRequest, "INVALID_NAME", "文件名包含非法字符", nil)
	}
	return trimmed, nil
}

type PathAccessGuard struct {
	trimAPI          TrimOpenApiClient
	devStorageRoot   string
	mu               sync.RWMutex
	singleFileGrants map[int64]map[string]struct{}
}

func NewPathAccessGuard(trimAPI TrimOpenApiClient, devStorageRoot string) *PathAccessGuard {
	return &PathAccessGuard{
		trimAPI:          trimAPI,
		devStorageRoot:   devStorageRoot,
		singleFileGrants: make(map[int64]map[string]struct{}),
	}
}

func (g *PathAccessGuard) hasSingleGrant(uid int64, realTarget string) bool {
	g.mu.RLock()
	defer g.mu.RUnlock()
	set, ok := g.singleFileGrants[uid]
	if !ok {
		return false
	}
	_, exists := set[realTarget]
	return exists
}

func (g *PathAccessGuard) registerSingleFileGrant(uid int64, realTarget string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	set, ok := g.singleFileGrants[uid]
	if !ok {
		set = make(map[string]struct{})
		g.singleFileGrants[uid] = set
	}
	if len(set) >= 256 {
		for k := range set {
			delete(set, k)
			break
		}
	}
	set[realTarget] = struct{}{}
}

func (g *PathAccessGuard) CheckSingleACL(uid int64, realPath string) AclPermission {
	perms, err := g.trimAPI.CheckUserACL(uid, []string{realPath})
	if err != nil || len(perms) == 0 {
		return AclPermission{Path: realPath}
	}
	return perms[0]
}

func (g *PathAccessGuard) GetAuthorizedRoots(uid int64) (userRoots, sharedRoots, allRoots []string) {
	rawUser, _ := g.trimAPI.GetUserAccessibleFolders(uid)
	rawShared, _ := g.trimAPI.GetSharedAccessibleFolders()

	resolveValid := func(items []string) []string {
		seen := make(map[string]struct{})
		var out []string
		for _, item := range items {
			norm, err := validateCanonicalPrefix(item, g.devStorageRoot)
			if err != nil {
				continue
			}
			real, err := filepath.EvalSymlinks(norm)
			if err != nil {
				continue
			}
			if _, err := validateCanonicalPrefix(real, g.devStorageRoot); err != nil {
				continue
			}
			if _, dup := seen[real]; !dup {
				seen[real] = struct{}{}
				out = append(out, real)
			}
		}
		return out
	}

	userRoots = resolveValid(rawUser)
	sharedRoots = resolveValid(rawShared)

	seenAll := make(map[string]struct{})
	for _, r := range append(append([]string{}, userRoots...), sharedRoots...) {
		if _, ok := seenAll[r]; !ok {
			seenAll[r] = struct{}{}
			allRoots = append(allRoots, r)
		}
	}
	return userRoots, sharedRoots, allRoots
}

type AuthorizedPathResult struct {
	RealPath         string
	ACL              AclPermission
	WithinFolderRoot bool
}

// AuthorizeExistingPath validates volume prefix, resolves symlinks, checks authorized roots
// (or ephemeral single-file entry grant), and strictly enforces per-user ACL.
func (g *PathAccessGuard) AuthorizeExistingPath(
	uid int64,
	rawPath string,
	requiredOp string,
	allowSingleFileEntry bool,
) (AuthorizedPathResult, error) {
	norm, err := validateCanonicalPrefix(rawPath, g.devStorageRoot)
	if err != nil {
		return AuthorizedPathResult{}, err
	}
	realTarget, err := filepath.EvalSymlinks(norm)
	if err != nil {
		return AuthorizedPathResult{}, newAppError(http.StatusNotFound, "NOT_FOUND", "路径不存在或无法访问", nil)
	}
	if _, err := validateCanonicalPrefix(realTarget, g.devStorageRoot); err != nil {
		return AuthorizedPathResult{}, err
	}

	_, _, allRoots := g.GetAuthorizedRoots(uid)
	withinFolder := false
	for _, root := range allRoots {
		if isPathWithinRoot(realTarget, root) {
			withinFolder = true
			break
		}
	}
	hasSingle := g.hasSingleGrant(uid, realTarget)

	if !withinFolder && !hasSingle {
		if allowSingleFileEntry {
			entryACL := g.CheckSingleACL(uid, realTarget)
			if !entryACL.Readable {
				return AuthorizedPathResult{}, newAppError(http.StatusForbidden, "ACL_DENIED", "当前用户无权访问该文件", nil)
			}
			g.registerSingleFileGrant(uid, realTarget)
			if err := requireACLOp(entryACL, requiredOp); err != nil {
				return AuthorizedPathResult{}, err
			}
			return AuthorizedPathResult{RealPath: realTarget, ACL: entryACL, WithinFolderRoot: false}, nil
		}
		return AuthorizedPathResult{}, newAppError(http.StatusForbidden, "NOT_AUTHORIZED", "路径不在已授权目录范围内", map[string]any{
			"parentDir": filepath.Dir(realTarget),
		})
	}

	acl := g.CheckSingleACL(uid, realTarget)
	if err := requireACLOp(acl, requiredOp); err != nil {
		return AuthorizedPathResult{}, err
	}
	return AuthorizedPathResult{RealPath: realTarget, ACL: acl, WithinFolderRoot: withinFolder}, nil
}

func requireACLOp(acl AclPermission, requiredOp string) error {
	switch requiredOp {
	case "read":
		if !acl.Readable {
			return newAppError(http.StatusForbidden, "ACL_DENIED", "当前用户无读取权限", nil)
		}
	case "write":
		if !acl.Writable {
			return newAppError(http.StatusForbidden, "ACL_DENIED", "当前用户无写入权限", nil)
		}
	case "delete":
		if !acl.Deletable {
			return newAppError(http.StatusForbidden, "ACL_DENIED", "当前用户无删除权限", nil)
		}
	}
	return nil
}

// AuthorizeNewChildPath verifies writable authorized parent directory and safe child name.
func (g *PathAccessGuard) AuthorizeNewChildPath(uid int64, parentRaw, entryName string) (realParent, targetPath string, err error) {
	safeName, err := validateSafeEntryName(entryName)
	if err != nil {
		return "", "", err
	}
	parentRes, err := g.AuthorizeExistingPath(uid, parentRaw, "write", false)
	if err != nil {
		return "", "", err
	}
	st, err := os.Lstat(parentRes.RealPath)
	if err != nil || !st.IsDir() {
		return "", "", newAppError(http.StatusBadRequest, "NOT_A_DIRECTORY", "父路径不是目录", nil)
	}

	target := filepath.Join(parentRes.RealPath, safeName)
	if existing, lerr := os.Lstat(target); lerr == nil && existing.Mode()&os.ModeSymlink != 0 {
		return "", "", newAppError(http.StatusForbidden, "SYMLINK_BLOCKED", "目标位置存在符号链接，已拒绝写入", nil)
	}
	return parentRes.RealPath, target, nil
}
