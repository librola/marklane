package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"syscall"
)

const (
	maxOpenFileBytes        = 16 * 1024 * 1024
	largeFileThresholdBytes = 2 * 1024 * 1024
)

type pathLockEntry struct {
	mu   sync.Mutex
	refs int
}

var (
	pathLocksMu sync.Mutex
	pathLocks   = make(map[string]*pathLockEntry)
)

func lockFilePath(realPath string) func() {
	pathLocksMu.Lock()
	entry, ok := pathLocks[realPath]
	if !ok {
		entry = &pathLockEntry{}
		pathLocks[realPath] = entry
	}
	entry.refs++
	pathLocksMu.Unlock()

	entry.mu.Lock()
	return func() {
		entry.mu.Unlock()
		pathLocksMu.Lock()
		entry.refs--
		if entry.refs == 0 {
			delete(pathLocks, realPath)
		}
		pathLocksMu.Unlock()
	}
}

type ReadDocumentResult struct {
	DecodedDocument
	MtimeMs       int64
	LargeFileMode bool
}

func readDocumentFile(realPath, explicitEncoding string) (ReadDocumentResult, error) {
	// Lstat before open to reject symlinks/FIFOs/directories without blocking.
	st, err := os.Stat(realPath)
	if err != nil {
		if os.IsPermission(err) {
			return ReadDocumentResult{}, newAppError(http.StatusForbidden, "FS_PERMISSION_DENIED", "应用进程暂无读取该文件的系统权限", nil)
		}
		return ReadDocumentResult{}, newAppError(http.StatusNotFound, "NOT_FOUND", "文件不存在或无法读取", nil)
	}
	if !st.Mode().IsRegular() {
		return ReadDocumentResult{}, newAppError(http.StatusBadRequest, "INVALID_PATH", "目标不是普通文件", nil)
	}
	if st.Size() > maxOpenFileBytes {
		return ReadDocumentResult{}, newAppError(
			http.StatusRequestEntityTooLarge,
			"FILE_TOO_LARGE",
			fmt.Sprintf("文件体积 %.2f MiB 超过编辑上限（16 MiB）", float64(st.Size())/(1024*1024)),
			nil,
		)
	}

	f, err := os.Open(realPath)
	if err != nil {
		if os.IsPermission(err) {
			return ReadDocumentResult{}, newAppError(http.StatusForbidden, "FS_PERMISSION_DENIED", "应用进程暂无读取该文件的系统权限", nil)
		}
		return ReadDocumentResult{}, newAppError(http.StatusInternalServerError, "READ_FAILED", "读取文件失败", nil)
	}
	defer f.Close()

	fst, err := f.Stat()
	if err != nil || !fst.Mode().IsRegular() {
		return ReadDocumentResult{}, newAppError(http.StatusBadRequest, "INVALID_PATH", "目标不是普通文件", nil)
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxOpenFileBytes+1))
	if err != nil {
		return ReadDocumentResult{}, newAppError(http.StatusInternalServerError, "READ_FAILED", "读取文件失败", nil)
	}
	if len(raw) > maxOpenFileBytes {
		return ReadDocumentResult{}, newAppError(
			http.StatusRequestEntityTooLarge,
			"FILE_TOO_LARGE",
			"文件体积超过编辑上限（16 MiB）",
			nil,
		)
	}

	decoded := decodeDocumentBuffer(raw, explicitEncoding)
	return ReadDocumentResult{
		DecodedDocument: decoded,
		MtimeMs:         fst.ModTime().UnixMilli(),
		LargeFileMode:   len(raw) > largeFileThresholdBytes,
	}, nil
}

type AtomicSaveOptions struct {
	RealPath         string
	Content          string
	Encoding         string
	OriginalEncoding string
	HasBOM           *bool
	LineEnding       string
	ExpectedSHA256   string
	ForceOverwrite   bool
	WithinFolderRoot bool
	RecoveryDir      string
	OnCommitted      func(prevBuf []byte)
}

type AtomicSaveResult struct {
	SHA256         string
	ByteLength     int
	MtimeMs        int64
	PreviousBuffer []byte
	AtomicWrite    bool
}

func syncParentDir(dir string) {
	if df, err := os.Open(dir); err == nil {
		_ = df.Sync()
		_ = df.Close()
	}
}

func writeFileInPlaceSafe(realPath string, encoded, prevBuf []byte, recoveryDir string) error {
	var backupPath string
	if len(prevBuf) > 0 && recoveryDir != "" {
		if err := os.MkdirAll(recoveryDir, 0o700); err == nil {
			candidate := filepath.Join(recoveryDir, fmt.Sprintf("inplace-%s.bak", randomHexID(8)))
			if werr := writeFileAtomic(candidate, prevBuf, 0o600); werr == nil {
				backupPath = candidate
			}
		}
	}

	f, err := os.OpenFile(realPath, os.O_WRONLY|os.O_TRUNC, 0)
	if err != nil {
		if backupPath != "" {
			_ = os.Remove(backupPath)
		}
		return err
	}
	writeErr := error(nil)
	if _, werr := f.Write(encoded); werr != nil {
		writeErr = werr
	} else if serr := f.Sync(); serr != nil {
		writeErr = serr
	}
	closeErr := f.Close()
	if writeErr == nil {
		writeErr = closeErr
	}
	if writeErr != nil {
		// Best-effort exact-byte rollback on partial write / ENOSPC
		if len(prevBuf) > 0 {
			if rf, rerr := os.OpenFile(realPath, os.O_WRONLY|os.O_TRUNC, 0); rerr == nil {
				_, rwErr := rf.Write(prevBuf)
				rsErr := rf.Sync()
				rcErr := rf.Close()
				if rwErr == nil && rsErr == nil && rcErr == nil && backupPath != "" {
					_ = os.Remove(backupPath)
				}
			}
		}
		return writeErr
	}
	if backupPath != "" {
		_ = os.Remove(backupPath)
	}
	return nil
}

// atomicSaveDocumentFile serializes saves per file path, verifies disk hash,
// writes a fixed-short adjacent temp file + fsync + atomic rename (with parent dir fsync),
// and falls back cleanly to in-place write when parent directory is non-writable (single-file mode)
// or when preserving hardlinks.
func atomicSaveDocumentFile(opts AtomicSaveOptions) (AtomicSaveResult, error) {
	encoded, err := encodeDocumentContentWithBOM(opts.Content, opts.Encoding, opts.LineEnding, opts.HasBOM)
	if err != nil {
		return AtomicSaveResult{}, err
	}
	if len(encoded) > maxOpenFileBytes {
		return AtomicSaveResult{}, newAppError(http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "保存内容超过 16 MiB 上限", nil)
	}

	unlock := lockFilePath(opts.RealPath)
	defer unlock()

	var prevBuf []byte
	origPerm := os.FileMode(0o644)
	fileExists := false
	hasMultipleLinks := false

	if st, lerr := os.Lstat(opts.RealPath); lerr == nil {
		fileExists = true
		if st.Mode()&os.ModeSymlink != 0 {
			return AtomicSaveResult{}, newAppError(http.StatusForbidden, "SYMLINK_BLOCKED", "拒绝直接覆盖符号链接", nil)
		}
		if !st.Mode().IsRegular() {
			return AtomicSaveResult{}, newAppError(http.StatusBadRequest, "INVALID_PATH", "目标不是普通文件", nil)
		}
		if !opts.ForceOverwrite && opts.ExpectedSHA256 == "" {
			return AtomicSaveResult{}, newAppError(http.StatusBadRequest, "INVALID_PARAMS", "保存已有文件必须提供 expectedSha256 校验值", nil)
		}
		origPerm = st.Mode().Perm()
		if sys, ok := st.Sys().(*syscall.Stat_t); ok && sys.Nlink > 1 {
			hasMultipleLinks = true
		}

		prevBuf, err = os.ReadFile(opts.RealPath)
		if err != nil {
			return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "READ_FAILED", "读取原文件失败", nil)
		}
		diskSHA := sha256Hex(prevBuf)
		if !opts.ForceOverwrite && diskSHA != opts.ExpectedSHA256 {
			diskEnc := ""
			if isSupportedEncoding(opts.OriginalEncoding) {
				diskEnc = opts.OriginalEncoding
			}
			diskDecoded := decodeDocumentBuffer(prevBuf, diskEnc)
			return AtomicSaveResult{}, &FileConflictError{
				DiskSHA256:  diskSHA,
				DiskContent: diskDecoded.Content,
				DiskMtimeMs: st.ModTime().UnixMilli(),
			}
		}
	} else if !os.IsNotExist(lerr) {
		return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "STAT_FAILED", "检查目标文件失败", nil)
	}

	useInPlace := fileExists && (hasMultipleLinks || !opts.WithinFolderRoot)
	dir := filepath.Dir(opts.RealPath)

	if !useInPlace {
		// Short fixed temp name (29 bytes) avoids Linux NAME_MAX=255 ENAMETOOLONG on long Chinese filenames
		tempPath := filepath.Join(dir, fmt.Sprintf(".fnos-md-tmp-%s", randomHexID(8)))
		f, oerr := os.OpenFile(tempPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, origPerm)
		if oerr != nil {
			if fileExists && (os.IsPermission(oerr) || errors.Is(oerr, syscall.EROFS)) {
				useInPlace = true
			} else {
				return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "无法创建临时文件", nil)
			}
		} else {
			_ = f.Chmod(origPerm) // preserve original mode past process umask
			if _, werr := f.Write(encoded); werr != nil {
				_ = f.Close()
				_ = os.Remove(tempPath)
				return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "写入临时文件失败", nil)
			}
			if serr := f.Sync(); serr != nil {
				_ = f.Close()
				_ = os.Remove(tempPath)
				return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "同步落盘失败", nil)
			}
			if cerr := f.Close(); cerr != nil {
				_ = os.Remove(tempPath)
				return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "关闭临时文件失败", nil)
			}

			// Re-check disk hash right before atomic rename
			if !opts.ForceOverwrite && opts.ExpectedSHA256 != "" && fileExists {
				latestStat, lerr := os.Lstat(opts.RealPath)
				if lerr != nil {
					_ = os.Remove(tempPath)
					return AtomicSaveResult{}, newAppError(http.StatusConflict, "FILE_CHANGED", "保存期间原文件被外部移除或无法访问", nil)
				}
				if latestStat.Mode()&os.ModeSymlink != 0 {
					_ = os.Remove(tempPath)
					return AtomicSaveResult{}, newAppError(http.StatusForbidden, "SYMLINK_BLOCKED", "目标路径在写入期间被替换为符号链接", nil)
				}
				latestBuf, rerr := os.ReadFile(opts.RealPath)
				if rerr != nil {
					_ = os.Remove(tempPath)
					return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "READ_FAILED", "保存前复检原文件失败", nil)
				}
				latestSHA := sha256Hex(latestBuf)
				if latestSHA != opts.ExpectedSHA256 {
					_ = os.Remove(tempPath)
					diskEnc := ""
					if isSupportedEncoding(opts.OriginalEncoding) {
						diskEnc = opts.OriginalEncoding
					}
					diskDecoded := decodeDocumentBuffer(latestBuf, diskEnc)
					return AtomicSaveResult{}, &FileConflictError{
						DiskSHA256:  latestSHA,
						DiskContent: diskDecoded.Content,
						DiskMtimeMs: latestStat.ModTime().UnixMilli(),
					}
				}
			}

			if rerr := os.Rename(tempPath, opts.RealPath); rerr != nil {
				_ = os.Remove(tempPath)
				if fileExists && (os.IsPermission(rerr) || errors.Is(rerr, syscall.EROFS)) {
					useInPlace = true
				} else {
					return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "原子替换文件失败", nil)
				}
			} else {
				syncParentDir(dir)
			}
		}
	}

	if useInPlace {
		if err := writeFileInPlaceSafe(opts.RealPath, encoded, prevBuf, opts.RecoveryDir); err != nil {
			if os.IsPermission(err) {
				return AtomicSaveResult{}, newAppError(http.StatusForbidden, "ACL_DENIED", "当前无权写入该文件", nil)
			}
			return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "写入文件失败", nil)
		}
	}

	if opts.OnCommitted != nil {
		opts.OnCommitted(prevBuf)
	}

	newStat, _ := os.Stat(opts.RealPath)
	var mtimeMs int64
	if newStat != nil {
		mtimeMs = newStat.ModTime().UnixMilli()
	}

	return AtomicSaveResult{
		SHA256:         sha256Hex(encoded),
		ByteLength:     len(encoded),
		MtimeMs:        mtimeMs,
		PreviousBuffer: prevBuf,
		AtomicWrite:    !useInPlace,
	}, nil
}
