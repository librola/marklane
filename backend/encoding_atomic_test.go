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

	// BOM-less UTF-16LE roundtrip keeps no BOM, and valid literal U+FFFD is NOT flagged as lossy
	bomless := []byte{0x41, 0x00, 0xFD, 0xFF, 0x42, 0x00} // "A\uFFFDB" in UTF-16LE without BOM
	dec := decodeDocumentBuffer(bomless, "utf-16le")
	if dec.HasBOM {
		t.Fatal("expected HasBOM=false for BOM-less UTF-16LE")
	}
	if dec.HasLossyBytes {
		t.Fatal("valid literal U+FFFD in UTF-16LE should not be marked lossy")
	}
	hasBOM := dec.HasBOM
	reenc, err := encodeDocumentContentWithBOM(dec.Content, "utf-16le", "LF", &hasBOM)
	if err != nil || string(reenc) != string(bomless) {
		t.Fatalf("expected BOM-less UTF-16LE roundtrip, got %x err=%v", reenc, err)
	}

	// Strict snapshot >4 MiB returns 413 SNAPSHOT_TOO_LARGE
	oversize := make([]byte, maxSnapshotBytes+10)
	for i := range oversize {
		oversize[i] = 'a'
	}
	if _, serr := store.RecordSnapshotStrict(1000, "/vol1/1000/big.md", string(oversize), "manual"); serr == nil {
		t.Fatal("expected SNAPSHOT_TOO_LARGE error for >4 MiB manual snapshot")
	}

	// Folder rename migrates descendant document history
	_, _ = store.RecordSnapshot(1000, "/vol1/1000/folderA/sub/note.md", "# nested\n", "auto")
	store.MigrateDocumentPath(1000, "/vol1/1000/folderA", "/vol1/1000/folderB")
	if got := len(store.ListSnapshots(1000, "/vol1/1000/folderB/sub/note.md")); got != 1 {
		t.Fatalf("expected migrated descendant history at folderB, got %d", got)
	}

	// Corrupt index aborts GC without deleting valid blobs of other documents
	_, _ = store.RecordSnapshot(1000, "/vol1/1000/keep.md", "# keep unique content\n", "auto")
	_, _ = store.RecordSnapshot(1000, "/vol1/1000/del.md", "# delete me\n", "auto")
	corruptIdx := filepath.Join(store.indexDir(1000), "corrupt-index.json")
	_ = os.WriteFile(corruptIdx, []byte("{not-json"), 0o600)
	store.RemoveDocumentHistory(1000, "/vol1/1000/del.md")
	keepList := store.ListSnapshots(1000, "/vol1/1000/keep.md")
	if len(keepList) != 1 {
		t.Fatalf("expected keep.md snapshot to survive GC abort, got %d", len(keepList))
	}
	if _, keepContent, ok := store.GetSnapshotContent(1000, "/vol1/1000/keep.md", keepList[0].ID); !ok || keepContent != "# keep unique content\n" {
		t.Fatalf("keep.md blob was lost during GC abort: ok=%v", ok)
	}
}
