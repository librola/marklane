package main

import (
	"encoding/json"
	"fmt"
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
	Entries []HistorySnapshotMeta `json:"entries"`
}

// HistoryStore keeps local Time Machine snapshots under TRIM_PKGVAR/history/u_<uid>,
// strictly isolated per trusted gateway UID with content-addressed SHA-256 deduplication.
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

func (h *HistoryStore) indexPath(uid int64, realFilePath string) string {
	docKey := sha256Hex([]byte(realFilePath))
	return filepath.Join(h.userRoot(uid), "index", docKey+".json")
}

func (h *HistoryStore) ensureDirs(uid int64) error {
	if err := os.MkdirAll(h.objectsDir(uid), 0o700); err != nil {
		return err
	}
	return os.MkdirAll(filepath.Join(h.userRoot(uid), "index"), 0o700)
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
	raw, err := os.ReadFile(h.indexPath(uid, realFilePath))
	if err == nil {
		var parsed docHistoryIndex
		if json.Unmarshal(raw, &parsed) == nil && parsed.Entries != nil {
			return parsed
		}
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
	target := h.indexPath(uid, realFilePath)
	tmp := target + "." + randomHexID(6) + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

func (h *HistoryStore) RecordSnapshot(uid int64, realFilePath, content, reason string) (*HistorySnapshotMeta, error) {
	if len(content) > maxSnapshotBytes {
		return nil, nil
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	if err := h.ensureDirs(uid); err != nil {
		return nil, err
	}

	digest := sha256Hex([]byte(content))
	idx := h.readIndex(uid, realFilePath)

	if reason == "auto" && len(idx.Entries) > 0 && idx.Entries[0].SHA256 == digest {
		existing := idx.Entries[0]
		return &existing, nil
	}

	objPath := filepath.Join(h.objectsDir(uid), digest+".md")
	if _, err := os.Stat(objPath); os.IsNotExist(err) {
		tmpObj := objPath + "." + randomHexID(6) + ".tmp"
		if err := os.WriteFile(tmpObj, []byte(content), 0o600); err != nil {
			return nil, err
		}
		if err := os.Rename(tmpObj, objPath); err != nil {
			_ = os.Remove(tmpObj)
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

	idx.Entries = append([]HistorySnapshotMeta{meta}, idx.Entries...)
	if len(idx.Entries) > maxSnapshotsPerDoc {
		idx.Entries = idx.Entries[:maxSnapshotsPerDoc]
	}

	if err := h.writeIndex(uid, realFilePath, idx); err != nil {
		return nil, err
	}
	return &meta, nil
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
