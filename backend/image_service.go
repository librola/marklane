package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	maxImageReadBytes   = 15 * 1024 * 1024
	maxImageUploadBytes = 10 * 1024 * 1024
)

var imageMimeByExt = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif":  "image/gif",
	".avif": "image/avif",
	".svg":  "image/svg+xml",
	".bmp":  "image/bmp",
	".ico":  "image/x-icon",
}

var extByImageMime = map[string]string{
	"image/png":  ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif":  ".gif",
	"image/avif": ".avif",
}

var (
	schemePrefixRe   = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9+.-]*:`)
	dataURLPrefixRe  = regexp.MustCompile(`(?i)^data:image/[a-z0-9.+-]+;base64,`)
	unsafeStemCharRe = regexp.MustCompile(`[^a-zA-Z0-9\p{Han}_-]+`)
)

type ImageReadResult struct {
	Data     []byte
	MimeType string
	IsSVG    bool
}

func readDocumentImage(
	guard *PathAccessGuard,
	trimAPI TrimOpenApiClient,
	uid int64,
	rawDocPath, rawSrc, language string,
) (ImageReadResult, error) {
	docRes, err := guard.AuthorizeExistingPath(uid, rawDocPath, "read", true)
	if err != nil {
		return ImageReadResult{}, err
	}

	decodedSrc, err := decodePathOnce(rawSrc)
	if err != nil {
		return ImageReadResult{}, err
	}
	if idx := strings.IndexAny(decodedSrc, "?#"); idx >= 0 {
		decodedSrc = decodedSrc[:idx]
	}
	if decodedSrc == "" || schemePrefixRe.MatchString(decodedSrc) {
		return ImageReadResult{}, newAppError(http.StatusBadRequest, "INVALID_IMAGE_PATH", "图片路径无效", nil)
	}

	candidate := decodedSrc
	if !filepath.IsAbs(candidate) {
		candidate = filepath.Clean(filepath.Join(filepath.Dir(docRes.RealPath), candidate))
	}

	ext := strings.ToLower(filepath.Ext(candidate))
	mimeType, ok := imageMimeByExt[ext]
	if !ok {
		return ImageReadResult{}, newAppError(http.StatusUnsupportedMediaType, "UNSUPPORTED_IMAGE_TYPE", "不支持的图片格式", nil)
	}

	imgRes, err := guard.AuthorizeExistingPath(uid, candidate, "read", false)
	if err != nil {
		var appErr *AppError
		if errors.As(err, &appErr) && appErr.Code == "NOT_AUTHORIZED" {
			parentDir := filepath.Dir(docRes.RealPath)
			semMap := convertPathsSafely(trimAPI, []string{parentDir}, language)
			return ImageReadResult{}, newAppError(
				http.StatusForbidden,
				"IMAGE_DIR_NOT_AUTHORIZED",
				"当前文档仅获得单文件授权，需授权文档所在目录才能加载本地图片",
				map[string]any{
					"parentDir":         parentDir,
					"semanticParentDir": semMap[parentDir],
				},
			)
		}
		return ImageReadResult{}, err
	}

	st, err := os.Stat(imgRes.RealPath)
	if err != nil || !st.Mode().IsRegular() {
		return ImageReadResult{}, newAppError(http.StatusNotFound, "NOT_FOUND", "图片文件不存在", nil)
	}
	if st.Size() > maxImageReadBytes {
		return ImageReadResult{}, newAppError(http.StatusRequestEntityTooLarge, "IMAGE_TOO_LARGE", "图片超过 15 MiB 限制", nil)
	}

	data, err := os.ReadFile(imgRes.RealPath)
	if err != nil {
		return ImageReadResult{}, newAppError(http.StatusInternalServerError, "READ_FAILED", "读取图片失败", nil)
	}
	return ImageReadResult{
		Data:     data,
		MimeType: mimeType,
		IsSVG:    ext == ".svg",
	}, nil
}

type ImageUploadRequest struct {
	DocPath      string `json:"docPath"`
	MimeType     string `json:"mimeType"`
	Base64Data   string `json:"base64Data"`
	OriginalName string `json:"originalName"`
	Mode         string `json:"mode"`
}

type ImageUploadResult struct {
	RelativeMarkdownPath string `json:"relativeMarkdownPath"`
	AbsolutePath         string `json:"absolutePath"`
	ByteLength           int    `json:"byteLength"`
}

func saveUploadedImage(guard *PathAccessGuard, uid int64, req ImageUploadRequest) (ImageUploadResult, error) {
	ext, ok := extByImageMime[strings.ToLower(req.MimeType)]
	if !ok {
		return ImageUploadResult{}, newAppError(http.StatusUnsupportedMediaType, "UNSUPPORTED_IMAGE_TYPE", "仅支持上传 PNG/JPEG/WebP/GIF/AVIF 图片", nil)
	}

	docRes, err := guard.AuthorizeExistingPath(uid, req.DocPath, "write", true)
	if err != nil {
		return ImageUploadResult{}, err
	}
	if !docRes.WithinFolderRoot {
		return ImageUploadResult{}, newAppError(
			http.StatusForbidden,
			"IMAGE_DIR_NOT_AUTHORIZED",
			"单文件打开模式无法在同级目录新建图片文件夹，请先授权文档所在目录",
			map[string]any{"parentDir": filepath.Dir(docRes.RealPath)},
		)
	}

	cleanB64 := dataURLPrefixRe.ReplaceAllString(req.Base64Data, "")
	data, err := base64.StdEncoding.DecodeString(cleanB64)
	if err != nil || len(data) == 0 || len(data) > maxImageUploadBytes {
		return ImageUploadResult{}, newAppError(http.StatusRequestEntityTooLarge, "IMAGE_TOO_LARGE", "图片大小不合法（最大 10 MiB）", nil)
	}

	parentDir := filepath.Dir(docRes.RealPath)
	docBase := filepath.Base(docRes.RealPath)
	docStem := strings.TrimSuffix(docBase, filepath.Ext(docBase))

	folderName := docStem + ".assets"
	if req.Mode == "shared-assets" {
		folderName = "assets"
	} else {
		folderName, err = validateSafeEntryName(folderName)
		if err != nil {
			return ImageUploadResult{}, err
		}
	}

	_, assetsDir, err := guard.AuthorizeNewChildPath(uid, parentDir, folderName)
	if err != nil {
		return ImageUploadResult{}, err
	}
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		return ImageUploadResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "创建图片目录失败", nil)
	}

	stem := "image"
	if req.OriginalName != "" {
		base := filepath.Base(req.OriginalName)
		stem = strings.TrimSuffix(base, filepath.Ext(base))
		stem = unsafeStemCharRe.ReplaceAllString(stem, "-")
		stem = strings.Trim(stem, "-")
		runes := []rune(stem)
		if len(runes) > 40 {
			stem = string(runes[:40])
		}
		if stem == "" {
			stem = "image"
		}
	}

	stamp := time.Now().UTC().Format("20060102150405")
	fileName, err := validateSafeEntryName(fmt.Sprintf("%s-%s-%s%s", stem, stamp, randomHexID(3), ext))
	if err != nil {
		return ImageUploadResult{}, err
	}

	_, targetFile, err := guard.AuthorizeNewChildPath(uid, assetsDir, fileName)
	if err != nil {
		return ImageUploadResult{}, err
	}

	f, err := os.OpenFile(targetFile, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return ImageUploadResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "保存图片文件失败", nil)
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(targetFile)
		return ImageUploadResult{}, newAppError(http.StatusInternalServerError, "WRITE_FAILED", "写入图片失败", nil)
	}
	_ = f.Close()

	relPath := "./" + url.PathEscape(folderName) + "/" + url.PathEscape(fileName)
	return ImageUploadResult{
		RelativeMarkdownPath: relPath,
		AbsolutePath:         targetFile,
		ByteLength:           len(data),
	}, nil
}
