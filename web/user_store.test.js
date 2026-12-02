import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SESSION_COOKIE_NAME } from "./auth.js";
import { generateTotpCode } from "./totp.js";
import { createUserStore, hashPassword, verifyPassword } from "./user_store.js";

test("hashes passwords with salted scrypt and verifies them securely", () => {
  const hash1 = hashPassword("furina");
  const hash2 = hashPassword("furina");

  assert.notEqual(hash1, hash2);
  assert.doesNotMatch(hash1, /furina/);
  assert.equal(verifyPassword("furina", hash1), true);
  assert.equal(verifyPassword("Furina", hash1), false);
  assert.equal(verifyPassword("wrong", hash1), false);
});

test("seeds default fucon/furina admin in SQLite and supports multiple concurrent users", () => {
  const dir = mkdtempSync(join(tmpdir(), "awp-users-test-"));
  const dbPath = join(dir, "users.sqlite");
  let currentTime = 10_000;

  try {
    const store = createUserStore({
      filePath: dbPath,
      sessionTtlMs: 60_000,
      now: () => currentTime,
    });

    // Default admin exists and authenticates
    const initialUsers = store.listUsers();
    assert.equal(initialUsers.length, 1);
    assert.equal(initialUsers[0].username, "fucon");
    assert.equal(initialUsers[0].role, "admin");
    assert.equal("password_hash" in initialUsers[0], false);

    const admin = store.authenticate("fucon", "furina");
    assert.equal(admin?.username, "fucon");
    assert.equal(store.authenticate("fucon", "wrong"), null);

    // Raw DB must not contain plaintext password
    const rawDb = new DatabaseSync(dbPath);
    const rawRow = rawDb.prepare("SELECT password_hash FROM users WHERE username = 'fucon'").get();
    assert.match(rawRow.password_hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    rawDb.close();

    // Add multiple users
    const alice = store.createUser({ username: "alice", password: "alice_pass", role: "user" });
    const bob = store.createUser({ username: "bob_garden", password: "bob_pass", role: "user" });
    assert.equal(alice.role, "user");
    assert.equal(bob.role, "user");
    assert.equal(store.listUsers().length, 3);

    // Duplicate username (case-insensitive) is rejected
    assert.throws(
      () => store.createUser({ username: "ALICE", password: "another_password" }),
      /đã tồn tại/
    );

    // Multiple users log in simultaneously
    const adminSession = store.createSession(admin);
    const aliceAuth = store.authenticate("alice", "alice_pass");
    const bobAuth = store.authenticate("bob_garden", "bob_pass");
    assert.equal(aliceAuth?.username, "alice");
    assert.equal(bobAuth?.username, "bob_garden");

    const aliceSession = store.createSession(aliceAuth);
    const bobSession = store.createSession(bobAuth);
    assert.equal(store.getActiveSessionCount(), 3);

    assert.equal(
      store.getSessionFromRequest({ headers: { cookie: `${SESSION_COOKIE_NAME}=${aliceSession.token}` } })?.username,
      "alice"
    );
    assert.equal(
      store.getSessionFromRequest({ headers: { cookie: `${SESSION_COOKIE_NAME}=${bobSession.token}` } })?.username,
      "bob_garden"
    );

    // Password change works
    store.updateUserPassword(alice.id, "alice_new_pass");
    assert.equal(store.authenticate("alice", "alice_pass"), null);
    assert.equal(store.authenticate("alice", "alice_new_pass")?.username, "alice");

    // Cannot delete self or last admin
    assert.throws(() => store.deleteUser(admin.id, { actorUserId: admin.id }), /tự xóa/);
    assert.throws(() => store.deleteUser(admin.id), /quản trị viên cuối cùng/);

    // Deleting a user revokes their active session immediately
    store.deleteUser(bob.id, { actorUserId: admin.id });
    assert.equal(store.getSession(bobSession.token), null);
    assert.equal(store.getActiveSessionCount(), 2);

    // Persistence across reopening the SQLite database
    store.close();
    const reopened = createUserStore({
      filePath: dbPath,
      sessionTtlMs: 60_000,
      now: () => currentTime,
    });
    assert.equal(reopened.listUsers().length, 2);
    assert.equal(reopened.getSession(adminSession.token)?.username, "fucon");
    assert.equal(reopened.getSession(aliceSession.token)?.username, "alice");

    // Session expiration
    currentTime += 60_000;
    assert.equal(reopened.getSession(adminSession.token), null);
    assert.equal(reopened.getActiveSessionCount(), 0);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("enforces 1-user-1-email uniqueness, role updates, Email OTP, and Phone TOTP verification", () => {
  const dir = mkdtempSync(join(tmpdir(), "awp-2fa-test-"));
  const dbPath = join(dir, "users.sqlite");
  let currentTime = 1_700_000_000_000;

  try {
    const store = createUserStore({
      filePath: dbPath,
      sessionTtlMs: 60_000,
      now: () => currentTime,
    });

    const admin = store.listUsers()[0];

    // 1 user = 1 email max (rejects multiple emails in one field)
    assert.throws(
      () => store.updateUserEmail(admin.id, "a@gmail.com, b@gmail.com"),
      /duy nhất 1 địa chỉ email/
    );

    const updatedAdmin = store.updateUserEmail(admin.id, "Fucon@Gmail.com");
    assert.equal(updatedAdmin.email, "fucon@gmail.com");
    assert.equal(updatedAdmin.requiresVerification, true);

    // Another user cannot reuse the same email (case-insensitive)
    assert.throws(
      () => store.createUser({ username: "member1", password: "pass1234", email: "FUCON@gmail.com" }),
      /đã được sử dụng/
    );

    const member = store.createUser({
      username: "member1",
      password: "pass1234",
      role: "user",
      email: "member1@gmail.com",
    });
    assert.equal(member.email, "member1@gmail.com");

    // Grant & revoke admin role
    assert.throws(() => store.updateUserRole(admin.id, "user", { actorUserId: admin.id }), /tự hạ quyền/);
    const promoted = store.updateUserRole(member.id, "admin", { actorUserId: admin.id });
    assert.equal(promoted.role, "admin");
    const demoted = store.updateUserRole(member.id, "user", { actorUserId: admin.id });
    assert.equal(demoted.role, "user");

    // Setup Phone Authenticator (TOTP) for member
    const setup = store.beginTotpSetup(member.id);
    assert.match(setup.secret, /^[A-Z2-7]{32}$/);
    assert.match(setup.qrSvg, /^<svg/);
    assert.throws(() => store.confirmTotpSetup(member.id, "000000"), /không đúng/);

    const validTotp = generateTotpCode(setup.secret, { timestamp: currentTime });
    const withTotp = store.confirmTotpSetup(member.id, validTotp);
    assert.equal(withTotp.totpEnabled, true);
    assert.deepEqual(withTotp.verificationMethods, ["email", "totp"]);

    // 2-step login via Email OTP
    const challenge1 = store.createLoginChallenge(member.id);
    assert.deepEqual(challenge1.methods, ["email", "totp"]);
    assert.match(challenge1.emailOtp, /^\d{6}$/);
    assert.throws(
      () => store.verifyLoginChallenge(challenge1.challengeId, { method: "email", code: "000000" }),
      /Còn 4 lần thử/
    );
    const verifiedEmail = store.verifyLoginChallenge(challenge1.challengeId, {
      method: "email",
      code: challenge1.emailOtp,
    });
    assert.equal(verifiedEmail.user.username, "member1");
    assert.ok(verifiedEmail.session.token);

    // 2-step login via Phone Authenticator TOTP
    const challenge2 = store.createLoginChallenge(member.id);
    const verifiedTotp = store.verifyLoginChallenge(challenge2.challengeId, {
      method: "totp",
      code: generateTotpCode(setup.secret, { timestamp: currentTime }),
    });
    assert.equal(verifiedTotp.user.username, "member1");
    assert.ok(verifiedTotp.session.token);

    // Disable TOTP with valid code
    const disabled = store.disableTotp(member.id, {
      code: generateTotpCode(setup.secret, { timestamp: currentTime }),
    });
    assert.equal(disabled.totpEnabled, false);
    assert.deepEqual(disabled.verificationMethods, ["email"]);

    // Theme & background appearance preferences
    assert.equal(disabled.appearance.theme, "dark");
    const lightUser = store.updateAppearance(member.id, { theme: "light", bgOpacity: 45 });
    assert.equal(lightUser.appearance.theme, "light");
    assert.equal(lightUser.appearance.bgOpacity, 45);
    assert.throws(() => store.updateAppearance(member.id, { theme: "neon" }), /dark.*light/);

    const bgSet = store.setBackgroundImage(member.id, "bg-2-12345.png");
    assert.equal(bgSet.previousFile, null);
    assert.equal(bgSet.user.appearance.bgImageUrl, "/api/auth/appearance/background/bg-2-12345.png");
    const bgClear = store.setBackgroundImage(member.id, null);
    assert.equal(bgClear.previousFile, "bg-2-12345.png");
    assert.equal(bgClear.user.appearance.bgImageUrl, null);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
