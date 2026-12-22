import { TrimApp, type AppAuthResult, type PlatformConfig } from '@trimjs/web-app';

export const APP_NAME = 'fnos-md-editor';
export const GATEWAY_PREFIX = '/app/fnos-md-editor';
const CALLBACK_PATH = `${GATEWAY_PREFIX}/callback.html`;
const STATE_STORAGE_KEY = `${APP_NAME}:auth-state`;
const AUTH_MESSAGE_TYPE = `${APP_NAME}:auth-result`;

const sdk = new TrimApp({ appName: APP_NAME });

export interface HostEnvState {
  isWeb: boolean;
  isStandaloneWeb: boolean;
  theme: 'light' | 'dark';
  language: string;
  systemVersion?: string;
}

function createAuthState(): string {
  const state =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  sessionStorage.setItem(STATE_STORAGE_KEY, state);
  return state;
}

function consumeAndValidateState(returnedState?: string): boolean {
  const expected = sessionStorage.getItem(STATE_STORAGE_KEY);
  sessionStorage.removeItem(STATE_STORAGE_KEY);
  return Boolean(expected && returnedState && expected === returnedState);
}

export async function initializeHostEnvironment(callbacks: {
  onThemeChange?: (theme: 'light' | 'dark') => void;
  onLanguageChange?: (language: string) => void;
}): Promise<HostEnvState> {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;

  let config: PlatformConfig | null = null;
  if (!sdk.isStandaloneWeb) {
    try {
      config = await Promise.race<PlatformConfig | null>([
        sdk.ready().then(() => sdk.getPlatformConfig()),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 600)),
      ]);
    } catch {
      // Graceful fallback when running outside host or on older host versions.
    }
  }

  const theme: 'light' | 'dark' =
    config?.theme === 'dark' || config?.theme === 'light'
      ? config.theme
      : prefersDark
        ? 'dark'
        : 'light';
  const language = config?.language || navigator.language || 'zh-CN';

  document.documentElement.lang = language;

  // Strictly register $on only when host config succeeded inside fnOS Web host.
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

/**
 * Pick a user folder for personal authorization. Must only be called from a direct user click.
 */
export async function pickUserFolder(): Promise<{ paths: string[]; openedExternalAuth: boolean }> {
  if (sdk.isStandaloneWeb) {
    const state = createAuthState();
    await sdk.openAppAuth(
      'pickUserFile',
      {
        appName: APP_NAME,
        directory: true,
        sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'team'],
        redirectUri: CALLBACK_PATH,
        state,
      },
      { target: '_blank', features: 'width=760,height=640' },
    );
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
  if (sdk.isStandaloneWeb) {
    const state = createAuthState();
    await sdk.openAppAuth(
      'pickUserFile',
      {
        appName: APP_NAME,
        directory: false,
        accept: ['.md', '.markdown', '.mdown', '.mkd', '.txt'],
        sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'team'],
        redirectUri: CALLBACK_PATH,
        state,
      },
      { target: '_blank', features: 'width=760,height=640' },
    );
    return { paths: [], openedExternalAuth: true };
  }

  const res = await sdk.pickUserFile({
    directory: false,
    multiple: false,
    accept: ['.md', '.markdown', '.mdown', '.mkd', '.txt'],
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
  if (sdk.isStandaloneWeb) {
    const state = createAuthState();
    await sdk.openAppAuth(
      'pickSharedFile',
      {
        appName: APP_NAME,
        sidebarGroup: ['myFiles', 'otherShare', 'team'],
        redirectUri: CALLBACK_PATH,
        state,
      },
      { target: '_blank', features: 'width=760,height=640' },
    );
    return { paths: [], openedExternalAuth: true };
  }

  const res = await sdk.pickSharedFile({
    title: '选择全员共享笔记目录（管理员）',
    okText: '确认共享授权',
    sidebarGroup: ['myFiles', 'otherShare', 'team'],
  });
  if (!res || res.code !== 0) {
    throw new Error(res?.msg || '共享目录授权未完成');
  }
  return { paths: res.data ?? [], openedExternalAuth: false };
}

/**
 * Authorize a specific folder (e.g. parent directory of a single-file-opened markdown document
 * so its relative images can load). Must be called from a direct user click.
 */
export async function authorizeSpecificUserFolder(
  folderPath: string,
): Promise<{ authorized: boolean; openedExternalAuth: boolean }> {
  if (sdk.isStandaloneWeb) {
    const state = createAuthState();
    await sdk.openAppAuth(
      'authorizeUserFile',
      {
        appName: APP_NAME,
        path: folderPath,
        redirectUri: CALLBACK_PATH,
        state,
      },
      { target: '_blank', features: 'width=760,height=640' },
    );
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
 */
export function handleAuthCallback(): { ok: boolean; message: string } {
  const result: AppAuthResult = sdk.parseAppAuthCallback(window.location.href);
  const returnedState = typeof result?.state === 'string' ? result.state : undefined;

  if (!consumeAndValidateState(returnedState)) {
    return { ok: false, message: '授权回调安全状态（state）校验失败，请返回应用重新操作。' };
  }

  if (window.opener && !window.opener.closed) {
    window.opener.postMessage(
      {
        type: AUTH_MESSAGE_TYPE,
        result,
      },
      window.location.origin,
    );
  }

  window.close();
  return {
    ok: result.status !== 'error',
    message:
      result.status === 'success'
        ? '授权已完成，您可以关闭此窗口并返回飞牛 Markdown 编辑器。'
        : '授权未完成，您可以返回应用并点击“刷新授权状态”。',
  };
}

export function listenForAuthCallbackMessage(
  onResult: (result: AppAuthResult) => void,
): () => void {
  const listener = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    if (event.data?.type !== AUTH_MESSAGE_TYPE) return;
    onResult(event.data.result as AppAuthResult);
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
        content: '当前 Markdown 文档尚有未保存的内容，确定离开吗？',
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
  try {
    await sdk.openURL(parsed.toString(), '_blank');
  } catch {
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
  }
}

export async function openHostFileManager(filePath: string): Promise<void> {
  try {
    await sdk.openFileManager(filePath);
  } catch {
    // Ignore outside host.
  }
}
