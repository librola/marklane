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
	"time"
)

var (
	validFnosVolRe     = regexp.MustCompile(`^/vol[0-9]+(?:/|$)`)
	blockedFnosMetaRe  = regexp.MustCompile(`^/vol[0-9]+/@`)
	invalidEntryCharRe = regexp.MustCompile(`[<>:"|?*]`)
)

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

// validateCanonicalPrefix enforces absolute real /vol[0-9]+/ paths (blocks /volume-fake, /vol*/@*, and '..').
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
	if blockedFnosMetaRe.MatchString(cleaned) {
		return "", newAppError(http.StatusForbidden, "OUTSIDE_VOLUME", "禁止访问存储卷系统元数据目录", nil)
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
		strings.HasPrefix(trimmed, ".") || strings.HasSuffix(trimmed, ".") ||
		strings.Contains(trimmed, "/") || strings.Contains(trimmed, ".fnos-md-tmp") ||
		hasControlOrBackslash(trimmed) || invalidEntryCharRe.MatchString(trimmed) {
		return "", newAppError(http.StatusBadRequest, "INVALID_NAME", "文件名包含非法字符（不支持前导/尾随点号或特殊符号）", nil)
	}
	return trimmed, nil
}

type PathAccessGuard struct {
	trimAPI          TrimOpenApiClient
	devStorageRoot   string
	mu               sync.RWMutex
	singleFileGrants map[int64]map[string]time.Time
}

func NewPathAccessGuard(trimAPI TrimOpenApiClient, devStorageRoot string) *PathAccessGuard {
	return &PathAccessGuard{
		trimAPI:          trimAPI,
		devStorageRoot:   devStorageRoot,
		singleFileGrants: make(map[int64]map[string]time.Time),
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
		set = make(map[string]time.Time)
		g.singleFileGrants[uid] = set
	}
	now := time.Now()
	if _, exists := set[realTarget]; !exists && len(set) >= 256 {
		// Evict least-recently-used grant instead of random map entry
		var oldestKey string
		var oldestTime time.Time
		for k, ts := range set {
			if oldestKey == "" || ts.Before(oldestTime) {
				oldestKey = k
				oldestTime = ts
			}
		}
		if oldestKey != "" {
			delete(set, oldestKey)
		}
	}
	set[realTarget] = now
}

func (g *PathAccessGuard) RevokeSingleFileGrant(uid int64, realTarget string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if set, ok := g.singleFileGrants[uid]; ok {
		delete(set, realTarget)
	}
}

func (g *PathAccessGuard) CheckSingleACLStrict(uid int64, realPath string) (AclPermission, error) {
	perms, err := g.trimAPI.CheckUserACL(uid, []string{realPath})
	if err != nil {
		return AclPermission{Path: realPath}, err
	}
	if len(perms) == 0 {
		return AclPermission{Path: realPath}, nil
	}
	return perms[0], nil
}

func (g *PathAccessGuard) CheckSingleACL(uid int64, realPath string) AclPermission {
	perm, err := g.CheckSingleACLStrict(uid, realPath)
	if err != nil {
		return AclPermission{Path: realPath}
	}
	return perm
}

func (g *PathAccessGuard) GetAuthorizedRootsStrict(uid int64) (userRoots, sharedRoots, allRoots []string, err error) {
	rawUser, uErr := g.trimAPI.GetUserAccessibleFolders(uid)
	rawShared, sErr := g.trimAPI.GetSharedAccessibleFolders()
	if uErr != nil && sErr != nil {
		return nil, nil, nil, uErr
	}

	resolveValid := func(items []string) []string {
		seen := make(map[string]struct{})
		var out []string
		for _, item := range items {
			norm, perr := validateCanonicalPrefix(item, g.devStorageRoot)
			if perr != nil {
				continue
			}
			real, rerr := filepath.EvalSymlinks(norm)
			if rerr != nil {
				continue
			}
			if _, verr := validateCanonicalPrefix(real, g.devStorageRoot); verr != nil {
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
	return userRoots, sharedRoots, allRoots, nil
}

func (g *PathAccessGuard) GetAuthorizedRoots(uid int64) (userRoots, sharedRoots, allRoots []string) {
	u, s, a, _ := g.GetAuthorizedRootsStrict(uid)
	return u, s, a
}

type AuthorizedPathResult struct {
	RealPath         string
	ACL              AclPermission
	WithinFolderRoot bool
	IsRootFolder     bool
}

type AuthorizeOptions struct {
	RequiredOp               string
	AllowSingleFileEntry     bool
	AllowExistingSingleGrant bool
	RejectSymlinkLeaf        bool
	Language                 string
}

// AuthorizePathWithOptions validates volume prefix, optionally blocks leaf symlinks,
// resolves symlinks, distinguishes EACCES (unauthorized parent folder) from 404,
// checks authorized roots (or strictly-scoped single-file grant), and enforces user ACL.
func (g *PathAccessGuard) AuthorizePathWithOptions(
	uid int64,
	rawPath string,
	opts AuthorizeOptions,
) (AuthorizedPathResult, error) {
	norm, err := validateCanonicalPrefix(rawPath, g.devStorageRoot)
	if err != nil {
		return AuthorizedPathResult{}, err
	}

	if opts.RejectSymlinkLeaf {
		if lst, lerr := os.Lstat(norm); lerr == nil && lst.Mode()&os.ModeSymlink != 0 {
			return AuthorizedPathResult{}, newAppError(http.StatusForbidden, "SYMLINK_BLOCKED", "拒绝直接修改、重命名或删除符号链接", nil)
		}
	}

	realTarget, err := filepath.EvalSymlinks(norm)
	if err != nil {
		if os.IsPermission(err) {
			parentDir := filepath.Dir(norm)
			semMap := convertPathsSafely(g.trimAPI, []string{parentDir}, opts.Language)
			return AuthorizedPathResult{}, newAppError(
				http.StatusForbidden,
				"NOT_AUTHORIZED",
				"该文件所在目录尚未授权给应用，请先授权目录后再打开",
				map[string]any{
					"parentDir":         parentDir,
					"semanticParentDir": semMap[parentDir],
				},
			)
		}
		return AuthorizedPathResult{}, newAppError(http.StatusNotFound, "NOT_FOUND", "路径不存在或无法访问", nil)
	}
	if _, err := validateCanonicalPrefix(realTarget, g.devStorageRoot); err != nil {
		return AuthorizedPathResult{}, err
	}

	_, _, allRoots, rootErr := g.GetAuthorizedRootsStrict(uid)
	if rootErr != nil {
		return AuthorizedPathResult{}, rootErr
	}

	withinFolder := false
	isRootFolder := false
	for _, root := range allRoots {
		if realTarget == root {
			withinFolder = true
			isRootFolder = true
			break
		}
		if isPathWithinRoot(realTarget, root) {
			withinFolder = true
			break
		}
	}

	hasSingle := opts.AllowExistingSingleGrant && g.hasSingleGrant(uid, realTarget)

	if !withinFolder && !hasSingle {
		if opts.AllowSingleFileEntry {
			st, serr := os.Lstat(realTarget)
			if serr != nil || !st.Mode().IsRegular() || !isMarkdownFilename(filepath.Base(realTarget)) {
				parentDir := filepath.Dir(realTarget)
				semMap := convertPathsSafely(g.trimAPI, []string{parentDir}, opts.Language)
				return AuthorizedPathResult{}, newAppError(
					http.StatusForbidden,
					"NOT_AUTHORIZED",
					"单文件入口仅支持打开普通 Markdown / 文本文件，目录访问请先授权文件夹",
					map[string]any{
						"parentDir":         parentDir,
						"semanticParentDir": semMap[parentDir],
					},
				)
			}

			entryACL, aclErr := g.CheckSingleACLStrict(uid, realTarget)
			if aclErr != nil {
				return AuthorizedPathResult{}, aclErr
			}
			if !entryACL.Readable {
				// Directory is NOT yet authorized to the app: on fnOS, trim.file.checkUserACL may return
				// readable=false before folder authorization is granted. Prompt folder authorization first;
				// genuine user ACL denials will still be enforced once the directory is authorized.
				parentDir := filepath.Dir(realTarget)
				semMap := convertPathsSafely(g.trimAPI, []string{parentDir}, opts.Language)
				return AuthorizedPathResult{}, newAppError(
					http.StatusForbidden,
					"NOT_AUTHORIZED",
					"该文件所在目录尚未授权给应用，请先授权目录后再打开",
					map[string]any{
						"parentDir":         parentDir,
						"semanticParentDir": semMap[parentDir],
					},
				)
			}
			if err := requireACLOp(entryACL, opts.RequiredOp); err != nil {
				return AuthorizedPathResult{}, err
			}
			// Verify the app process actually has OS read permission before granting single-file access.
			// On fnOS, lstat/EvalSymlinks can succeed on traversable parent dirs even when the file's
			// POSIX ACL has not been granted to the app user yet (os.Open returns EACCES).
			if opts.RequiredOp == "read" {
				probe, perr := os.Open(realTarget)
				if perr != nil {
					if os.IsPermission(perr) {
						parentDir := filepath.Dir(realTarget)
						semMap := convertPathsSafely(g.trimAPI, []string{parentDir}, opts.Language)
						return AuthorizedPathResult{}, newAppError(
							http.StatusForbidden,
							"NOT_AUTHORIZED",
							"应用暂未获得该文件所在目录的读取授权，请先授权目录后再打开",
							map[string]any{
								"parentDir":         parentDir,
								"semanticParentDir": semMap[parentDir],
							},
						)
					}
				} else {
					_ = probe.Close()
				}
			}
			g.registerSingleFileGrant(uid, realTarget)
			return AuthorizedPathResult{
				RealPath:         realTarget,
				ACL:              entryACL,
				WithinFolderRoot: false,
				IsRootFolder:     false,
			}, nil
		}

		parentDir := filepath.Dir(realTarget)
		semMap := convertPathsSafely(g.trimAPI, []string{parentDir}, opts.Language)
		return AuthorizedPathResult{}, newAppError(http.StatusForbidden, "NOT_AUTHORIZED", "路径不在已授权目录范围内", map[string]any{
			"parentDir":         parentDir,
			"semanticParentDir": semMap[parentDir],
		})
	}

	acl, aclErr := g.CheckSingleACLStrict(uid, realTarget)
	if aclErr != nil {
		return AuthorizedPathResult{}, aclErr
	}
	if err := requireACLOp(acl, opts.RequiredOp); err != nil {
		return AuthorizedPathResult{}, err
	}
	return AuthorizedPathResult{
		RealPath:         realTarget,
		ACL:              acl,
		WithinFolderRoot: withinFolder,
		IsRootFolder:     isRootFolder,
	}, nil
}

// AuthorizeExistingPath is a convenience wrapper retained for tests and read-only callers.
func (g *PathAccessGuard) AuthorizeExistingPath(
	uid int64,
	rawPath string,
	requiredOp string,
	allowSingleFileEntry bool,
) (AuthorizedPathResult, error) {
	return g.AuthorizePathWithOptions(uid, rawPath, AuthorizeOptions{
		RequiredOp:               requiredOp,
		AllowSingleFileEntry:     allowSingleFileEntry,
		AllowExistingSingleGrant: allowSingleFileEntry,
	})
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

// AuthorizeNewChildPath verifies writable authorized parent directory (never a single-file grant) and safe child name.
func (g *PathAccessGuard) AuthorizeNewChildPath(uid int64, parentRaw, entryName string) (realParent, targetPath string, err error) {
	safeName, err := validateSafeEntryName(entryName)
	if err != nil {
		return "", "", err
	}
	parentRes, err := g.AuthorizePathWithOptions(uid, parentRaw, AuthorizeOptions{
		RequiredOp:               "write",
		AllowSingleFileEntry:     false,
		AllowExistingSingleGrant: false,
	})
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
