import { createHash } from 'node:crypto';
import iconv from 'iconv-lite';
import type { DecodedDocument, LineEnding, SupportedEncoding } from './types.js';

export const SUPPORTED_ENCODINGS: readonly SupportedEncoding[] = [
  'utf-8',
  'utf-8-bom',
  'utf-16le',
  'utf-16be',
  'gb18030',
  'gbk',
  'big5',
  'shift_jis',
  'windows-1252',
] as const;

export function isSupportedEncoding(value: string): value is SupportedEncoding {
  return (SUPPORTED_ENCODINGS as readonly string[]).includes(value);
}

export function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function detectLineEnding(text: string): LineEnding {
  const crlfCount = (text.match(/\r\n/g) ?? []).length;
  const totalLf = (text.match(/\n/g) ?? []).length;
  if (crlfCount > 0 && crlfCount >= totalLf / 2) {
    return 'CRLF';
  }
  return 'LF';
}

export function normalizeLineEndingsToLf(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function applyLineEnding(text: string, lineEnding: LineEnding): string {
  const lf = normalizeLineEndingsToLf(text);
  return lineEnding === 'CRLF' ? lf.replace(/\n/g, '\r\n') : lf;
}

function isValidUtf8(buffer: Buffer): boolean {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

export function detectEncoding(buffer: Buffer): SupportedEncoding {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return 'utf-8-bom';
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return 'utf-16le';
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return 'utf-16be';
  }
  if (isValidUtf8(buffer)) {
    return 'utf-8';
  }
  // Fallback heuristic for legacy CJK files without BOM: prefer GB18030 over Latin-1.
  return 'gb18030';
}

export function decodeDocumentBuffer(
  buffer: Buffer,
  explicitEncoding?: SupportedEncoding,
): DecodedDocument {
  const encoding = explicitEncoding ?? detectEncoding(buffer);
  let rawText: string;

  switch (encoding) {
    case 'utf-8-bom': {
      const slice =
        buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
          ? buffer.subarray(3)
          : buffer;
      rawText = slice.toString('utf8');
      break;
    }
    case 'utf-8': {
      rawText = buffer.toString('utf8');
      break;
    }
    case 'utf-16le': {
      const slice =
        buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe
          ? buffer.subarray(2)
          : buffer;
      rawText = iconv.decode(slice, 'utf-16le');
      break;
    }
    case 'utf-16be': {
      const slice =
        buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff
          ? buffer.subarray(2)
          : buffer;
      rawText = iconv.decode(slice, 'utf-16be');
      break;
    }
    default: {
      rawText = iconv.decode(buffer, encoding);
      break;
    }
  }

  const lineEnding = detectLineEnding(rawText);
  const normalized = normalizeLineEndingsToLf(rawText);
  const hasLossyBytes = normalized.includes('\uFFFD');

  return {
    content: normalized,
    encoding,
    lineEnding,
    byteLength: buffer.byteLength,
    sha256: sha256Buffer(buffer),
    hasLossyBytes,
  };
}

export class EncodingLossError extends Error {
  readonly encoding: SupportedEncoding;
  constructor(encoding: SupportedEncoding) {
    super(`文本包含无法用 ${encoding} 无损表示的字符，已拒绝保存以防丢字，请改用 UTF-8。`);
    this.name = 'EncodingLossError';
    this.encoding = encoding;
  }
}

/**
 * Encode text with original BOM and line endings, verifying lossless round-trip
 * for legacy encodings (inspired by Open Markdown Lane).
 */
export function encodeDocumentContent(
  content: string,
  encoding: SupportedEncoding,
  lineEnding: LineEnding,
): Buffer {
  const withLineEnding = applyLineEnding(content, lineEnding);

  let out: Buffer;
  switch (encoding) {
    case 'utf-8':
      out = Buffer.from(withLineEnding, 'utf8');
      break;
    case 'utf-8-bom':
      out = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(withLineEnding, 'utf8')]);
      break;
    case 'utf-16le':
      out = Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(withLineEnding, 'utf-16le')]);
      break;
    case 'utf-16be':
      out = Buffer.concat([Buffer.from([0xfe, 0xff]), iconv.encode(withLineEnding, 'utf-16be')]);
      break;
    default: {
      out = iconv.encode(withLineEnding, encoding);
      // Verify lossless round-trip so characters are never silently turned into '?'
      const roundTrip = iconv.decode(out, encoding);
      if (roundTrip !== withLineEnding) {
        throw new EncodingLossError(encoding);
      }
      break;
    }
  }
  return out;
}
