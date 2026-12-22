package main

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

const (
	maxDirItems        = 1000
	maxSearchDepth     = 8
	maxSearchFiles     = 600
	maxSearchHits      = 300
	maxSearchFileBytes = 1024 * 1024
)

var markdownExts = map[string]struct{}{
	".md":       {},
	".markdown": {},
	".mdown":    {},
	".mkd":      {},
	".mdx":      {},
	".txt":      {},
}

func isMarkdownFilename(name string) bool {
	_, ok := markdownExts[strings.ToLower(filepath.Ext(name))]
	return ok
}

func convertPathsSafely(trimAPI TrimOpenApiClient, paths []string, language string) map[string]string {
	out := make(map[string]string, len(paths))
	if len(paths) == 0 {
		return out
	}
	if language == "" {
		language = "zh-CN"
	}
	if converted, err := trimAPI.ConvertPath(paths, language); err == nil {
		for _, item := range converted {
			if item.Path != "" && item.SemanticPath != "" {
				out[item.Path] = item.SemanticPath
			}
		}
	}
	for _, p := range paths {
		if _, ok := out[p]; !ok {
			out[p] = filepath.Base(p)
		}
	}
	return out
}

type DirectoryListResult struct {
	DirPath      string           `json:"dirPath"`
	SemanticPath string           `json:"semanticPath"`
	Writable     bool             `json:"writable"`
	Entries      []DirectoryEntry `json:"entries"`
	Truncated    bool             `json:"truncated"`
}

func listDirectoryEntries(
	guard *PathAccessGuard,
	trimAPI TrimOpenApiClient,
	uid int64,
	rawDirPath string,
	language string,
) (DirectoryListResult, error) {
	dirRes, err := guard.AuthorizePathWithOptions(uid, rawDirPath, AuthorizeOptions{
		RequiredOp:               "read",
		AllowSingleFileEntry:     false,
		AllowExistingSingleGrant: false,
		Language:                 language,
	})
	if err != nil {
		return DirectoryListResult{}, err
	}
	dirStat, err := os.Lstat(dirRes.RealPath)
	if err != nil || !dirStat.IsDir() {
		return DirectoryListResult{}, newAppError(http.StatusBadRequest, "NOT_A_DIRECTORY", "指定路径不是目录", nil)
	}

	rawDirents, err := os.ReadDir(dirRes.RealPath)
	if err != nil {
		return DirectoryListResult{}, newAppError(http.StatusInternalServerError, "READ_FAILED", "读取目录失败", nil)
	}

	_, _, allRoots, rootErr := guard.GetAuthorizedRootsStrict(uid)
	if rootErr != nil {
		return DirectoryListResult{}, rootErr
	}

	type candidate struct {
		name     string
		realPath string
		isDir    bool
		isSym    bool
		size     int64
		mtimeMs  int64
	}
	var candidates []candidate

	for _, d := range rawDirents {
		name := d.Name()
		if strings.HasPrefix(name, ".") && name != ".github" {
			continue
		}
		if strings.Contains(name, ".fnos-md-tmp") {
			continue
		}
		childFull := filepath.Join(dirRes.RealPath, name)
		lst, lerr := os.Lstat(childFull)
		if lerr != nil {
			continue
		}
		if lst.Mode()&os.ModeSymlink != 0 {
			real, rerr := filepath.EvalSymlinks(childFull)
			if rerr != nil {
				continue
			}
			inRoot := false
			for _, root := range allRoots {
				if isPathWithinRoot(real, root) {
					inRoot = true
					break
				}
			}
			if !inRoot {
				continue
			}
			rst, serr := os.Stat(real)
			if serr != nil || (!rst.IsDir() && !rst.Mode().IsRegular()) {
				continue
			}
			// Filter non-markdown regular files BEFORE truncation and verify target extension too
			if !rst.IsDir() && (!isMarkdownFilename(name) || !isMarkdownFilename(filepath.Base(real))) {
				continue
			}
			candidates = append(candidates, candidate{
				name:     name,
				realPath: real,
				isDir:    rst.IsDir(),
				isSym:    true,
				size:     rst.Size(),
				mtimeMs:  rst.ModTime().UnixMilli(),
			})
		} else if lst.IsDir() || lst.Mode().IsRegular() {
			// Filter non-markdown regular files BEFORE sorting & truncating to maxDirItems
			if !lst.IsDir() && !isMarkdownFilename(name) {
				continue
			}
			candidates = append(candidates, candidate{
				name:     name,
				realPath: childFull,
				isDir:    lst.IsDir(),
				size:     lst.Size(),
				mtimeMs:  lst.ModTime().UnixMilli(),
			})
		}
	}

	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].isDir != candidates[j].isDir {
			return candidates[i].isDir
		}
		return strings.ToLower(candidates[i].name) < strings.ToLower(candidates[j].name)
	})

	truncated := len(candidates) > maxDirItems
	if truncated {
		candidates = candidates[:maxDirItems]
	}

	childPaths := make([]string, len(candidates))
	for i, c := range candidates {
		childPaths[i] = c.realPath
	}

	acls, aclErr := trimAPI.CheckUserACL(uid, childPaths)
	if aclErr != nil {
		return DirectoryListResult{}, aclErr
	}
	aclMap := make(map[string]AclPermission, len(acls))
	for _, a := range acls {
		aclMap[a.Path] = a
	}

	semanticMap := convertPathsSafely(trimAPI, append([]string{dirRes.RealPath}, childPaths...), language)
	entries := make([]DirectoryEntry, 0, len(candidates))

	for _, c := range candidates {
		acl := aclMap[c.realPath]
		if !acl.Readable {
			continue
		}
		entries = append(entries, DirectoryEntry{
			Name:         c.name,
			Path:         c.realPath,
			SemanticPath: semanticMap[c.realPath],
			IsDirectory:  c.isDir,
			IsMarkdown:   !c.isDir,
			IsSymlink:    c.isSym,
			Size:         c.size,
			MtimeMs:      c.mtimeMs,
			Writable:     acl.Writable,
			Deletable:    acl.Deletable,
		})
	}

	return DirectoryListResult{
		DirPath:      dirRes.RealPath,
		SemanticPath: semanticMap[dirRes.RealPath],
		Writable:     dirRes.ACL.Writable,
		Entries:      entries,
		Truncated:    truncated,
	}, nil
}

type SearchWorkspaceResult struct {
	Hits         []SearchHit `json:"hits"`
	ScannedFiles int         `json:"scannedFiles"`
	SkippedFiles int         `json:"skippedFiles"`
	Truncated    bool        `json:"truncated"`
	Partial      bool        `json:"partial,omitempty"`
}

func searchWorkspaceFiles(
	ctx context.Context,
	guard *PathAccessGuard,
	trimAPI TrimOpenApiClient,
	uid int64,
	rawRootPath, query string,
	useRegex, caseSensitive bool,
	language string,
) (SearchWorkspaceResult, error) {
	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return SearchWorkspaceResult{Hits: []SearchHit{}}, nil
	}
	if len(trimmed) > 200 {
		return SearchWorkspaceResult{}, newAppError(http.StatusBadRequest, "INVALID_QUERY", "搜索词过长", nil)
	}

	pattern := trimmed
	if !useRegex {
		pattern = regexp.QuoteMeta(trimmed)
	}
	if !caseSensitive {
		pattern = "(?i)" + pattern
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return SearchWorkspaceResult{}, newAppError(http.StatusBadRequest, "INVALID_REGEX", "正则表达式语法无效", nil)
	}

	rootRes, err := guard.AuthorizePathWithOptions(uid, rawRootPath, AuthorizeOptions{
		RequiredOp:               "read",
		AllowSingleFileEntry:     false,
		AllowExistingSingleGrant: false,
		Language:                 language,
	})
	if err != nil {
		return SearchWorkspaceResult{}, err
	}
	rootStat, serr := os.Lstat(rootRes.RealPath)
	if serr != nil || !rootStat.IsDir() {
		return SearchWorkspaceResult{}, newAppError(http.StatusBadRequest, "NOT_A_DIRECTORY", "搜索根目录必须是文件夹", nil)
	}

	_, _, allRoots, rootErr := guard.GetAuthorizedRootsStrict(uid)
	if rootErr != nil {
		return SearchWorkspaceResult{}, rootErr
	}

	res := SearchWorkspaceResult{Hits: []SearchHit{}}
	visited := make(map[string]struct{})

	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		if ctx.Err() != nil {
			res.Truncated = true
			return
		}
		if depth > maxSearchDepth || res.ScannedFiles >= maxSearchFiles || len(res.Hits) >= maxSearchHits {
			res.Truncated = true
			return
		}
		if _, seen := visited[dir]; seen {
			return
		}
		visited[dir] = struct{}{}

		dirents, rerr := os.ReadDir(dir)
		if rerr != nil {
			res.SkippedFiles++
			return
		}

		var fileBatch []string
		var subDirCandidates []string
		for _, d := range dirents {
			name := d.Name()
			if strings.HasPrefix(name, ".") || name == "node_modules" {
				continue
			}
			full := filepath.Join(dir, name)
			st, stErr := os.Lstat(full)
			if stErr != nil {
				res.SkippedFiles++
				continue
			}
			if st.Mode()&os.ModeSymlink != 0 {
				continue
			}
			if st.IsDir() {
				for _, root := range allRoots {
					if isPathWithinRoot(full, root) {
						subDirCandidates = append(subDirCandidates, full)
						break
					}
				}
			} else if st.Mode().IsRegular() && isMarkdownFilename(name) {
				if st.Size() > maxSearchFileBytes {
					res.SkippedFiles++
					continue
				}
				fileBatch = append(fileBatch, full)
			}
		}

		if len(fileBatch) > 0 && ctx.Err() == nil {
			acls, aclErr := trimAPI.CheckUserACL(uid, fileBatch)
			if aclErr != nil {
				res.Partial = true
				res.SkippedFiles += len(fileBatch)
			} else {
				readable := make(map[string]bool, len(acls))
				for _, a := range acls {
					if a.Readable {
						readable[a.Path] = true
					}
				}

				for _, fp := range fileBatch {
					if ctx.Err() != nil || res.ScannedFiles >= maxSearchFiles || len(res.Hits) >= maxSearchHits {
						res.Truncated = true
						break
					}
					if !readable[fp] {
						res.SkippedFiles++
						continue
					}
					res.ScannedFiles++
					raw, ferr := os.ReadFile(fp)
					if ferr != nil {
						res.SkippedFiles++
						continue
					}
					// Decode GBK/GB18030/UTF-16/UTF-8-BOM properly before regex matching
					decoded := decodeDocumentBuffer(raw, "")
					lines := strings.Split(decoded.Content, "\n")
					for i, lineText := range lines {
						loc := re.FindStringIndex(lineText)
						if loc != nil {
							preview := strings.TrimSpace(lineText)
							runes := []rune(preview)
							if len(runes) > 160 {
								preview = string(runes[:160])
							}
							res.Hits = append(res.Hits, SearchHit{
								Path:    fp,
								Name:    filepath.Base(fp),
								Line:    i + 1,
								Column:  utf8.RuneCountInString(lineText[:loc[0]]) + 1,
								Preview: preview,
							})
							if len(res.Hits) >= maxSearchHits {
								res.Truncated = true
								break
							}
						}
					}
				}
			}
		}

		// Verify user read ACL on subdirectories BEFORE recursing
		if len(subDirCandidates) > 0 && ctx.Err() == nil {
			dirACLs, dErr := trimAPI.CheckUserACL(uid, subDirCandidates)
			if dErr != nil {
				res.Partial = true
			} else {
				readableDir := make(map[string]bool, len(dirACLs))
				for _, a := range dirACLs {
					if a.Readable {
						readableDir[a.Path] = true
					}
				}
				for _, sub := range subDirCandidates {
					if ctx.Err() != nil || res.ScannedFiles >= maxSearchFiles || len(res.Hits) >= maxSearchHits {
						res.Truncated = true
						break
					}
					if readableDir[sub] {
						walk(sub, depth+1)
					}
				}
			}
		}
	}

	walk(rootRes.RealPath, 0)

	seenPaths := make(map[string]struct{})
	var uniquePaths []string
	for _, h := range res.Hits {
		if _, ok := seenPaths[h.Path]; !ok {
			seenPaths[h.Path] = struct{}{}
			uniquePaths = append(uniquePaths, h.Path)
		}
	}
	semMap := convertPathsSafely(trimAPI, uniquePaths, language)
	for i := range res.Hits {
		res.Hits[i].SemanticPath = semMap[res.Hits[i].Path]
	}

	return res, nil
}
