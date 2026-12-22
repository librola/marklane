package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestEncodingRoundTripAndLossyRejection(t *testing.T) {
	text := "# 飞牛文档\n第二行正文"
	for _, enc := range []string{"utf-8", "utf-8-bom", "utf-16le", "utf-16be", "gbk", "gb18030"} {
		encoded, err := encodeDocumentContent(text, enc, "CRLF")
		if err != nil {
			t.Fatalf("encode %s failed: %v", enc, err)
		}
		explicit := ""
		if enc == "gbk" {
			explicit = "gbk"
		}
		decoded := decodeDocumentBuffer(encoded, explicit)
		if decoded.Content != text {
			t.Fatalf("round-trip mismatch for %s: got %q", enc, decoded.Content)
		}
		if decoded.LineEnding != "CRLF" {
			t.Fatalf("expected CRLF for %s, got %s", enc, decoded.LineEnding)
		}
		if decoded.HasLossyBytes {
			t.Fatalf("unexpected lossy bytes for %s", enc)
		}
	}

	if _, err := encodeDocumentContent("你好 🚀 飞牛", "gbk", "LF"); err == nil {
		t.Fatal("expected lossy encoding error when writing emoji as GBK")
	}
}

func TestAtomicSaveConflictAndHistoryStore(t *testing.T) {
	tmpDir := t.TempDir()
	docPath := filepath.Join(tmpDir, "doc.md")
	if err := os.WriteFile(docPath, []byte("# v1\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	opened, err := readDocumentFile(docPath, "")
	if err != nil || opened.Content != "# v1\n" {
		t.Fatalf("read failed: %+v err=%v", opened, err)
	}

	// External SMB edit
	if err := os.WriteFile(docPath, []byte("# v2 from SMB\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	_, err = atomicSaveDocumentFile(AtomicSaveOptions{
		RealPath:       docPath,
		Content:        "# local draft\n",
		Encoding:       "utf-8",
		LineEnding:     "LF",
		ExpectedSHA256: opened.SHA256,
	})
	var conflictErr *FileConflictError
	if !errors.As(err, &conflictErr) {
		t.Fatalf("expected FileConflictError, got %v", err)
	}

	// Disk content stays intact
	rawDisk, _ := os.ReadFile(docPath)
	if string(rawDisk) != "# v2 from SMB\n" {
		t.Fatalf("disk should remain untouched, got %q", string(rawDisk))
	}

	// Force overwrite succeeds cleanly with no leftover temp files
	saved, err := atomicSaveDocumentFile(AtomicSaveOptions{
		RealPath:       docPath,
		Content:        "# resolved\n",
		Encoding:       "utf-8",
		LineEnding:     "LF",
		ExpectedSHA256: opened.SHA256,
		ForceOverwrite: true,
	})
	if err != nil || len(saved.SHA256) != 64 {
		t.Fatalf("force overwrite failed: %+v err=%v", saved, err)
	}
	entries, _ := os.ReadDir(tmpDir)
	if len(entries) != 1 || entries[0].Name() != "doc.md" {
		t.Fatalf("expected only doc.md in dir, got %d entries", len(entries))
	}

	// HistoryStore isolation & auto deduplication
	store := NewHistoryStore(filepath.Join(tmpDir, "var"))
	s1, err := store.RecordSnapshot(1000, "/vol1/1000/a.md", "# v1\n", "auto")
	if err != nil || s1 == nil {
		t.Fatalf("record s1 failed: %v", err)
	}
	s1Dup, _ := store.RecordSnapshot(1000, "/vol1/1000/a.md", "# v1\n", "auto")
	if s1Dup.ID != s1.ID {
		t.Fatal("expected duplicate auto snapshot to be deduplicated")
	}
	_, _ = store.RecordSnapshot(1000, "/vol1/1000/a.md", "# v2\n", "auto")
	if got := len(store.ListSnapshots(1000, "/vol1/1000/a.md")); got != 2 {
		t.Fatalf("expected 2 snapshots for user 1000, got %d", got)
	}
	if got := len(store.ListSnapshots(2000, "/vol1/1000/a.md")); got != 0 {
		t.Fatalf("expected 0 snapshots for user 2000, got %d", got)
	}
	_, content, ok := store.GetSnapshotContent(1000, "/vol1/1000/a.md", s1.ID)
	if !ok || content != "# v1\n" {
		t.Fatalf("restore snapshot failed: ok=%v content=%q", ok, content)
	}
}
