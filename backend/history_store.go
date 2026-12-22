package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	maxSnapshotsPerDoc = 100
	maxSnapshotBytes   = 4 * 1024 * 1024
)

var validHexSHA256 = regexp.MustCompile(`^[a-f0-9]{64}$`)

type docHistoryIndex struct {
	DocKey  string                `json:"docKey"`
	DocPath string                `json:"docPath,omitempty"`
	Entries []HistorySnapshotMeta `json:"entries"`
}

// HistoryStore keeps local Time Machine snapshots under TRIM_PKGVAR/history/u_<uid>,
// strictly isolated per trusted gateway UID with content-addressed SHA-256 deduplication and orphan GC.
type HistoryStore struct {
	baseDir string
	mu      sync.Mutex
}

func NewHistoryStore(dataDir string) *HistoryStore {
	return &HistoryStore{
		baseDir: filepath.Join(dataDir, "history"),
	}
}

func (h *HistoryStore) userRoot(uid int64) string {
	return filepath.Join(h.baseDir, fmt.Sprintf("u_%d", uid))
}

func (h *HistoryStore) objectsDir(uid int64) string {
	return filepath.Join(h.userRoot(uid), "objects")
}

func (h *HistoryStore) indexDir(uid int64) string {
	return filepath.Join(h.userRoot(uid), "index")
}

func (h *HistoryStore) indexPath(uid int64, realFilePath string) string {
	docKey := sha256Hex([]byte(realFilePath))
	return filepath.Join(h.indexDir(uid), docKey+".json")
}

func (h *HistoryStore) ensureDirs(uid int64) error {
	if err := os.MkdirAll(h.objectsDir(uid), 0o700); err != nil {
		return err
	}
	return os.MkdirAll(h.indexDir(uid), 0o700)
}

func writeFileAtomic(target string, data []byte, perm os.FileMode) error {
	tmp := target + "." + randomHexID(6) + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm)
	if err != nil {
		return err
	}
	if _, werr := f.Write(data); werr != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return werr
	}
	if serr := f.Sync(); serr != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return serr
	}
	if cerr := f.Close(); cerr != nil {
		_ = os.Remove(tmp)
		return cerr
	}
	if rerr := os.Rename(tmp, target); rerr != nil {
		_ = os.Remove(tmp)
		return rerr
	}
	return nil
}

func summarizeMarkdown(content string) string {
	for _, line := range strings.Split(content, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed != "" {
			clean := strings.TrimSpace(strings.TrimLeft(trimmed, "#"))
			runes := []rune(clean)
			if len(runes) > 60 {
				return string(runes[:60])
			}
			return clean
		}
	}
	return "（空文档）"
}

func (h *HistoryStore) readIndex(uid int64, realFilePath string) docHistoryIndex {
	docKey := sha256Hex([]byte(realFilePath))
	target := h.indexPath(uid, realFilePath)
	raw, err := os.ReadFile(target)
	if err == nil {
		var parsed docHistoryIndex
		if json.Unmarshal(raw, &parsed) == nil && parsed.Entries != nil {
			return parsed
		}
		// Preserve corrupted index instead of silently losing evidence
		corruptCopy := fmt.Sprintf("%s.corrupt.%d", target, time.Now().Unix())
		_ = os.Rename(target, corruptCopy)
		log.Printf("[history] corrupted index backed up to %s", corruptCopy)
	}
	return docHistoryIndex{DocKey: docKey, Entries: []HistorySnapshotMeta{}}
}

func (h *HistoryStore) writeIndex(uid int64, realFilePath string, idx docHistoryIndex) error {
	if err := h.ensureDirs(uid); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(idx, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(h.indexPath(uid, realFilePath), raw, 0o600)
}

func (h *HistoryStore) gcOrphanObjectsLocked(uid int64) {
	referenced := make(map[string]struct{})
	idxEntries, err := os.ReadDir(h.indexDir(uid))
	if err != nil {
		return
	}
	for _, d := range idxEntries {
		if !strings.HasSuffix(d.Name(), ".json") {
			continue
		}
		raw, rerr := os.ReadFile(filepath.Join(h.indexDir(uid), d.Name()))
		if rerr != nil {
			// Abort sweep on any unreadable index so valid blobs are never mistakenly deleted
			log.Printf("[fnos-md-editor] abort history GC: unreadable index %s: %v", d.Name(), rerr)
			return
		}
		var parsed docHistoryIndex
		if json.Unmarshal(raw, &parsed) != nil {
			// Abort sweep on any corrupt index so valid blobs are never mistakenly deleted
			log.Printf("[fnos-md-editor] abort history GC: corrupt index %s", d.Name())
			return
		}
		for _, e := range parsed.Entries {
			referenced[e.SHA256] = struct{}{}
		}
	}
	objEntries, err := os.ReadDir(h.objectsDir(uid))
	if err != nil {
		return
	}
	for _, d := range objEntries {
		name := d.Name()
		if !strings.HasSuffix(name, ".md") {
			continue
		}
		sha := strings.TrimSuffix(name, ".md")
		if _, ok := referenced[sha]; !ok {
			_ = os.Remove(filepath.Join(h.objectsDir(uid), name))
		}
	}
}

func (h *HistoryStore) RecordInitialIfEmpty(uid int64, realFilePath, content string) {
	if len(content) > maxSnapshotBytes {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	idx := h.readIndex(uid, realFilePath)
	if len(idx.Entries) > 0 {
		return
	}
	_, _ = h.recordSnapshotLocked(uid, realFilePath, content, "initial")
}

func (h *HistoryStore) RecordSnapshot(uid int64, realFilePath, content, reason string) (*HistorySnapshotMeta, error) {
	if len(content) > maxSnapshotBytes {
		return nil, nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.recordSnapshotLocked(uid, realFilePath, content, reason)
}

func (h *HistoryStore) RecordSnapshotStrict(uid int64, realFilePath, content, reason string) (*HistorySnapshotMeta, error) {
	if len(content) > maxSnapshotBytes {
		return nil, newAppError(
			http.StatusRequestEntityTooLarge,
			"SNAPSHOT_TOO_LARGE",
			"文档体积超过时光机单次快照 4 MiB 上限，无法创建快照",
			map[string]any{"maxSnapshotBytes": maxSnapshotBytes},
		)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.recordSnapshotLocked(uid, realFilePath, content, reason)
}

func (h *HistoryStore) recordSnapshotLocked(uid int64, realFilePath, content, reason string) (*HistorySnapshotMeta, error) {
	if err := h.ensureDirs(uid); err != nil {
		return nil, err
	}

	digest := sha256Hex([]byte(content))
	idx := h.readIndex(uid, realFilePath)
	idx.DocPath = realFilePath

	if reason == "auto" && len(idx.Entries) > 0 && idx.Entries[0].SHA256 == digest {
		existing := idx.Entries[0]
		return &existing, nil
	}

	objPath := filepath.Join(h.objectsDir(uid), digest+".md")
	if _, err := os.Stat(objPath); os.IsNotExist(err) {
		if err := writeFileAtomic(objPath, []byte(content), 0o600); err != nil {
			return nil, err
		}
	}

	lineCount := 0
	if content != "" {
		lineCount = strings.Count(content, "\n") + 1
	}

	meta := HistorySnapshotMeta{
		ID:         randomHexID(16),
		CreatedAt:  time.Now().UnixMilli(),
		Reason:     reason,
		SHA256:     digest,
		ByteLength: len(content),
		LineCount:  lineCount,
		Summary:    summarizeMarkdown(content),
	}

	trimmed := false
	idx.Entries = append([]HistorySnapshotMeta{meta}, idx.Entries...)
	if len(idx.Entries) > maxSnapshotsPerDoc {
		idx.Entries = idx.Entries[:maxSnapshotsPerDoc]
		trimmed = true
	}

	if err := h.writeIndex(uid, realFilePath, idx); err != nil {
		return nil, err
	}
	if trimmed {
		h.gcOrphanObjectsLocked(uid)
	}
	return &meta, nil
}

func (h *HistoryStore) MigrateDocumentPath(uid int64, oldRealPath, newRealPath string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	// 1. Exact file migration
	oldIdxPath := h.indexPath(uid, oldRealPath)
	if raw, err := os.ReadFile(oldIdxPath); err == nil {
		var parsed docHistoryIndex
		if json.Unmarshal(raw, &parsed) == nil {
			parsed.DocKey = sha256Hex([]byte(newRealPath))
			parsed.DocPath = newRealPath
			if err := h.writeIndex(uid, newRealPath, parsed); err == nil {
				_ = os.Remove(oldIdxPath)
			}
		}
	}

	// 2. Descendant migration when a parent directory is renamed
	prefix := oldRealPath + string(filepath.Separator)
	idxEntries, err := os.ReadDir(h.indexDir(uid))
	if err != nil {
		return
	}
	for _, d := range idxEntries {
		if !strings.HasSuffix(d.Name(), ".json") {
			continue
		}
		full := filepath.Join(h.indexDir(uid), d.Name())
		raw, rerr := os.ReadFile(full)
		if rerr != nil {
			continue
		}
		var parsed docHistoryIndex
		if json.Unmarshal(raw, &parsed) != nil || parsed.DocPath == "" {
			continue
		}
		if strings.HasPrefix(parsed.DocPath, prefix) {
			migratedPath := newRealPath + parsed.DocPath[len(oldRealPath):]
			parsed.DocKey = sha256Hex([]byte(migratedPath))
			parsed.DocPath = migratedPath
			if werr := h.writeIndex(uid, migratedPath, parsed); werr == nil {
				_ = os.Remove(full)
			}
		}
	}
}

func (h *HistoryStore) RemoveDocumentHistory(uid int64, realFilePath string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := os.Remove(h.indexPath(uid, realFilePath)); err == nil {
		h.gcOrphanObjectsLocked(uid)
	}
}

func (h *HistoryStore) ListSnapshots(uid int64, realFilePath string) []HistorySnapshotMeta {
	h.mu.Lock()
	defer h.mu.Unlock()
	idx := h.readIndex(uid, realFilePath)
	return idx.Entries
}

func (h *HistoryStore) GetSnapshotContent(uid int64, realFilePath, snapshotID string) (*HistorySnapshotMeta, string, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	idx := h.readIndex(uid, realFilePath)
	for _, entry := range idx.Entries {
		if entry.ID != snapshotID {
			continue
		}
		if !validHexSHA256.MatchString(entry.SHA256) {
			return nil, "", false
		}
		raw, err := os.ReadFile(filepath.Join(h.objectsDir(uid), entry.SHA256+".md"))
		if err != nil {
			return nil, "", false
		}
		copyMeta := entry
		return &copyMeta, string(raw), true
	}
	return nil, "", false
}
