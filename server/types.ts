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

export interface TrimUserContext {
  uid: number;
  username: string;
  isAdmin: boolean;
}

export interface AclPermission {
  path: string;
  readable: boolean;
  writable: boolean;
  deletable: boolean;
}

export interface SemanticPathItem {
  path: string;
  semanticPath: string;
}

export interface TrimOpenApiClient {
  getPlatformConfig(): Promise<{ systemLanguage?: string; systemVersion?: string }>;
  getSharedAccessibleFolders(): Promise<string[]>;
  delSharedAccessibleFolder(targetPath: string): Promise<void>;
  getUserAccessibleFolders(uid: number): Promise<string[]>;
  delUserAccessibleFolder(uid: number, targetPath: string): Promise<void>;
  checkUserACL(uid: number, paths: string[]): Promise<AclPermission[]>;
  convertPath(paths: string[], language: string): Promise<SemanticPathItem[]>;
}

export interface DecodedDocument {
  content: string;
  encoding: SupportedEncoding;
  lineEnding: LineEnding;
  byteLength: number;
  sha256: string;
  hasLossyBytes: boolean;
}

export interface FileOpenResult {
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
  permissions: {
    readable: boolean;
    writable: boolean;
    deletable: boolean;
  };
  largeFileMode: boolean;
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

export interface ServerConfig {
  appName: string;
  gatewayPrefix: string;
  wwwDir: string;
  dataDir: string;
  etcDir: string;
  tmpDir: string;
  devMode: boolean;
  devStorageRoot?: string;
  trimApi: TrimOpenApiClient;
}
