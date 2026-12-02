import test from "node:test";
import assert from "node:assert/strict";
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  generateQrCodeSvg,
  generateQrMatrix,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from "./totp.js";
import { createMailer, maskEmailAddress } from "./mailer.js";

test("encodes/decodes Base32 and matches RFC 6238 SHA-1 test vectors", () => {
  const secretBytes = Buffer.from("12345678901234567890", "ascii");
  const secretBase32 = base32Encode(secretBytes);
  assert.equal(secretBase32, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.deepEqual(base32Decode(secretBase32), secretBytes);

  // RFC 6238 Appendix B (SHA-1, 8 digits -> last 6 digits for 6-digit TOTP)
  assert.equal(generateTotpCode(secretBase32, { timestamp: 59 * 1000, digits: 8 }), "94287082");
  assert.equal(generateTotpCode(secretBase32, { timestamp: 59 * 1000, digits: 6 }), "287082");
  assert.equal(generateTotpCode(secretBase32, { timestamp: 1111111109 * 1000, digits: 8 }), "07081804");
  assert.equal(generateTotpCode(secretBase32, { timestamp: 1234567890 * 1000, digits: 8 }), "89005924");
});

test("verifies TOTP code within ±1 step window and generates otpauth URI + QR SVG", () => {
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);

  const t0 = 1_700_000_000_000;
  const codeNow = generateTotpCode(secret, { timestamp: t0 });
  const codePrev = generateTotpCode(secret, { timestamp: t0 - 30_000 });
  const codeFar = generateTotpCode(secret, { timestamp: t0 - 120_000 });

  assert.equal(verifyTotpCode(secret, codeNow, { timestamp: t0 }), true);
  assert.equal(verifyTotpCode(secret, codePrev, { timestamp: t0 }), true);
  assert.equal(verifyTotpCode(secret, codeFar, { timestamp: t0 }), false);
  assert.equal(verifyTotpCode(secret, "abcdef", { timestamp: t0 }), false);

  const uri = buildOtpAuthUri({ issuer: "Auto Water Plants", accountName: "fucon", secret });
  assert.match(uri, /^otpauth:\/\/totp\/Auto%20Water%20Plants:fucon\?/);
  assert.match(uri, new RegExp(`secret=${secret}`));
  assert.match(uri, /issuer=Auto\+Water\+Plants/);

  const matrix = generateQrMatrix(uri);
  assert.equal(matrix.length, matrix[0].length);
  assert.ok(matrix.length >= 41);

  const svg = generateQrCodeSvg(uri);
  assert.match(svg, /^<svg[^>]+>.*<\/svg>$/);
});

test("masks email addresses and falls back to console mode when SMTP is unconfigured", async () => {
  assert.equal(maskEmailAddress("fucon@gmail.com"), "fu***@gmail.com");
  assert.equal(maskEmailAddress("a@b.vn"), "a***@b.vn");

  const mailer = createMailer({ host: "", user: "", pass: "" });
  assert.equal(mailer.smtpConfigured, false);
  const res = await mailer.sendVerificationEmail({
    to: "fucon@gmail.com",
    username: "fucon",
    code: "123456",
  });
  assert.equal(res.sent, true);
  assert.equal(res.mode, "console");
  assert.equal(res.maskedTo, "fu***@gmail.com");
});
