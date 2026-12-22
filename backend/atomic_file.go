package main

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
)

const (
	maxOpenFileBytes        = 16 * 1024 * 1024
	largeFileThresholdBytes = 2 * 1024 * 1024
)

type ReadDocumentResult struct {
	DecodedDocument
	MtimeMs       int64
	LargeFileMode bool
}

func readDocumentFile(realPath, explicitEncoding string) (ReadDocumentResult, error) {
	st, err := os.Stat(realPath)
	if err != nil {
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
	raw, err := os.ReadFile(realPath)
	if err != nil {
		return ReadDocumentResult{}, newAppError(http.StatusInternalServerError, "READ_FAILED", "读取文件失败", nil)
	}
	decoded := decodeDocumentBuffer(raw, explicitEncoding)
	return ReadDocumentResult{
		DecodedDocument: decoded,
		MtimeMs:         st.ModTime().UnixMilli(),
		LargeFileMode:   len(raw) > largeFileThresholdBytes,
	}, nil
}

type AtomicSaveOptions struct {
	RealPath       string
	Content        string
	Encoding       string
	LineEnding     string
	ExpectedSHA256 string
	ForceOverwrite bool
}

type AtomicSaveResult struct {
	SHA256         string
	ByteLength     int
	MtimeMs        int64
	PreviousBuffer []byte
}

// atomicSaveDocumentFile verifies disk hash, writes an adjacent temp file with fsync,
// re-checks disk hash right before atomic rename to minimize TOCTOU, and replaces the target.
func atomicSaveDocumentFile(opts AtomicSaveOptions) (AtomicSaveResult, error) {
	encoded, err := encodeDocumentContent(opts.Content, opts.Encoding, opts.LineEnding)
	if err != nil {
		return AtomicSaveResult{}, err
	}
	if len(encoded) > maxOpenFileBytes {
		return AtomicSaveResult{}, newAppError(http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "保存内容超过 16 MiB 上限", nil)
	}

	var prevBuf []byte
	origPerm := os.FileMode(0o644)

	if st, lerr := os.Lstat(opts.RealPath); lerr == nil {
		if st.Mode()&os.ModeSymlink != 0 {
			return AtomicSaveResult{}, newAppError(http.StatusForbidden, "SYMLINK_BLOCKED", "拒绝直接覆盖符号链接", nil)
		}
		origPerm = st.Mode().Perm()
		prevBuf, err = os.ReadFile(opts.RealPath)
		if err != nil {
			return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "READ_FAILED", "读取原文件失败", nil)
		}
		diskSHA := sha256Hex(prevBuf)
		if !opts.ForceOverwrite && opts.ExpectedSHA256 != "" && diskSHA != opts.ExpectedSHA256 {
			diskDecoded := decodeDocumentBuffer(prevBuf, opts.Encoding)
			return AtomicSaveResult{}, &FileConflictError{
				DiskSHA256:  diskSHA,
				DiskContent: diskDecoded.Content,
				DiskMtimeMs: st.ModTime().UnixMilli(),
			}
		}
	} else if !os.IsNotExist(lerr) {
		return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "STAT_FAILED", "检查目标文件失败", nil)
	}

	dir := filepath.Dir(opts.RealPath)
	base := filepath.Base(opts.RealPath)
	tempPath := filepath.Join(dir, fmt.Sprintf(".%s.fnos-md-tmp.%s", base, randomHexID(6)))

	f, err := os.OpenFile(tempPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, origPerm)
	if err != nil {
		return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "无法创建临时文件", nil)
	}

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

	// Re-check disk hash right before atomic rename.
	if !opts.ForceOverwrite && opts.ExpectedSHA256 != "" {
		if latestStat, lerr := os.Lstat(opts.RealPath); lerr == nil {
			if latestStat.Mode()&os.ModeSymlink != 0 {
				_ = os.Remove(tempPath)
				return AtomicSaveResult{}, newAppError(http.StatusForbidden, "SYMLINK_BLOCKED", "目标路径在写入期间被替换为符号链接", nil)
			}
			latestBuf, rerr := os.ReadFile(opts.RealPath)
			if rerr == nil {
				latestSHA := sha256Hex(latestBuf)
				if latestSHA != opts.ExpectedSHA256 {
					_ = os.Remove(tempPath)
					diskDecoded := decodeDocumentBuffer(latestBuf, opts.Encoding)
					return AtomicSaveResult{}, &FileConflictError{
						DiskSHA256:  latestSHA,
						DiskContent: diskDecoded.Content,
						DiskMtimeMs: latestStat.ModTime().UnixMilli(),
					}
				}
			}
		}
	}

	if err := os.Rename(tempPath, opts.RealPath); err != nil {
		_ = os.Remove(tempPath)
		return AtomicSaveResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "原子替换文件失败", nil)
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
	}, nil
}
