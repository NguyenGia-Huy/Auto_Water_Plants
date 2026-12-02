import test from "node:test";
import assert from "node:assert/strict";
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
  createAuthManager,
  parseCookies,
} from "./auth.js";

test("verifies default fucon/furina credentials and rejects invalid ones", () => {
  const auth = createAuthManager();

  assert.equal(auth.verifyCredentials("fucon", "furina"), true);
  assert.equal(auth.verifyCredentials(" fucon ", "furina"), true);
  assert.equal(auth.verifyCredentials("fucon", "wrong"), false);
  assert.equal(auth.verifyCredentials("admin", "furina"), false);
  assert.equal(auth.verifyCredentials("FUCON", "furina"), false);
  assert.equal(auth.verifyCredentials("fucon", "Furina"), false);
  assert.equal(auth.verifyCredentials("", ""), false);
  assert.equal(auth.verifyCredentials(null, "furina"), false);
});

test("creates, validates, expires, and destroys sessions", () => {
  let currentTime = 1_000_000;
  const auth = createAuthManager({
    ttlMs: 60_000,
    now: () => currentTime,
  });

  const session = auth.createSession("fucon");
  assert.match(session.token, /^[0-9a-f]{64}$/);
  assert.equal(auth.getActiveSessionCount(), 1);

  const loaded = auth.getSession(session.token);
  assert.equal(loaded?.username, "fucon");

  const fromReq = auth.getSessionFromRequest({
    headers: { cookie: `other=1; ${SESSION_COOKIE_NAME}=${session.token}` },
  });
  assert.equal(fromReq?.username, "fucon");

  // Expire session
  currentTime += 60_000;
  assert.equal(auth.getSession(session.token), null);
  assert.equal(auth.getActiveSessionCount(), 0);

  // Destroy session explicitly
  const session2 = auth.createSession("fucon");
  assert.equal(auth.destroySessionFromRequest({
    headers: { cookie: `${SESSION_COOKIE_NAME}=${session2.token}` },
  }), true);
  assert.equal(auth.getSession(session2.token), null);
});

test("parses cookies and builds HttpOnly session cookies", () => {
  assert.deepEqual(
    { ...parseCookies("a=1; awp_session=abc123; theme=dark") },
    { a: "1", awp_session: "abc123", theme: "dark" }
  );

  const setCookie = buildSessionCookie("tok123", { maxAgeSeconds: 3600, secure: false });
  assert.match(setCookie, /^awp_session=tok123;/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Max-Age=3600/);
  assert.doesNotMatch(setCookie, /Secure/);

  const secureCookie = buildSessionCookie("tok123", { maxAgeSeconds: 3600, secure: true });
  assert.match(secureCookie, /; Secure$/);

  const clearCookie = buildClearSessionCookie({ secure: false });
  assert.match(clearCookie, /^awp_session=;/);
  assert.match(clearCookie, /Max-Age=0/);
});
