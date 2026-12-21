import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SESSION_MAX_AGE,
  SESSION_RENEW_AFTER,
  renewedSessionToken,
  sessionCookieOptions,
  signSession,
  verifySession,
  verifySessionPayload,
} from "./session";

const nowSeconds = () => Math.floor(Date.now() / 1000);

test("signSession/verifySession: round-trips a userId", async () => {
  const before = nowSeconds();
  const token = await signSession("user-123");
  assert.equal(await verifySession(token), "user-123");
  const payload = await verifySessionPayload(token);
  assert.equal(payload?.userId, "user-123");
  assert.equal(payload?.sessionVersion, 0);
  // Default lifetime = SESSION_MAX_AGE, and the cookie lives exactly as long.
  assert.ok(payload!.expiresAt >= before + SESSION_MAX_AGE);
  assert.ok(payload!.expiresAt <= nowSeconds() + SESSION_MAX_AGE);
  assert.equal(sessionCookieOptions.maxAge, SESSION_MAX_AGE);
  assert.equal(SESSION_MAX_AGE, 60 * 60 * 24 * 30);
});

test("session payload carries the revocation version and expiry", async () => {
  const before = nowSeconds();
  const token = await signSession("user-123", 600, 7);
  const payload = await verifySessionPayload(token);
  assert.equal(payload?.userId, "user-123");
  assert.equal(payload?.sessionVersion, 7);
  assert.ok(payload!.expiresAt >= before + 600);
  assert.ok(payload!.expiresAt <= nowSeconds() + 600);
});

test("renewedSessionToken: a fresh session is left alone", async () => {
  const session = await verifySessionPayload(await signSession("user-123"));
  assert.equal(await renewedSessionToken(session!), null);
  // Just under the threshold: still no renewal.
  assert.equal(
    await renewedSessionToken(
      session!,
      nowSeconds() + SESSION_RENEW_AFTER - 60,
    ),
    null,
  );
});

test("renewedSessionToken: an older session is re-signed for the same user and version", async () => {
  const now = nowSeconds();
  // Issued 2 days ago with the full lifetime.
  const session = {
    userId: "user-123",
    sessionVersion: 7,
    expiresAt: now - 2 * 86400 + SESSION_MAX_AGE,
  };
  const renewed = await renewedSessionToken(session, now);
  assert.ok(renewed);
  const payload = await verifySessionPayload(renewed);
  assert.equal(payload?.userId, "user-123");
  // The version comes from the old token, never from anywhere else: renewal
  // must not turn a revoked session into a valid one.
  assert.equal(payload?.sessionVersion, 7);
  assert.ok(payload!.expiresAt > session.expiresAt);
  assert.ok(payload!.expiresAt >= now + SESSION_MAX_AGE);
});

test("renewedSessionToken: a short-lived (pre-30-day) token is upgraded on first use", async () => {
  const session = await verifySessionPayload(
    await signSession("user-123", 60 * 60 * 8, 3),
  );
  const payload = await verifySessionPayload(
    await renewedSessionToken(session!),
  );
  assert.equal(payload?.sessionVersion, 3);
  assert.ok(payload!.expiresAt > session!.expiresAt);
});

test("verifySession: rejects a tampered signature", async () => {
  const token = await signSession("user-123");
  const [userId, version, exp, sig] = token.split(".");
  // Flip the FIRST signature char — its 6 bits are all meaningful. (The LAST
  // base64url char of a 32-byte HMAC carries 2 unused bits, so flipping it can
  // decode to the same bytes and still verify — which made this test flaky.)
  const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
  assert.equal(
    await verifySession(`${userId}.${version}.${exp}.${flipped}`),
    null,
  );
});

test("verifySession: rejects a tampered payload (userId swap)", async () => {
  const token = await signSession("user-123");
  const [, version, exp, sig] = token.split(".");
  // Re-assemble with a different userId but the original signature.
  assert.equal(
    await verifySession(`attacker.${version}.${exp}.${sig}`),
    null,
  );
});

test("verifySession: rejects malformed / empty tokens", async () => {
  assert.equal(await verifySession(undefined), null);
  assert.equal(await verifySession(null), null);
  assert.equal(await verifySession(""), null);
  assert.equal(await verifySession("only.two"), null);
  assert.equal(await verifySession("a.b.c.d.e"), null);
  assert.equal(await verifySession("a.-1.9999999999.signature"), null);
});

test("verifySession: rejects an expired token", async () => {
  const expired = await signSession("user-123", -10); // exp 10s in the past
  assert.equal(await verifySession(expired), null);
});

test("verifySession: fails closed on undecodable signature", async () => {
  assert.equal(
    await verifySession("user.0.9999999999.@@@not-base64@@@"),
    null,
  );
});
