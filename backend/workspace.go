package main

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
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
	dirRes, err := guard.AuthorizeExistingPath(uid, rawDirPath, "read", false)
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

	_, _, allRoots := guard.GetAuthorizedRoots(uid)

	type candidate struct {
		name     string
		realPath string
		isDir    bool
		size     int64
		mtimeMs  int64
	}
	var candidates []candidate

	for _, d := range rawDirents {
		name := d.Name()
		if strings.HasPrefix(name, ".") && name != ".github" {
			continue
		}
		if strings.Contains(name, ".fnos-md-tmp.") {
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
			candidates = append(candidates, candidate{
				name:     name,
				realPath: real,
				isDir:    rst.IsDir(),
				size:     rst.Size(),
				mtimeMs:  rst.ModTime().UnixMilli(),
			})
		} else if lst.IsDir() || lst.Mode().IsRegular() {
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

	acls, _ := trimAPI.CheckUserACL(uid, childPaths)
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
		isMd := !c.isDir && isMarkdownFilename(c.name)
		if !c.isDir && !isMd {
			continue
		}
		entries = append(entries, DirectoryEntry{
			Name:         c.name,
			Path:         c.realPath,
			SemanticPath: semanticMap[c.realPath],
			IsDirectory:  c.isDir,
			IsMarkdown:   isMd,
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
}

func searchWorkspaceFiles(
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

	rootRes, err := guard.AuthorizeExistingPath(uid, rawRootPath, "read", false)
	if err != nil {
		return SearchWorkspaceResult{}, err
	}
	_, _, allRoots := guard.GetAuthorizedRoots(uid)

	res := SearchWorkspaceResult{Hits: []SearchHit{}}
	visited := make(map[string]struct{})

	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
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
		var subDirs []string
		for _, d := range dirents {
			name := d.Name()
			if strings.HasPrefix(name, ".") || name == "node_modules" {
				continue
			}
			full := filepath.Join(dir, name)
			st, serr := os.Lstat(full)
			if serr != nil {
				res.SkippedFiles++
				continue
			}
			if st.Mode()&os.ModeSymlink != 0 {
				continue
			}
			if st.IsDir() {
				for _, root := range allRoots {
					if isPathWithinRoot(full, root) {
						subDirs = append(subDirs, full)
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

		if len(fileBatch) > 0 {
			acls, _ := trimAPI.CheckUserACL(uid, fileBatch)
			readable := make(map[string]bool, len(acls))
			for _, a := range acls {
				if a.Readable {
					readable[a.Path] = true
				}
			}

			for _, fp := range fileBatch {
				if res.ScannedFiles >= maxSearchFiles || len(res.Hits) >= maxSearchHits {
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
				lines := strings.Split(normalizeLineEndingsToLF(string(raw)), "\n")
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
							Column:  loc[0] + 1,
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

		for _, sub := range subDirs {
			if res.ScannedFiles >= maxSearchFiles || len(res.Hits) >= maxSearchHits {
				res.Truncated = true
				break
			}
			walk(sub, depth+1)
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
