import { TrimApp, type AppAuthResult, type PlatformConfig } from '@trimjs/web-app';

export const APP_NAME = 'fnos-md-editor';
export const GATEWAY_PREFIX = '/app/fnos-md-editor';
const CALLBACK_PATH = `${GATEWAY_PREFIX}/callback.html`;
const STATE_STORAGE_KEY = `${APP_NAME}:auth-state-v2`;
const STATE_PREFIX = `${APP_NAME}:auth-state-v3:`;
const AUTH_MESSAGE_TYPE = `${APP_NAME}:auth-result`;
const AUTH_ACK_TYPE = `${APP_NAME}:auth-ack`;
const STATE_TTL_MS = 10 * 60 * 1000;

const sdk = new TrimApp({ appName: APP_NAME });
let sdkReadyPromise: Promise<void> | null = null;

function ensureSdkReady(): Promise<void> {
  if (!sdkReadyPromise) {
    sdkReadyPromise = sdk.ready().catch(() => undefined);
  }
  return sdkReadyPromise;
}

export interface HostEnvState {
  isWeb: boolean;
  isStandaloneWeb: boolean;
  theme: 'light' | 'dark';
  language: string;
  systemVersion?: string;
}

interface StoredAuthState {
  state: string;
  kind: 'folder' | 'file';
  createdAt: number;
}

function safeStorageSet(storage: Storage | undefined, key: string, value: string): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeStorageGet(storage: Storage | undefined, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageRemove(storage: Storage | undefined, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore
  }
}

function createAuthState(kind: 'folder' | 'file'): string {
  const state =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const payload: StoredAuthState = { state, kind, createdAt: Date.now() };
  const raw = JSON.stringify(payload);
  const key = `${STATE_PREFIX}${state}`;
  safeStorageSet(typeof localStorage !== 'undefined' ? localStorage : undefined, key, raw);
  safeStorageSet(typeof sessionStorage !== 'undefined' ? sessionStorage : undefined, key, raw);
  return state;
}

function readStoredAuthState(state: string): StoredAuthState | null {
  const key = `${STATE_PREFIX}${state}`;
  const raw =
    safeStorageGet(typeof localStorage !== 'undefined' ? localStorage : undefined, key) ||
    safeStorageGet(typeof sessionStorage !== 'undefined' ? sessionStorage : undefined, key) ||
    safeStorageGet(typeof localStorage !== 'undefined' ? localStorage : undefined, STATE_STORAGE_KEY) ||
    safeStorageGet(typeof sessionStorage !== 'undefined' ? sessionStorage : undefined, STATE_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAuthState>;
    if (typeof parsed.state === 'string' && typeof parsed.createdAt === 'number') {
      if (Date.now() - parsed.createdAt <= STATE_TTL_MS) {
        return {
          state: parsed.state,
          kind: parsed.kind === 'file' ? 'file' : 'folder',
          createdAt: parsed.createdAt,
        };
      }
    }
  } catch {
    // ignore malformed storage
  }
  return null;
}

function clearStoredAuthState(state: string): void {
  const key = `${STATE_PREFIX}${state}`;
  safeStorageRemove(typeof localStorage !== 'undefined' ? localStorage : undefined, key);
  safeStorageRemove(typeof sessionStorage !== 'undefined' ? sessionStorage : undefined, key);
}

function validateAndConsumeAuthState(returnedState?: string): StoredAuthState | null {
  if (!returnedState) return null;
  const stored = readStoredAuthState(returnedState);
  if (!stored || stored.state !== returnedState) {
    return null;
  }
  clearStoredAuthState(returnedState);
  return stored;
}

export async function initializeHostEnvironment(callbacks: {
  onThemeChange?: (theme: 'light' | 'dark') => void;
  onLanguageChange?: (language: string) => void;
}): Promise<HostEnvState> {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;

  let config: PlatformConfig | null = null;
  try {
    await ensureSdkReady();
    if (!sdk.isStandaloneWeb) {
      config = await sdk.getPlatformConfig();
    }
  } catch {
    // Graceful fallback outside fnOS host
  }

  const theme: 'light' | 'dark' =
    config?.theme === 'dark' || config?.theme === 'light'
      ? config.theme
      : prefersDark
        ? 'dark'
        : 'light';
  const language = config?.language || navigator.language || 'zh-CN';

  document.documentElement.lang = language;

  // Register host theme/language listeners whenever inside fnOS Web host
  if (config && sdk.isWeb === true && sdk.isStandaloneWeb === false) {
    void sdk
      .$on('os/theme', (nextTheme: string) => {
        if (nextTheme === 'dark' || nextTheme === 'light') {
          callbacks.onThemeChange?.(nextTheme);
        }
      })
      .catch(() => undefined);
    void sdk
      .$on('os/language', (nextLang: string) => {
        if (typeof nextLang === 'string' && nextLang) {
          document.documentElement.lang = nextLang;
          callbacks.onLanguageChange?.(nextLang);
        }
      })
      .catch(() => undefined);
  }

  return {
    isWeb: sdk.isWeb,
    isStandaloneWeb: sdk.isStandaloneWeb,
    theme,
    language,
    systemVersion: config?.systemVersion,
  };
}

function isStandaloneWebRuntime(): boolean {
  if (sdk.isStandaloneWeb) return true;
  // Fast heuristic before sdk.ready() completes: top-level browser tab (not iframe, not flutter webview)
  if (typeof window !== 'undefined' && sdk.isWeb) {
    try {
      const inIframe = window.self !== window.top;
      if (!inIframe) return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function openStandaloneAuthPopup(
  action: 'pickUserFile' | 'pickSharedFile' | 'authorizeUserFile',
  params: Record<string, unknown>,
  preopenedPopup: Window | null = null,
): Promise<void> {
  // Reserve popup synchronously inside the user click gesture before awaiting async SDK URL resolution
  const popup = preopenedPopup ?? window.open('about:blank', '_blank', 'width=760,height=640');
  if (!popup) {
    throw new Error('浏览器拦截了授权弹窗，请允许此站点弹出窗口后重试');
  }
  try {
    await ensureSdkReady();
    const url = await sdk.buildAppAuthUrl(action as never, params as never);
    if (typeof url !== 'string' || !url.trim()) {
      throw new Error('生成飞牛授权链接失败');
    }
    popup.location.href = url;
  } catch (err) {
    try {
      popup.close();
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Pick a user folder for personal authorization. Must only be called from a direct user click.
 */
export async function pickUserFolder(): Promise<{ paths: string[]; openedExternalAuth: boolean }> {
  if (isStandaloneWebRuntime()) {
    const state = createAuthState('folder');
    await openStandaloneAuthPopup('pickUserFile', {
      appName: APP_NAME,
      directory: true,
      sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'team'],
      redirectUri: CALLBACK_PATH,
      state,
    });
    return { paths: [], openedExternalAuth: true };
  }

  await ensureSdkReady();
  if (sdk.isStandaloneWeb) {
    const state = createAuthState('folder');
    await openStandaloneAuthPopup('pickUserFile', {
      appName: APP_NAME,
      directory: true,
      sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'team'],
      redirectUri: CALLBACK_PATH,
      state,
    });
    return { paths: [], openedExternalAuth: true };
  }

  const res = await sdk.pickUserFile({
    directory: true,
    title: '选择 Markdown 笔记目录',
    okText: '授权并打开',
    sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'team'],
  });
  if (!res || res.code !== 0) {
    throw new Error(res?.msg || '目录授权已取消或失败');
  }
  return { paths: res.data ?? [], openedExternalAuth: false };
}

/**
 * Pick one or more Markdown files directly. Must only be called from a direct user click.
 */
export async function pickSingleMarkdownFile(): Promise<{
  paths: string[];
  openedExternalAuth: boolean;
}> {
  if (isStandaloneWebRuntime()) {
    const state = createAuthState('file');
    await openStandaloneAuthPopup('pickUserFile', {
      appName: APP_NAME,
      directory: false,
      accept: ['.md', '.markdown', '.mdown', '.mkd', '.mdx', '.txt'],
      sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'team'],
      redirectUri: CALLBACK_PATH,
      state,
    });
    return { paths: [], openedExternalAuth: true };
  }

  await ensureSdkReady();
  if (sdk.isStandaloneWeb) {
    const state = createAuthState('file');
    await openStandaloneAuthPopup('pickUserFile', {
      appName: APP_NAME,
      directory: false,
      accept: ['.md', '.markdown', '.mdown', '.mkd', '.mdx', '.txt'],
      sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'team'],
      redirectUri: CALLBACK_PATH,
      state,
    });
    return { paths: [], openedExternalAuth: true };
  }

  const res = await sdk.pickUserFile({
    directory: false,
    multiple: false,
    accept: ['.md', '.markdown', '.mdown', '.mkd', '.mdx', '.txt'],
    title: '选择 Markdown 文档',
    okText: '打开',
    sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'team'],
  });
  if (!res || res.code !== 0) {
    throw new Error(res?.msg || '文件选择已取消');
  }
  return { paths: res.data ?? [], openedExternalAuth: false };
}

/**
 * Request administrator shared folder authorization (admin only). Must be called from a user click.
 */
export async function pickSharedFolder(): Promise<{ paths: string[]; openedExternalAuth: boolean }> {
  const sharedGroups = ['myFiles', 'otherShare', 'team', 'storage'] as const;
  if (isStandaloneWebRuntime()) {
    const state = createAuthState('folder');
    await openStandaloneAuthPopup('pickSharedFile', {
      appName: APP_NAME,
      sidebarGroup: [...sharedGroups],
      redirectUri: CALLBACK_PATH,
      state,
    });
    return { paths: [], openedExternalAuth: true };
  }

  await ensureSdkReady();
  if (sdk.isStandaloneWeb) {
    const state = createAuthState('folder');
    await openStandaloneAuthPopup('pickSharedFile', {
      appName: APP_NAME,
      sidebarGroup: [...sharedGroups],
      redirectUri: CALLBACK_PATH,
      state,
    });
    return { paths: [], openedExternalAuth: true };
  }

  const res = await sdk.pickSharedFile({
    title: '选择全员共享笔记目录（管理员）',
    okText: '确认共享授权',
    sidebarGroup: [...sharedGroups] as never,
  });
  if (!res || res.code !== 0) {
    throw new Error(res?.msg || '共享目录授权未完成');
  }
  return { paths: res.data ?? [], openedExternalAuth: false };
}

/**
 * Authorize a specific folder (e.g. parent directory of a file opened from file manager).
 * Must be called from a direct user click.
 */
export async function authorizeSpecificUserFolder(
  folderPath: string,
): Promise<{ authorized: boolean; openedExternalAuth: boolean }> {
  if (isStandaloneWebRuntime()) {
    const state = createAuthState('folder');
    await openStandaloneAuthPopup('authorizeUserFile', {
      appName: APP_NAME,
      path: folderPath,
      redirectUri: CALLBACK_PATH,
      state,
    });
    return { authorized: false, openedExternalAuth: true };
  }

  await ensureSdkReady();
  if (sdk.isStandaloneWeb) {
    const state = createAuthState('folder');
    await openStandaloneAuthPopup('authorizeUserFile', {
      appName: APP_NAME,
      path: folderPath,
      redirectUri: CALLBACK_PATH,
      state,
    });
    return { authorized: false, openedExternalAuth: true };
  }

  const res = await sdk.authorizeUserFile(folderPath);
  if (!res || res.code !== 0) {
    throw new Error(res?.msg || '目录授权未通过');
  }
  return { authorized: Boolean(res.data), openedExternalAuth: false };
}

/**
 * Same-origin callback handler executed on /app/fnos-md-editor/callback.html.
 * Delivers result to opener (which strictly validates & consumes state and replies auth-ack).
 */
export function handleAuthCallback(): { ok: boolean; message: string } {
  const result: AppAuthResult = sdk.parseAppAuthCallback(window.location.href);
  const returnedState = typeof result?.state === 'string' ? result.state : undefined;

  if (window.opener && !window.opener.closed) {
    window.opener.postMessage(
      {
        type: AUTH_MESSAGE_TYPE,
        result,
      },
      window.location.origin,
    );
    // Give opener a brief moment to send auth-ack before fallback close
    window.setTimeout(() => {
      window.close();
    }, 400);
    return {
      ok: result.status !== 'error',
      message:
        result.status === 'success'
          ? '授权已完成，正在返回 MarkLane - Markdown 编辑器…'
          : '授权未完成，您可以返回应用重试。',
    };
  }

  // Standalone redirect without opener: validate state locally
  if (!validateAndConsumeAuthState(returnedState)) {
    return { ok: false, message: '授权回调安全状态（state）校验失败，请返回应用重新操作。' };
  }

  return {
    ok: result.status !== 'error',
    message:
      result.status === 'success'
        ? '授权已完成，您可以关闭此窗口并返回 MarkLane - Markdown 编辑器。'
        : '授权未完成，您可以返回应用并点击“刷新授权状态”。',
  };
}

export function listenForAuthCallbackMessage(
  onResult: (result: AppAuthResult & { kind?: 'folder' | 'file' }) => void,
): () => void {
  const listener = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    if (event.data?.type !== AUTH_MESSAGE_TYPE) return;
    const result = event.data.result as AppAuthResult | undefined;
    const returnedState = typeof result?.state === 'string' ? result.state : undefined;
    const stored = result ? validateAndConsumeAuthState(returnedState) : null;
    if (!result || !stored) {
      return;
    }
    try {
      (event.source as Window | null)?.postMessage(
        { type: AUTH_ACK_TYPE },
        window.location.origin,
      );
    } catch {
      // ignore cross-window ack failure
    }
    onResult({ ...result, kind: stored.kind });
  };
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

export async function updateHostWindowTitle(title: string): Promise<void> {
  document.title = title;
  try {
    await sdk.setTitle(title);
  } catch {
    // Ignore outside host.
  }
}

export async function updateHostExitTips(hasUnsavedChanges: boolean): Promise<void> {
  try {
    if (hasUnsavedChanges) {
      await sdk.setExitPageTips({
        title: '有未保存的文档更改',
        content: '当前文档尚有未保存的内容，确定离开吗？',
      });
    } else {
      await sdk.setExitPageTips();
    }
  } catch {
    // Ignore outside host.
  }
}

export async function openSafeExternalUrl(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, window.location.origin);
  } catch {
    return;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return;
  }
  await ensureSdkReady();
  // On fnOS Mobile App WebView (!sdk.isWeb), use sdk.openURL to launch system browser;
  // on Web, call window.open directly with noopener,noreferrer to prevent tabnabbing.
  if (!sdk.isWeb) {
    try {
      await sdk.openURL(parsed.toString(), '_blank');
      return;
    } catch {
      // fall through
    }
  }
  window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
}

export async function openHostFileManager(filePath: string): Promise<boolean> {
  try {
    await ensureSdkReady();
    if (sdk.isStandaloneWeb) return false;
    await sdk.openFileManager(filePath);
    return true;
  } catch {
    return false;
  }
}
