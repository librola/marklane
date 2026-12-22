import type { IncomingMessage } from 'node:http';
import type { TrimUserContext } from './types.js';

export class AuthError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
  }
}

function readSingleHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && value.length > 0) return value[0]?.trim();
  return undefined;
}

/**
 * Extract trusted user identity exclusively from fnOS Unified Gateway headers:
 * X-Trim-Userid, X-Trim-Isadmin, X-Trim-Username.
 * Never reads identity from query params, body, or cookies.
 */
export function extractGatewayUser(
  req: IncomingMessage,
  devMode: boolean,
): TrimUserContext {
  const rawUserId = readSingleHeader(req, 'x-trim-userid');
  const rawIsAdmin = readSingleHeader(req, 'x-trim-isadmin');
  const rawUsername = readSingleHeader(req, 'x-trim-username');

  if (!rawUserId) {
    if (devMode) {
      return { uid: 1000, username: 'dev-user', isAdmin: true };
    }
    throw new AuthError('Missing trusted gateway identity header X-Trim-Userid', 401);
  }

  if (!/^[0-9]+$/.test(rawUserId)) {
    throw new AuthError('Invalid X-Trim-Userid header', 401);
  }

  const parsedId = Number(rawUserId);
  if (!Number.isSafeInteger(parsedId) || parsedId < 0) {
    throw new AuthError('Out-of-range X-Trim-Userid header', 401);
  }

  const isAdmin = rawIsAdmin === '1' || rawIsAdmin?.toLowerCase() === 'true';
  const username = rawUsername && rawUsername.length <= 128 ? rawUsername : `user-${parsedId}`;

  return {
    uid: parsedId,
    username,
    isAdmin,
  };
}
