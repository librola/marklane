package main

import (
	"os"
	"path/filepath"
	"testing"
)

type stubTrimAPI struct {
	userFolders map[int64][]string
	acls        map[string]AclPermission
}

func (s *stubTrimAPI) GetPlatformConfig() (PlatformConfig, error) { return PlatformConfig{}, nil }
func (s *stubTrimAPI) GetSharedAccessibleFolders() ([]string, error) { return nil, nil }
func (s *stubTrimAPI) DelSharedAccessibleFolder(string) error        { return nil }
func (s *stubTrimAPI) GetUserAccessibleFolders(uid int64) ([]string, error) {
	return s.userFolders[uid], nil
}
func (s *stubTrimAPI) DelUserAccessibleFolder(int64, string) error { return nil }
func (s *stubTrimAPI) CheckUserACL(_ int64, paths []string) ([]AclPermission, error) {
	out := make([]AclPermission, len(paths))
	for i, p := range paths {
		if ov, ok := s.acls[p]; ok {
			out[i] = ov
		} else {
			out[i] = AclPermission{Path: p, Readable: true, Writable: true, Deletable: true}
		}
	}
	return out, nil
}
func (s *stubTrimAPI) ConvertPath(paths []string, _ string) ([]SemanticPathItem, error) {
	out := make([]SemanticPathItem, len(paths))
	for i, p := range paths {
		out[i] = SemanticPathItem{Path: p, SemanticPath: filepath.Base(p)}
	}
	return out, nil
}

func TestValidateCanonicalPrefixAndDecode(t *testing.T) {
	if got, err := validateCanonicalPrefix("/vol1/1000/notes/a.md", ""); err != nil || got != "/vol1/1000/notes/a.md" {
		t.Fatalf("expected valid /vol1 path, got %q err=%v", got, err)
	}
	for _, bad := range []string{"/volume-fake/a.md", "/etc/passwd", "/vol1/1000/../secret.md", "relative/a.md"} {
		if _, err := validateCanonicalPrefix(bad, ""); err == nil {
			t.Fatalf("expected error for %q", bad)
		}
	}

	if got, err := decodePathOnce("%2Fvol1%2Fnotes%2F%E4%B8%AD%E6%96%87.md"); err != nil || got != "/vol1/notes/中文.md" {
		t.Fatalf("unexpected decode result: %q err=%v", got, err)
	}
	if _, err := decodePathOnce("%ZZ"); err == nil {
		t.Fatal("expected error for invalid escape")
	}
	if _, err := decodePathOnce("/vol1/a%00b.md"); err == nil {
		t.Fatal("expected error for null byte")
	}

	if !isPathWithinRoot("/vol1/share/a.md", "/vol1/share") {
		t.Fatal("expected child inside root")
	}
	if isPathWithinRoot("/vol1/share-other/a.md", "/vol1/share") {
		t.Fatal("prefix spoofing /vol1/share-other must be rejected")
	}
}

func TestPathGuardSymlinkACLAndSingleEntry(t *testing.T) {
	tmpRoot, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	allowedDir := filepath.Join(tmpRoot, "share")
	siblingDir := filepath.Join(tmpRoot, "share-other")
	_ = os.MkdirAll(allowedDir, 0o755)
	_ = os.MkdirAll(siblingDir, 0o755)

	allowedFile := filepath.Join(allowedDir, "note.md")
	outsideFile := filepath.Join(siblingDir, "secret.md")
	symlinkEscape := filepath.Join(allowedDir, "escape.md")
	_ = os.WriteFile(allowedFile, []byte("# ok\n"), 0o644)
	_ = os.WriteFile(outsideFile, []byte("# secret\n"), 0o644)
	if err := os.Symlink(outsideFile, symlinkEscape); err != nil {
		t.Fatal(err)
	}

	stub := &stubTrimAPI{
		userFolders: map[int64][]string{1000: {allowedDir}},
		acls: map[string]AclPermission{
			allowedFile: {Path: allowedFile, Readable: true, Writable: false, Deletable: false},
		},
	}
	guard := NewPathAccessGuard(stub, tmpRoot)

	// Symlink escape must be blocked
	if _, err := guard.AuthorizeExistingPath(1000, symlinkEscape, "read", false); err == nil {
		t.Fatal("symlink escape should be rejected")
	}

	// Another user UID must be blocked
	if _, err := guard.AuthorizeExistingPath(2000, allowedFile, "read", false); err == nil {
		t.Fatal("unauthorized user 2000 should be rejected")
	}

	// Read-only ACL allows read, denies write/delete
	res, err := guard.AuthorizeExistingPath(1000, allowedFile, "read", false)
	if err != nil || !res.ACL.Readable || res.ACL.Writable {
		t.Fatalf("unexpected read-only result: %+v err=%v", res, err)
	}
	if _, err := guard.AuthorizeExistingPath(1000, allowedFile, "write", false); err == nil {
		t.Fatal("write must be rejected on read-only file")
	}
	if _, err := guard.AuthorizeExistingPath(1000, allowedFile, "delete", false); err == nil {
		t.Fatal("delete must be rejected on non-deletable file")
	}

	// Single-file entry grant works for the file, but does not authorize sibling folder creation
	entryRes, err := guard.AuthorizeExistingPath(1000, outsideFile, "read", true)
	if err != nil || entryRes.WithinFolderRoot {
		t.Fatalf("expected single-file entry grant, got %+v err=%v", entryRes, err)
	}
	if _, _, err := guard.AuthorizeNewChildPath(1000, siblingDir, "new.md"); err == nil {
		t.Fatal("sibling directory should remain unauthorized")
	}
}
