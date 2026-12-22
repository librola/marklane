package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/japanese"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"
	"golang.org/x/text/encoding/unicode"
	"golang.org/x/text/transform"
)

var supportedEncodings = map[string]struct{}{
	"utf-8":        {},
	"utf-8-bom":    {},
	"utf-16le":     {},
	"utf-16be":     {},
	"gb18030":      {},
	"gbk":          {},
	"big5":         {},
	"shift_jis":    {},
	"windows-1252": {},
}

func isSupportedEncoding(enc string) bool {
	_, ok := supportedEncodings[enc]
	return ok
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func detectLineEnding(text string) string {
	crlf := strings.Count(text, "\r\n")
	lf := strings.Count(text, "\n")
	if crlf > 0 && crlf*2 >= lf {
		return "CRLF"
	}
	return "LF"
}

func normalizeLineEndingsToLF(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	return strings.ReplaceAll(text, "\r", "\n")
}

func applyLineEnding(text, lineEnding string) string {
	lf := normalizeLineEndingsToLF(text)
	if lineEnding == "CRLF" {
		return strings.ReplaceAll(lf, "\n", "\r\n")
	}
	return lf
}

// detectBOMlessUTF16 inspects leading bytes for alternating NUL byte patterns typical of
// BOM-less UTF-16LE/BE ASCII text so it is not misclassified as UTF-8 (0x00 is valid UTF-8).
func detectBOMlessUTF16(buf []byte) string {
	sampleLen := len(buf)
	if sampleLen > 512 {
		sampleLen = 512
	}
	sampleLen -= sampleLen % 2
	if sampleLen < 4 {
		return ""
	}
	var evenNul, oddNul int
	for i := 0; i < sampleLen; i += 2 {
		if buf[i] == 0 {
			evenNul++
		}
		if buf[i+1] == 0 {
			oddNul++
		}
	}
	pairs := sampleLen / 2
	if oddNul*4 >= pairs*3 && evenNul*10 < pairs {
		return "utf-16le"
	}
	if evenNul*4 >= pairs*3 && oddNul*10 < pairs {
		return "utf-16be"
	}
	return ""
}

func detectEncoding(buf []byte) string {
	if len(buf) >= 3 && buf[0] == 0xEF && buf[1] == 0xBB && buf[2] == 0xBF {
		return "utf-8-bom"
	}
	if len(buf) >= 2 && buf[0] == 0xFF && buf[1] == 0xFE {
		return "utf-16le"
	}
	if len(buf) >= 2 && buf[0] == 0xFE && buf[1] == 0xFF {
		return "utf-16be"
	}
	if utf16Guess := detectBOMlessUTF16(buf); utf16Guess != "" {
		return utf16Guess
	}
	if utf8.Valid(buf) {
		return "utf-8"
	}
	return "gb18030"
}

func textEncodingByName(name string) encoding.Encoding {
	switch name {
	case "utf-16le":
		return unicode.UTF16(unicode.LittleEndian, unicode.IgnoreBOM)
	case "utf-16be":
		return unicode.UTF16(unicode.BigEndian, unicode.IgnoreBOM)
	case "gb18030":
		return simplifiedchinese.GB18030
	case "gbk":
		return simplifiedchinese.GBK
	case "big5":
		return traditionalchinese.Big5
	case "shift_jis":
		return japanese.ShiftJIS
	case "windows-1252":
		return charmap.Windows1252
	default:
		return nil
	}
}

type DecodedDocument struct {
	Content       string
	Encoding      string
	LineEnding    string
	ByteLength    int
	SHA256        string
	HasLossyBytes bool
	HasBOM        bool
}

// hasInvalidUTF16Units checks whether a UTF-16 byte stream (without BOM) contains
// an odd trailing byte or an unpaired surrogate code unit. A valid literal U+FFFD
// (FD FF in LE / FF FD in BE) is NOT malformed and must not be flagged as lossy.
func hasInvalidUTF16Units(buf []byte, littleEndian bool) bool {
	if len(buf)%2 != 0 {
		return true
	}
	for i := 0; i < len(buf); i += 2 {
		var u uint16
		if littleEndian {
			u = uint16(buf[i]) | uint16(buf[i+1])<<8
		} else {
			u = uint16(buf[i])<<8 | uint16(buf[i+1])
		}
		if u >= 0xD800 && u <= 0xDBFF {
			if i+2 >= len(buf) {
				return true
			}
			var next uint16
			if littleEndian {
				next = uint16(buf[i+2]) | uint16(buf[i+3])<<8
			} else {
				next = uint16(buf[i+2])<<8 | uint16(buf[i+3])
			}
			if next < 0xDC00 || next > 0xDFFF {
				return true
			}
			i += 2
		} else if u >= 0xDC00 && u <= 0xDFFF {
			return true
		}
	}
	return false
}

func decodeDocumentBuffer(buf []byte, explicitEncoding string) DecodedDocument {
	enc := explicitEncoding
	if enc == "" {
		enc = detectEncoding(buf)
	}

	var rawText string
	var hasLossy bool
	hasBOM := false
	switch enc {
	case "utf-8-bom":
		slice := buf
		if len(slice) >= 3 && slice[0] == 0xEF && slice[1] == 0xBB && slice[2] == 0xBF {
			slice = slice[3:]
			hasBOM = true
		}
		hasLossy = !utf8.Valid(slice)
		rawText = strings.ToValidUTF8(string(slice), "\uFFFD")
	case "utf-8":
		hasLossy = !utf8.Valid(buf)
		rawText = strings.ToValidUTF8(string(buf), "\uFFFD")
	case "utf-16le":
		slice := buf
		if len(slice) >= 2 && slice[0] == 0xFF && slice[1] == 0xFE {
			slice = slice[2:]
			hasBOM = true
		}
		rawText, _ = decodeWithEncoding(slice, textEncodingByName(enc))
		hasLossy = hasInvalidUTF16Units(slice, true)
	case "utf-16be":
		slice := buf
		if len(slice) >= 2 && slice[0] == 0xFE && slice[1] == 0xFF {
			slice = slice[2:]
			hasBOM = true
		}
		rawText, _ = decodeWithEncoding(slice, textEncodingByName(enc))
		hasLossy = hasInvalidUTF16Units(slice, false)
	default:
		rawText, hasLossy = decodeWithEncoding(buf, textEncodingByName(enc))
	}

	lineEnding := detectLineEnding(rawText)
	normalized := normalizeLineEndingsToLF(rawText)
	return DecodedDocument{
		Content:       normalized,
		Encoding:      enc,
		LineEnding:    lineEnding,
		ByteLength:    len(buf),
		SHA256:        sha256Hex(buf),
		HasLossyBytes: hasLossy,
		HasBOM:        hasBOM,
	}
}

func decodeWithEncoding(buf []byte, enc encoding.Encoding) (string, bool) {
	if enc == nil {
		return strings.ToValidUTF8(string(buf), "\uFFFD"), !utf8.Valid(buf)
	}
	reader := transform.NewReader(bytes.NewReader(buf), enc.NewDecoder())
	decoded, err := io.ReadAll(reader)
	if err != nil {
		return strings.ToValidUTF8(string(buf), "\uFFFD"), true
	}
	text := string(decoded)
	return text, strings.ContainsRune(text, '\uFFFD')
}

// encodeDocumentContent encodes text while preserving BOM and line endings,
// and rejects lossy legacy encodings to prevent silent data corruption.
func encodeDocumentContent(content, encName, lineEnding string) ([]byte, error) {
	return encodeDocumentContentWithBOM(content, encName, lineEnding, nil)
}

func encodeDocumentContentWithBOM(content, encName, lineEnding string, hasBOM *bool) ([]byte, error) {
	withLE := applyLineEnding(content, lineEnding)
	includeUTF16BOM := true
	if hasBOM != nil {
		includeUTF16BOM = *hasBOM
	}
	switch encName {
	case "utf-8":
		return []byte(withLE), nil
	case "utf-8-bom":
		out := make([]byte, 0, 3+len(withLE))
		out = append(out, 0xEF, 0xBB, 0xBF)
		out = append(out, withLE...)
		return out, nil
	case "utf-16le":
		body, err := encodeStrict(withLE, textEncodingByName(encName))
		if err != nil {
			return nil, newAppError(http.StatusUnprocessableEntity, "ENCODING_LOSS", "UTF-16LE 编码失败", map[string]any{"encoding": encName})
		}
		if !includeUTF16BOM {
			return body, nil
		}
		return append([]byte{0xFF, 0xFE}, body...), nil
	case "utf-16be":
		body, err := encodeStrict(withLE, textEncodingByName(encName))
		if err != nil {
			return nil, newAppError(http.StatusUnprocessableEntity, "ENCODING_LOSS", "UTF-16BE 编码失败", map[string]any{"encoding": encName})
		}
		if !includeUTF16BOM {
			return body, nil
		}
		return append([]byte{0xFE, 0xFF}, body...), nil
	default:
		enc := textEncodingByName(encName)
		if enc == nil {
			return nil, newAppError(http.StatusBadRequest, "UNSUPPORTED_ENCODING", "不支持的编码: "+encName, nil)
		}
		encoded, err := encodeStrict(withLE, enc)
		if err != nil {
			return nil, newAppError(
				http.StatusUnprocessableEntity,
				"ENCODING_LOSS",
				"文本包含无法用 "+encName+" 无损表示的字符，已拒绝保存以防丢字，请改用 UTF-8。",
				map[string]any{"encoding": encName},
			)
		}
		roundTrip, _ := decodeWithEncoding(encoded, enc)
		if roundTrip != withLE {
			return nil, newAppError(
				http.StatusUnprocessableEntity,
				"ENCODING_LOSS",
				"文本包含无法用 "+encName+" 无损表示的字符，已拒绝保存以防丢字，请改用 UTF-8。",
				map[string]any{"encoding": encName},
			)
		}
		return encoded, nil
	}
}

func encodeStrict(text string, enc encoding.Encoding) ([]byte, error) {
	var buf bytes.Buffer
	w := transform.NewWriter(&buf, enc.NewEncoder())
	if _, err := w.Write([]byte(text)); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
