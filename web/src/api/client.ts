import { GATEWAY_PREFIX } from '../fnos/trimBridge';

export type SupportedEncoding =
  | 'utf-8'
  | 'utf-8-bom'
  | 'utf-16le'
  | 'utf-16be'
  | 'gb18030'
  | 'gbk'
  | 'big5'
  | 'shift_jis'
  | 'windows-1252';

export type LineEnding = 'LF' | 'CRLF';

export interface MeResponse {
  user: { username: string; isAdmin: boolean };
  devMode: boolean;
  appName: string;
  gatewayPrefix: string;
  platform: { systemLanguage?: string; systemVersion?: string };
}

export interface RootFolderItem {
  path: string;
  semanticPath: string;
  name: string;
  scope: 'user' | 'shared';
  writable: boolean;
  deletable: boolean;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  semanticPath: string;
  isDirectory: boolean;
  isMarkdown: boolean;
  size: number;
  mtimeMs: number;
  writable: boolean;
  deletable: boolean;
}

export interface OpenedDocument {
  path: string;
  semanticPath: string;
  name: string;
  content: string;
  encoding: SupportedEncoding;
  lineEnding: LineEnding;
  byteLength: number;
  mtimeMs: number;
  sha256: string;
  hasLossyBytes: boolean;
  largeFileMode: boolean;
  withinFolderRoot: boolean;
  permissions: {
    readable: boolean;
    writable: boolean;
    deletable: boolean;
  };
}

export interface ConflictPayload {
  code: 'FILE_CONFLICT';
  message: string;
  diskSha256: string;
  diskContent: string;
  diskMtimeMs: number;
}

export interface SearchHit {
  path: string;
  semanticPath: string;
  name: string;
  line: number;
  column: number;
  preview: string;
}

export interface HistorySnapshotMeta {
  id: string;
  createdAt: number;
  reason: 'auto' | 'manual' | 'pre-restore' | 'initial';
  sha256: string;
  byteLength: number;
  lineCount: number;
  summary: string;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload: Record<string, unknown>;

  constructor(status: number, code: string, message: string, payload: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function getApiBase(): string {
  if (typeof window !== 'undefined' && window.location.pathname.startsWith(GATEWAY_PREFIX)) {
    return `${GATEWAY_PREFIX}/api`;
  }
  return `${GATEWAY_PREFIX}/api`;
}

async function requestJson<T>(pathWithQuery: string, init?: RequestInit): Promise<T> {
  const lang = document.documentElement.lang || navigator.language || 'zh-CN';
  const res = await fetch(`${getApiBase()}${pathWithQuery}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Fnos-Language': lang,
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiClientError(
      res.status,
      typeof data.code === 'string' ? data.code : 'REQUEST_FAILED',
      typeof data.message === 'string' ? data.message : `请求失败 (${res.status})`,
      data,
    );
  }
  return data as T;
}

export const api = {
  getMe: () => requestJson<MeResponse>('/me'),

  getRoots: () =>
    requestJson<{ userRoots: RootFolderItem[]; sharedRoots: RootFolderItem[] }>('/roots'),

  removeUserRoot: (folderPath: string) =>
    requestJson<{ ok: boolean }>('/roots/user', {
      method: 'DELETE',
      body: JSON.stringify({ path: folderPath }),
    }),

  removeSharedRoot: (folderPath: string) =>
    requestJson<{ ok: boolean }>('/roots/shared', {
      method: 'DELETE',
      body: JSON.stringify({ path: folderPath }),
    }),

  listTree: (dir: string) =>
    requestJson<{
      dirPath: string;
      semanticPath: string;
      writable: boolean;
      entries: DirectoryEntry[];
      truncated: boolean;
    }>(`/tree?dir=${encodeURIComponent(dir)}`),

  openFile: (filePath: string, opts?: { encoding?: SupportedEncoding; entry?: boolean }) => {
    const params = new URLSearchParams({ path: filePath });
    if (opts?.encoding) params.set('encoding', opts.encoding);
    if (opts?.entry) params.set('entry', '1');
    return requestJson<OpenedDocument>(`/file?${params.toString()}`);
  },

  saveFile: (params: {
    path: string;
    content: string;
    encoding: SupportedEncoding;
    lineEnding: LineEnding;
    expectedSha256?: string;
    forceOverwrite?: boolean;
  }) =>
    requestJson<{ ok: boolean; path: string; sha256: string; byteLength: number; mtimeMs: number }>(
      '/file',
      {
        method: 'PUT',
        body: JSON.stringify(params),
      },
    ),

  createEntry: (params: {
    parentDir: string;
    name: string;
    kind: 'file' | 'directory';
    content?: string;
  }) =>
    requestJson<{ ok: boolean; path: string; name: string; semanticPath: string }>(
      '/file/create',
      {
        method: 'POST',
        body: JSON.stringify(params),
      },
    ),

  renameEntry: (filePath: string, newName: string) =>
    requestJson<{ ok: boolean; path: string; name: string; semanticPath: string }>(
      '/file/rename',
      {
        method: 'POST',
        body: JSON.stringify({ path: filePath, newName }),
      },
    ),

  deleteEntry: (filePath: string) =>
    requestJson<{ ok: boolean }>('/file', {
      method: 'DELETE',
      body: JSON.stringify({ path: filePath }),
    }),

  searchWorkspace: (params: {
    root: string;
    q: string;
    regex?: boolean;
    caseSensitive?: boolean;
  }) => {
    const qs = new URLSearchParams({ root: params.root, q: params.q });
    if (params.regex) qs.set('regex', '1');
    if (params.caseSensitive) qs.set('caseSensitive', '1');
    return requestJson<{
      hits: SearchHit[];
      scannedFiles: number;
      skippedFiles: number;
      truncated: boolean;
    }>(`/search?${qs.toString()}`);
  },

  listHistory: (filePath: string) =>
    requestJson<{ path: string; snapshots: HistorySnapshotMeta[] }>(
      `/history?path=${encodeURIComponent(filePath)}`,
    ),

  getHistoryContent: (filePath: string, id: string) =>
    requestJson<{ meta: HistorySnapshotMeta; content: string }>(
      `/history/content?path=${encodeURIComponent(filePath)}&id=${encodeURIComponent(id)}`,
    ),

  createSnapshot: (filePath: string, content: string, reason: 'manual' | 'pre-restore' = 'manual') =>
    requestJson<{ ok: boolean; snapshot: HistorySnapshotMeta | null }>('/history/snapshot', {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content, reason }),
    }),

  uploadImage: (params: {
    docPath: string;
    mimeType: string;
    base64Data: string;
    originalName?: string;
    mode?: 'doc-assets' | 'shared-assets';
  }) =>
    requestJson<{
      ok: boolean;
      relativeMarkdownPath: string;
      absolutePath: string;
      byteLength: number;
    }>('/image/upload', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  buildImageProxyUrl: (docPath: string, src: string): string => {
    if (/^(?:https?:|data:image\/|blob:)/i.test(src)) {
      return src;
    }
    const qs = new URLSearchParams({ docPath, src });
    return `${getApiBase()}/image?${qs.toString()}`;
  },
};
