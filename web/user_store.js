import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_PASSWORD,
  DEFAULT_SESSION_TTL_MS,
  DEFAULT_USERNAME,
  SESSION_COOKIE_NAME,
  parseCookies,
} from "./auth.js";
import { maskEmailAddress } from "./mailer.js";
import {
  buildOtpAuthUri,
  generateQrCodeSvg,
  generateTotpSecret,
  verifyTotpCode,
} from "./totp.js";

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,32}$/;
const EMAIL_PATTERN = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;
const VALID_ROLES = new Set(["admin", "user"]);
const SCRYPT_KEY_LENGTH = 64;
const DEFAULT_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGE_ATTEMPTS = 5;

function hashToken(token) {
  return createHash("sha256").update(String(token), "utf8").digest("hex");
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export function hashPassword(password) {
  if (typeof password !== "string" || password.length < 4 || password.length > 128) {
    throw new Error("Mật khẩu phải dài từ 4 đến 128 ký tự.");
  }
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof password !== "string" || typeof storedHash !== "string") {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length % 2 !== 0) {
    return false;
  }
  const expected = Buffer.from(expectedHex, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function normalizeUsername(input) {
  if (typeof input !== "string") {
    throw new Error("Tên đăng nhập phải là chuỗi ký tự.");
  }
  const trimmed = input.trim();
  if (!USERNAME_PATTERN.test(trimmed)) {
    throw new Error("Tên đăng nhập phải dài 3-32 ký tự, chỉ gồm chữ, số và ký tự _, ., -");
  }
  return trimmed;
}

export function normalizePassword(input) {
  if (typeof input !== "string" || input.length < 4 || input.length > 128) {
    throw new Error("Mật khẩu phải dài từ 4 đến 128 ký tự.");
  }
  return input;
}

export function normalizeRole(input) {
  const role = typeof input === "string" && input.trim() ? input.trim().toLowerCase() : "user";
  if (!VALID_ROLES.has(role)) {
    throw new Error("Vai trò chỉ được là 'admin' hoặc 'user'.");
  }
  return role;
}

export function normalizeEmail(input, { required = false } = {}) {
  if (input === null || input === undefined) {
    if (required) throw new Error("Vui lòng nhập địa chỉ email.");
    return null;
  }
  if (typeof input !== "string") {
    throw new Error("Địa chỉ email không hợp lệ.");
  }
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) {
    if (required) throw new Error("Vui lòng nhập địa chỉ email.");
    return null;
  }
  if (/[,;\s]/.test(trimmed) || trimmed.split("@").length !== 2) {
    throw new Error("Mỗi tài khoản chỉ được phép gán duy nhất 1 địa chỉ email hợp lệ.");
  }
  if (trimmed.length > 120 || !EMAIL_PATTERN.test(trimmed)) {
    throw new Error("Định dạng email không hợp lệ (ví dụ: ten@gmail.com).");
  }
  return trimmed;
}

function formatPublicUser(row) {
  if (!row) return null;
  const email = row.email || null;
  const totpEnabled = Boolean(row.totp_enabled);
  const methods = [];
  if (email) methods.push("email");
  if (totpEnabled) methods.push("totp");
  const theme = row.theme === "light" ? "light" : "dark";
  const bgImage = row.bg_image || null;
  const bgOpacity = Number.isInteger(row.bg_opacity) ? row.bg_opacity : 62;
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    email,
    maskedEmail: email ? maskEmailAddress(email) : null,
    totpEnabled,
    verificationMethods: methods,
    requiresVerification: methods.length > 0,
    appearance: {
      theme,
      bgImage,
      bgImageUrl: bgImage ? `/api/auth/appearance/background/${encodeURIComponent(bgImage)}` : null,
      bgOpacity,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at ?? null,
  };
}

export function createUserStore({
  filePath,
  defaultUsername = DEFAULT_USERNAME,
  defaultPassword = DEFAULT_PASSWORD,
  sessionTtlMs = DEFAULT_SESSION_TTL_MS,
  challengeTtlMs = DEFAULT_CHALLENGE_TTL_MS,
  issuer = "Auto Water Plants",
  now = () => Date.now(),
} = {}) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new Error("filePath is required for user database");
  }
  if (!Number.isFinite(sessionTtlMs) || sessionTtlMs <= 0) {
    throw new Error("Session TTL must be a positive number");
  }

  mkdirSync(dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      email TEXT COLLATE NOCASE,
      totp_secret TEXT,
      totp_pending_secret TEXT,
      totp_enabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      last_login_at TEXT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);
    CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
    CREATE TABLE IF NOT EXISTS login_challenges (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email_otp_hash TEXT,
      email_otp_expires_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS login_challenges_expires_idx ON login_challenges (expires_at);
  `);

  // Safe schema migration for existing users.sqlite files
  const existingCols = new Set(
    db.prepare("PRAGMA table_info(users)").all().map((col) => col.name)
  );
  for (const [colName, colDef] of [
    ["email", "TEXT COLLATE NOCASE"],
    ["totp_secret", "TEXT"],
    ["totp_pending_secret", "TEXT"],
    ["totp_enabled", "INTEGER NOT NULL DEFAULT 0"],
    ["theme", "TEXT NOT NULL DEFAULT 'dark'"],
    ["bg_image", "TEXT"],
    ["bg_opacity", "INTEGER NOT NULL DEFAULT 62"],
  ]) {
    if (!existingCols.has(colName)) {
      db.exec(`ALTER TABLE users ADD COLUMN ${colName} ${colDef}`);
    }
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique
      ON users (email COLLATE NOCASE)
      WHERE email IS NOT NULL AND email != ''
  `);

  const countUsersStmt = db.prepare("SELECT COUNT(*) AS count FROM users");
  const countAdminsStmt = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'");
  const selectUserByIdStmt = db.prepare(`
    SELECT id, username, role, email, totp_enabled, theme, bg_image, bg_opacity,
           created_at, updated_at, last_login_at
    FROM users WHERE id = ?
  `);
  const selectUserInternalStmt = db.prepare(`
    SELECT id, username, password_hash, role, email, totp_secret, totp_pending_secret, totp_enabled,
           theme, bg_image, bg_opacity, created_at, updated_at, last_login_at
    FROM users WHERE id = ?
  `);
  const selectUserAuthStmt = db.prepare(`
    SELECT id, username, password_hash, role, email, totp_secret, totp_pending_secret, totp_enabled,
           theme, bg_image, bg_opacity, created_at, updated_at, last_login_at
    FROM users WHERE username = ? COLLATE NOCASE
  `);
  const selectUserByEmailStmt = db.prepare(`
    SELECT id, username FROM users WHERE email = ? COLLATE NOCASE
  `);
  const selectAllUsersStmt = db.prepare(`
    SELECT id, username, role, email, totp_enabled, theme, bg_image, bg_opacity,
           created_at, updated_at, last_login_at
    FROM users
    ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, id ASC
  `);
  const insertUserStmt = db.prepare(
    "INSERT INTO users (username, password_hash, role, email) VALUES (?, ?, ?, ?)"
  );
  const updatePasswordStmt = db.prepare(
    "UPDATE users SET password_hash = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const updateRoleStmt = db.prepare(
    "UPDATE users SET role = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const updateEmailStmt = db.prepare(
    "UPDATE users SET email = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const updateAppearanceStmt = db.prepare(
    "UPDATE users SET theme = ?, bg_opacity = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const updateBgImageStmt = db.prepare(
    "UPDATE users SET bg_image = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const setPendingTotpStmt = db.prepare(
    "UPDATE users SET totp_pending_secret = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const enableTotpStmt = db.prepare(
    "UPDATE users SET totp_secret = ?, totp_pending_secret = NULL, totp_enabled = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const disableTotpStmt = db.prepare(
    "UPDATE users SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const updateLastLoginStmt = db.prepare(
    "UPDATE users SET last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
  );
  const deleteUserStmt = db.prepare("DELETE FROM users WHERE id = ?");

  const insertSessionStmt = db.prepare(
    "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
  );
  const selectSessionStmt = db.prepare(`
    SELECT
      s.token_hash,
      s.user_id,
      s.created_at,
      s.expires_at,
      u.username,
      u.role,
      u.email,
      u.totp_enabled
    FROM sessions s
    INNER JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `);
  const deleteSessionStmt = db.prepare("DELETE FROM sessions WHERE token_hash = ?");
  const deleteExpiredSessionsStmt = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");
  const countActiveSessionsStmt = db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE expires_at > ?");

  const insertChallengeStmt = db.prepare(`
    INSERT INTO login_challenges (id, user_id, email_otp_hash, email_otp_expires_at, attempts, created_at, expires_at)
    VALUES (?, ?, ?, ?, 0, ?, ?)
  `);
  const selectChallengeStmt = db.prepare(`
    SELECT id, user_id, email_otp_hash, email_otp_expires_at, attempts, created_at, expires_at
    FROM login_challenges WHERE id = ?
  `);
  const updateChallengeOtpStmt = db.prepare(`
    UPDATE login_challenges SET email_otp_hash = ?, email_otp_expires_at = ?, expires_at = ? WHERE id = ?
  `);
  const incrementChallengeAttemptsStmt = db.prepare(
    "UPDATE login_challenges SET attempts = attempts + 1 WHERE id = ?"
  );
  const deleteChallengeStmt = db.prepare("DELETE FROM login_challenges WHERE id = ?");
  const deleteExpiredChallengesStmt = db.prepare("DELETE FROM login_challenges WHERE expires_at <= ?");

  function seedDefaultAdminIfEmpty() {
    const { count } = countUsersStmt.get();
    if (count > 0) return;
    const username = normalizeUsername(defaultUsername);
    const passwordHash = hashPassword(normalizePassword(defaultPassword));
    insertUserStmt.run(username, passwordHash, "admin", null);
  }

  seedDefaultAdminIfEmpty();

  function pruneExpiredSessions() {
    deleteExpiredSessionsStmt.run(now());
  }

  function pruneExpiredChallenges() {
    deleteExpiredChallengesStmt.run(now());
  }

  function assertEmailAvailable(email, excludeUserId = null) {
    if (!email) return;
    const owner = selectUserByEmailStmt.get(email);
    if (owner && owner.id !== excludeUserId) {
      const error = new Error(
        `Email "${email}" đã được sử dụng bởi tài khoản khác. Mỗi người dùng chỉ được dùng 1 email duy nhất.`
      );
      error.code = "DUPLICATE_EMAIL";
      throw error;
    }
  }

  function listUsers() {
    return selectAllUsersStmt.all().map(formatPublicUser);
  }

  function getUserById(userId) {
    if (!Number.isInteger(userId) || userId <= 0) return null;
    return formatPublicUser(selectUserByIdStmt.get(userId));
  }

  function createUser({ username, password, role = "user", email = null }) {
    const cleanUsername = normalizeUsername(username);
    const cleanPassword = normalizePassword(password);
    const cleanRole = normalizeRole(role);
    const cleanEmail = normalizeEmail(email, { required: false });
    assertEmailAvailable(cleanEmail);
    const passwordHash = hashPassword(cleanPassword);

    try {
      const result = insertUserStmt.run(cleanUsername, passwordHash, cleanRole, cleanEmail);
      return getUserById(Number(result.lastInsertRowid));
    } catch (error) {
      const msg = String(error?.message ?? "");
      if (msg.includes("users_email_unique") || msg.includes("users.email")) {
        const dupEmail = new Error(
          `Email "${cleanEmail}" đã được sử dụng bởi tài khoản khác. Mỗi người dùng chỉ được dùng 1 email duy nhất.`
        );
        dupEmail.code = "DUPLICATE_EMAIL";
        throw dupEmail;
      }
      if (msg.includes("UNIQUE")) {
        const duplicateError = new Error(`Tên đăng nhập "${cleanUsername}" đã tồn tại.`);
        duplicateError.code = "DUPLICATE_USERNAME";
        throw duplicateError;
      }
      throw error;
    }
  }

  function updateUserPassword(userId, newPassword) {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new Error("ID tài khoản không hợp lệ.");
    }
    const existing = selectUserByIdStmt.get(userId);
    if (!existing) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    const passwordHash = hashPassword(normalizePassword(newPassword));
    updatePasswordStmt.run(passwordHash, userId);
    return getUserById(userId);
  }

  function updateUserRole(userId, newRole, { actorUserId = null } = {}) {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new Error("ID tài khoản không hợp lệ.");
    }
    const cleanRole = normalizeRole(newRole);
    const existing = selectUserByIdStmt.get(userId);
    if (!existing) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    if (existing.role === cleanRole) {
      return formatPublicUser(existing);
    }
    if (actorUserId !== null && userId === actorUserId && cleanRole !== "admin") {
      const error = new Error("Không thể tự hạ quyền tài khoản Quản trị viên đang đăng nhập.");
      error.code = "CANNOT_DEMOTE_SELF";
      throw error;
    }
    if (existing.role === "admin" && cleanRole !== "admin") {
      const { count } = countAdminsStmt.get();
      if (count <= 1) {
        const error = new Error("Không thể hạ quyền quản trị viên cuối cùng của hệ thống.");
        error.code = "LAST_ADMIN";
        throw error;
      }
    }
    updateRoleStmt.run(cleanRole, userId);
    return getUserById(userId);
  }

  function updateUserEmail(userId, email) {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new Error("ID tài khoản không hợp lệ.");
    }
    const existing = selectUserByIdStmt.get(userId);
    if (!existing) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    const cleanEmail = normalizeEmail(email, { required: false });
    assertEmailAvailable(cleanEmail, userId);
    try {
      updateEmailStmt.run(cleanEmail, userId);
      return getUserById(userId);
    } catch (error) {
      if (String(error?.message ?? "").includes("UNIQUE")) {
        const dupEmail = new Error(
          `Email "${cleanEmail}" đã được sử dụng bởi tài khoản khác. Mỗi người dùng chỉ được dùng 1 email duy nhất.`
        );
        dupEmail.code = "DUPLICATE_EMAIL";
        throw dupEmail;
      }
      throw error;
    }
  }

  function updateAppearance(userId, { theme, bgOpacity } = {}) {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new Error("ID tài khoản không hợp lệ.");
    }
    const existing = selectUserByIdStmt.get(userId);
    if (!existing) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    let nextTheme = existing.theme === "light" ? "light" : "dark";
    if (theme !== undefined) {
      if (theme !== "dark" && theme !== "light") {
        throw new Error("Chế độ giao diện chỉ hỗ trợ 'dark' hoặc 'light'.");
      }
      nextTheme = theme;
    }
    let nextOpacity = Number.isInteger(existing.bg_opacity) ? existing.bg_opacity : 62;
    if (bgOpacity !== undefined) {
      const parsed = Number(bgOpacity);
      if (!Number.isFinite(parsed) || parsed < 15 || parsed > 90) {
        throw new Error("Độ mờ lớp phủ phải nằm trong khoảng 15% đến 90%.");
      }
      nextOpacity = Math.round(parsed);
    }
    updateAppearanceStmt.run(nextTheme, nextOpacity, userId);
    return getUserById(userId);
  }

  function setBackgroundImage(userId, fileName) {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new Error("ID tài khoản không hợp lệ.");
    }
    const existing = selectUserByIdStmt.get(userId);
    if (!existing) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    const previousFile = existing.bg_image || null;
    updateBgImageStmt.run(fileName || null, userId);
    return {
      previousFile,
      user: getUserById(userId),
    };
  }

  function deleteUser(userId, { actorUserId = null } = {}) {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new Error("ID tài khoản không hợp lệ.");
    }
    if (actorUserId !== null && userId === actorUserId) {
      const error = new Error("Không thể tự xóa tài khoản đang đăng nhập.");
      error.code = "CANNOT_DELETE_SELF";
      throw error;
    }
    const existing = selectUserByIdStmt.get(userId);
    if (!existing) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    if (existing.role === "admin") {
      const { count } = countAdminsStmt.get();
      if (count <= 1) {
        const error = new Error("Không thể xóa quản trị viên cuối cùng của hệ thống.");
        error.code = "LAST_ADMIN";
        throw error;
      }
    }
    deleteUserStmt.run(userId);
    return formatPublicUser(existing);
  }

  function beginTotpSetup(userId) {
    const row = selectUserInternalStmt.get(userId);
    if (!row) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    const secret = generateTotpSecret();
    setPendingTotpStmt.run(secret, userId);
    const otpauthUri = buildOtpAuthUri({
      issuer,
      accountName: row.username,
      secret,
    });
    const qrSvg = generateQrCodeSvg(otpauthUri);
    return {
      issuer,
      accountName: row.username,
      secret,
      otpauthUri,
      qrSvg,
    };
  }

  function confirmTotpSetup(userId, code) {
    const row = selectUserInternalStmt.get(userId);
    if (!row) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    if (!row.totp_pending_secret) {
      throw new Error("Chưa khởi tạo thiết lập App Authenticator. Hãy bấm tạo mã QR trước.");
    }
    if (!verifyTotpCode(row.totp_pending_secret, code, { timestamp: now() })) {
      const err = new Error("Mã xác thực 6 số từ ứng dụng Authenticator không đúng hoặc đã hết hạn.");
      err.code = "INVALID_CODE";
      throw err;
    }
    enableTotpStmt.run(row.totp_pending_secret, userId);
    return getUserById(userId);
  }

  function disableTotp(userId, { code = "", password = "" } = {}) {
    const row = selectUserInternalStmt.get(userId);
    if (!row) {
      const notFound = new Error("Không tìm thấy tài khoản.");
      notFound.code = "USER_NOT_FOUND";
      throw notFound;
    }
    if (!row.totp_enabled) {
      return getUserById(userId);
    }
    const validByCode = Boolean(code && verifyTotpCode(row.totp_secret, code, { timestamp: now() }));
    const validByPassword = Boolean(password && verifyPassword(password, row.password_hash));
    if (!validByCode && !validByPassword) {
      const err = new Error("Vui lòng nhập đúng mã Authenticator 6 số hoặc mật khẩu tài khoản để tắt.");
      err.code = "INVALID_CODE";
      throw err;
    }
    disableTotpStmt.run(userId);
    return getUserById(userId);
  }

  function verifyCredentials(inputUsername, inputPassword) {
    if (typeof inputUsername !== "string" || typeof inputPassword !== "string") {
      return null;
    }
    const trimmed = inputUsername.trim();
    if (!trimmed || !inputPassword) {
      return null;
    }
    const row = selectUserAuthStmt.get(trimmed);
    if (!row) return null;
    if (!verifyPassword(inputPassword, row.password_hash)) {
      return null;
    }
    return formatPublicUser(row);
  }

  function authenticate(inputUsername, inputPassword) {
    const user = verifyCredentials(inputUsername, inputPassword);
    if (!user) return null;
    updateLastLoginStmt.run(user.id);
    return getUserById(user.id);
  }

  function createLoginChallenge(userId) {
    pruneExpiredChallenges();
    const row = selectUserInternalStmt.get(userId);
    if (!row) {
      throw new Error("Không tìm thấy tài khoản.");
    }
    const methods = [];
    if (row.email) methods.push("email");
    if (row.totp_enabled && row.totp_secret) methods.push("totp");
    if (methods.length === 0) {
      throw new Error("Tài khoản chưa cấu hình phương thức xác thực bước 2.");
    }

    const challengeId = randomBytes(32).toString("hex");
    const createdAt = now();
    const expiresAt = createdAt + challengeTtlMs;
    const emailOtp = row.email ? String(randomInt(100000, 1000000)) : null;
    const emailOtpHash = emailOtp ? hashToken(emailOtp) : null;
    const emailOtpExpiresAt = emailOtp ? expiresAt : null;

    insertChallengeStmt.run(
      challengeId,
      row.id,
      emailOtpHash,
      emailOtpExpiresAt,
      createdAt,
      expiresAt
    );

    return {
      challengeId,
      userId: row.id,
      username: row.username,
      methods,
      email: row.email || null,
      maskedEmail: row.email ? maskEmailAddress(row.email) : null,
      emailOtp,
      expiresAt,
      expiresMinutes: Math.max(1, Math.round(challengeTtlMs / 60000)),
    };
  }

  function regenerateEmailOtp(challengeId) {
    pruneExpiredChallenges();
    if (typeof challengeId !== "string" || !challengeId) {
      const err = new Error("Phiên xác thực không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.");
      err.code = "INVALID_CHALLENGE";
      throw err;
    }
    const challenge = selectChallengeStmt.get(challengeId);
    if (!challenge || now() >= challenge.expires_at) {
      if (challenge) deleteChallengeStmt.run(challengeId);
      const err = new Error("Phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.");
      err.code = "INVALID_CHALLENGE";
      throw err;
    }
    const userRow = selectUserInternalStmt.get(challenge.user_id);
    if (!userRow || !userRow.email) {
      const err = new Error("Tài khoản này chưa liên kết email để nhận mã.");
      err.code = "NO_EMAIL";
      throw err;
    }
    const emailOtp = String(randomInt(100000, 1000000));
    const nextExpiresAt = now() + challengeTtlMs;
    updateChallengeOtpStmt.run(hashToken(emailOtp), nextExpiresAt, nextExpiresAt, challengeId);
    return {
      challengeId,
      username: userRow.username,
      email: userRow.email,
      maskedEmail: maskEmailAddress(userRow.email),
      emailOtp,
      expiresAt: nextExpiresAt,
      expiresMinutes: Math.max(1, Math.round(challengeTtlMs / 60000)),
    };
  }

  function verifyLoginChallenge(challengeId, { method, code }) {
    pruneExpiredChallenges();
    if (typeof challengeId !== "string" || !challengeId) {
      const err = new Error("Phiên xác thực không hợp lệ. Vui lòng đăng nhập lại.");
      err.code = "INVALID_CHALLENGE";
      throw err;
    }
    const challenge = selectChallengeStmt.get(challengeId);
    if (!challenge || now() >= challenge.expires_at) {
      if (challenge) deleteChallengeStmt.run(challengeId);
      const err = new Error("Phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.");
      err.code = "INVALID_CHALLENGE";
      throw err;
    }
    const userRow = selectUserInternalStmt.get(challenge.user_id);
    if (!userRow) {
      deleteChallengeStmt.run(challengeId);
      const err = new Error("Tài khoản không tồn tại.");
      err.code = "INVALID_CHALLENGE";
      throw err;
    }

    const cleanedCode = String(code ?? "").replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleanedCode)) {
      const err = new Error("Mã xác thực phải gồm đúng 6 chữ số.");
      err.code = "INVALID_CODE";
      throw err;
    }

    let valid = false;
    if (method === "email") {
      if (!userRow.email || !challenge.email_otp_hash) {
        const err = new Error("Tài khoản này không hỗ trợ xác thực qua Email.");
        err.code = "INVALID_METHOD";
        throw err;
      }
      if (now() < challenge.email_otp_expires_at) {
        valid = timingSafeHexEqual(hashToken(cleanedCode), challenge.email_otp_hash);
      }
    } else if (method === "totp") {
      if (!userRow.totp_enabled || !userRow.totp_secret) {
        const err = new Error("Tài khoản này chưa bật App Authenticator.");
        err.code = "INVALID_METHOD";
        throw err;
      }
      valid = verifyTotpCode(userRow.totp_secret, cleanedCode, { timestamp: now() });
    } else {
      const err = new Error("Phương thức xác thực chỉ được là 'email' hoặc 'totp'.");
      err.code = "INVALID_METHOD";
      throw err;
    }

    if (!valid) {
      incrementChallengeAttemptsStmt.run(challengeId);
      const nextAttempts = challenge.attempts + 1;
      const remaining = MAX_CHALLENGE_ATTEMPTS - nextAttempts;
      if (remaining <= 0) {
        deleteChallengeStmt.run(challengeId);
        const err = new Error("Bạn đã nhập sai mã quá số lần cho phép. Vui lòng đăng nhập lại.");
        err.code = "INVALID_CHALLENGE";
        throw err;
      }
      const err = new Error(`Mã xác thực không đúng. Còn ${remaining} lần thử.`);
      err.code = "INVALID_CODE";
      throw err;
    }

    deleteChallengeStmt.run(challengeId);
    updateLastLoginStmt.run(userRow.id);
    const updatedUser = getUserById(userRow.id);
    const session = createSession(updatedUser);
    return { session, user: updatedUser };
  }

  function createSession(user) {
    pruneExpiredSessions();
    const userId = typeof user === "object" && user !== null ? user.id : user;
    const loadedUser = getUserById(userId);
    if (!loadedUser) {
      throw new Error("Không tìm thấy tài khoản để tạo phiên.");
    }
    const token = randomBytes(32).toString("hex");
    const createdAt = now();
    const expiresAt = createdAt + sessionTtlMs;
    insertSessionStmt.run(hashToken(token), loadedUser.id, createdAt, expiresAt);
    return {
      token,
      userId: loadedUser.id,
      username: loadedUser.username,
      role: loadedUser.role,
      email: loadedUser.email,
      totpEnabled: loadedUser.totpEnabled,
      createdAt,
      expiresAt,
    };
  }

  function getSession(token) {
    if (typeof token !== "string" || !token) {
      return null;
    }
    const tokenHash = hashToken(token);
    const row = selectSessionStmt.get(tokenHash);
    if (!row) {
      return null;
    }
    if (now() >= row.expires_at) {
      deleteSessionStmt.run(tokenHash);
      return null;
    }
    return {
      userId: row.user_id,
      username: row.username,
      role: row.role,
      email: row.email || null,
      totpEnabled: Boolean(row.totp_enabled),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  function getSessionFromRequest(request) {
    const cookies = parseCookies(request?.headers?.cookie);
    return getSession(cookies[SESSION_COOKIE_NAME]);
  }

  function destroySession(token) {
    if (typeof token !== "string" || !token) {
      return false;
    }
    const result = deleteSessionStmt.run(hashToken(token));
    return result.changes > 0;
  }

  function destroySessionFromRequest(request) {
    const cookies = parseCookies(request?.headers?.cookie);
    return destroySession(cookies[SESSION_COOKIE_NAME]);
  }

  function getActiveSessionCount() {
    pruneExpiredSessions();
    return countActiveSessionsStmt.get(now()).count;
  }

  return {
    filePath,
    ttlMs: sessionTtlMs,
    ttlSeconds: Math.floor(sessionTtlMs / 1000),
    listUsers,
    getUserById,
    createUser,
    updateUserPassword,
    updateUserRole,
    updateUserEmail,
    updateAppearance,
    setBackgroundImage,
    deleteUser,
    beginTotpSetup,
    confirmTotpSetup,
    disableTotp,
    verifyCredentials,
    authenticate,
    createLoginChallenge,
    regenerateEmailOtp,
    verifyLoginChallenge,
    createSession,
    getSession,
    getSessionFromRequest,
    destroySession,
    destroySessionFromRequest,
    getActiveSessionCount,
    close: () => db.close(),
  };
}
