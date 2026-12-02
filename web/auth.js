import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE_NAME = "awp_session";
export const DEFAULT_USERNAME = "fucon";
export const DEFAULT_PASSWORD = "furina";
export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function sha256Buffer(value) {
  return createHash("sha256").update(String(value), "utf8").digest();
}

export function timingSafeStringEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") {
    return false;
  }
  return timingSafeEqual(sha256Buffer(left), sha256Buffer(right));
}

export function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (typeof cookieHeader !== "string" || !cookieHeader.trim()) {
    return cookies;
  }
  for (const part of cookieHeader.split(";")) {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex <= 0) continue;
    const name = part.slice(0, separatorIndex).trim();
    const rawValue = part.slice(separatorIndex + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

export function buildSessionCookie(token, { maxAgeSeconds, secure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (Number.isFinite(maxAgeSeconds) && maxAgeSeconds >= 0) {
    parts.push(`Max-Age=${Math.floor(maxAgeSeconds)}`);
  }
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookie({ secure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function createAuthManager({
  username = DEFAULT_USERNAME,
  password = DEFAULT_PASSWORD,
  ttlMs = DEFAULT_SESSION_TTL_MS,
  now = () => Date.now(),
} = {}) {
  if (typeof username !== "string" || !username.trim()) {
    throw new Error("WEB_USERNAME must be a non-empty string");
  }
  if (typeof password !== "string" || !password) {
    throw new Error("WEB_PASSWORD must be a non-empty string");
  }
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error("Session TTL must be a positive number");
  }

  const expectedUsername = username.trim();
  const expectedPassword = password;
  const sessions = new Map();

  function pruneExpired() {
    const currentTime = now();
    for (const [token, session] of sessions.entries()) {
      if (currentTime >= session.expiresAt) {
        sessions.delete(token);
      }
    }
  }

  function verifyCredentials(inputUsername, inputPassword) {
    if (typeof inputUsername !== "string" || typeof inputPassword !== "string") {
      return false;
    }
    const usernameMatches = timingSafeStringEqual(inputUsername.trim(), expectedUsername);
    const passwordMatches = timingSafeStringEqual(inputPassword, expectedPassword);
    return usernameMatches && passwordMatches;
  }

  function createSession(authenticatedUsername = expectedUsername) {
    pruneExpired();
    const token = randomBytes(32).toString("hex");
    const createdAt = now();
    const expiresAt = createdAt + ttlMs;
    const session = {
      token,
      username: authenticatedUsername,
      createdAt,
      expiresAt,
    };
    sessions.set(token, session);
    return { ...session };
  }

  function getSession(token) {
    if (typeof token !== "string" || !token) {
      return null;
    }
    const session = sessions.get(token);
    if (!session) {
      return null;
    }
    if (now() >= session.expiresAt) {
      sessions.delete(token);
      return null;
    }
    return {
      username: session.username,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
    };
  }

  function getSessionFromRequest(request) {
    const cookies = parseCookies(request?.headers?.cookie);
    return getSession(cookies[SESSION_COOKIE_NAME]);
  }

  function destroySession(token) {
    if (typeof token !== "string" || !token) return false;
    return sessions.delete(token);
  }

  function destroySessionFromRequest(request) {
    const cookies = parseCookies(request?.headers?.cookie);
    return destroySession(cookies[SESSION_COOKIE_NAME]);
  }

  return {
    ttlMs,
    ttlSeconds: Math.floor(ttlMs / 1000),
    verifyCredentials,
    createSession,
    getSession,
    getSessionFromRequest,
    destroySession,
    destroySessionFromRequest,
    getActiveSessionCount: () => {
      pruneExpired();
      return sessions.size;
    },
  };
}
