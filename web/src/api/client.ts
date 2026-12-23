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
  isSymlink?: boolean;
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
  hasBom?: boolean;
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
  return `${GATEWAY_PREFIX}/api`;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

function statusFallbackMessage(status: number): string {
  if (status === 401) return '登录会话已失效，请重新登录飞牛 NAS';
  if (status === 403) return '无权访问该路径或操作被拒绝';
  if (status === 404) return '目标文件或接口不存在';
  if (status === 502 || status === 503 || status === 504) {
    return `飞牛应用网关暂时无法连接后端服务 (${status})`;
  }
  return `请求失败 (${status})`;
}

async function requestJson<T>(
  pathWithQuery: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const lang = document.documentElement.lang || navigator.language || 'zh-CN';
  const controller = new AbortController();
  const timeoutMs = init?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  let timedOut = false;
  let externallyAborted = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => {
    externallyAborted = true;
    controller.abort();
  };
  if (init?.signal) {
    if (init.signal.aborted) {
      window.clearTimeout(timer);
      throw new ApiClientError(0, 'ABORTED', '请求已取消');
    }
    init.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const headers: Record<string, string> = {
    'X-Fnos-Language': lang,
    'X-Requested-With': 'marklane-md',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body !== undefined && !('Content-Type' in headers)) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  let rawText: string;
  try {
    res = await fetch(`${getApiBase()}${pathWithQuery}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
    rawText = await res.text();
  } catch (err) {
    if (externallyAborted) {
      throw new ApiClientError(0, 'ABORTED', '请求已取消');
    }
    if (timedOut || controller.signal.aborted) {
      throw new ApiClientError(0, 'TIMEOUT', '请求超时，请检查 NAS 网络后重试');
    }
    throw new ApiClientError(0, 'NETWORK_ERROR', err instanceof Error ? err.message : '网络连接失败');
  } finally {
    window.clearTimeout(timer);
    init?.signal?.removeEventListener('abort', onExternalAbort);
  }

  let data: Record<string, unknown> | null = null;
  if (rawText.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object') {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    throw new ApiClientError(
      res.status,
      typeof data?.code === 'string' ? data.code : 'REQUEST_FAILED',
      typeof data?.message === 'string' ? data.message : statusFallbackMessage(res.status),
      data ?? {},
    );
  }

  if (data === null) {
    throw new ApiClientError(
      res.status,
      'INVALID_RESPONSE',
      '服务器返回非预期格式（可能需要重新登录飞牛 NAS）',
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

  openFile: (
    filePath: string,
    opts?: { encoding?: SupportedEncoding; entry?: boolean; signal?: AbortSignal },
  ) => {
    const params = new URLSearchParams({ path: filePath });
    if (opts?.encoding) params.set('encoding', opts.encoding);
    if (opts?.entry) params.set('entry', '1');
    return requestJson<OpenedDocument>(`/file?${params.toString()}`, { signal: opts?.signal });
  },

  saveFile: (params: {
    path: string;
    content: string;
    encoding: SupportedEncoding;
    originalEncoding?: SupportedEncoding;
    hasBom?: boolean;
    lineEnding: LineEnding;
    expectedSha256?: string;
    forceOverwrite?: boolean;
  }) =>
    requestJson<{
      ok: boolean;
      path: string;
      sha256: string;
      byteLength: number;
      mtimeMs: number;
      atomicWrite?: boolean;
      snapshotRecorded?: boolean;
    }>(
      '/file',
      {
        method: 'PUT',
        body: JSON.stringify(params),
        timeoutMs: 60_000,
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

  searchWorkspace: (
    params: {
      root: string;
      q: string;
      regex?: boolean;
      caseSensitive?: boolean;
    },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams({ root: params.root, q: params.q });
    if (params.regex) qs.set('regex', '1');
    if (params.caseSensitive) qs.set('caseSensitive', '1');
    return requestJson<{
      hits: SearchHit[];
      scannedFiles: number;
      skippedFiles: number;
      truncated: boolean;
      partial?: boolean;
    }>(`/search?${qs.toString()}`, { signal, timeoutMs: 45_000 });
  },

  listHistory: (filePath: string) =>
    requestJson<{ path: string; snapshots: HistorySnapshotMeta[] }>(
      `/history?path=${encodeURIComponent(filePath)}`,
    ),

  getHistoryContent: (filePath: string, id: string) =>
    requestJson<{ meta: HistorySnapshotMeta; content: string }>(
      `/history/content?path=${encodeURIComponent(filePath)}&id=${encodeURIComponent(id)}`,
    ),

  createSnapshot: (
    filePath: string,
    content: string,
    reason: 'manual' | 'pre-restore' = 'manual',
  ) =>
    requestJson<{ ok: boolean; snapshot: HistorySnapshotMeta | null }>('/history/snapshot', {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content, reason }),
    }),

  uploadImage: (params: {
    docPath: string;
    mimeType: string;
    base64Data: string;
    originalName?: string;
    mode?: 'doc-assets' | 'assets-folder' | 'same-folder' | 'custom-folder' | 'shared-assets';
    customFolder?: string;
    preferRelativePath?: boolean;
    useDotSlashPrefix?: boolean;
    escapeUrl?: boolean;
  }) =>
    requestJson<{
      ok: boolean;
      relativeMarkdownPath: string;
      absolutePath: string;
      byteLength: number;
    }>('/image/upload', {
      method: 'POST',
      body: JSON.stringify(params),
      timeoutMs: 60_000,
    }),

  buildImageProxyUrl: (docPath: string, src: string): string => {
    if (/^(?:https?:|data:image\/|blob:)/i.test(src)) {
      return src;
    }
    const qs = new URLSearchParams({ docPath, src });
    return `${getApiBase()}/image?${qs.toString()}`;
  },
};
