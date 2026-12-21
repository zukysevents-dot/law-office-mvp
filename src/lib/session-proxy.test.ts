import assert from "node:assert/strict";
import { test } from "node:test";

import { NextRequest } from "next/server";

import { proxy } from "../proxy";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  signSession,
  verifySessionPayload,
} from "./session";

// Lives in src/lib (not next to src/proxy.ts) so Next can never mistake it for
// the proxy convention file.

const ORIGIN = "http://app.test";

function request(path: string, token?: string, method = "GET") {
  return new NextRequest(`${ORIGIN}${path}`, {
    method,
    headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : undefined,
  });
}

// A token issued two days ago: valid, and old enough for the sliding renewal.
const oldToken = () => signSession("user-1", SESSION_MAX_AGE - 2 * 86400, 5);
const isPassThrough = (response: Response) =>
  response.headers.get("x-middleware-next") === "1";

test("proxy: anonymous request to an app path goes to /login with from", async () => {
  const response = await proxy(request("/subjects?q=a"));
  assert.equal(response.status, 307);
  assert.equal(
    response.headers.get("location"),
    `${ORIGIN}/login?from=%2Fsubjects%3Fq%3Da`,
  );
});

test("proxy: a signed-in visitor of / goes to /dashboard, an anonymous one sees the landing", async () => {
  const signedIn = await proxy(request("/", await signSession("user-1")));
  assert.equal(signedIn.status, 307);
  assert.equal(signedIn.headers.get("location"), `${ORIGIN}/dashboard`);

  assert.ok(isPassThrough(await proxy(request("/"))));
  assert.ok(isPassThrough(await proxy(request("/", "user-1.0.9999999999.bad"))));
});

test("proxy: /login is never redirected, even with a valid token (no loop on revoked tokens)", async () => {
  for (const token of [await signSession("user-1"), await oldToken()]) {
    const response = await proxy(request("/login?from=%2Fdashboard", token));
    assert.ok(isPassThrough(response));
    assert.equal(response.headers.get("location"), null);
    assert.equal(response.headers.get("set-cookie"), null);
  }
});

test("proxy: a fresh session is not re-issued", async () => {
  const response = await proxy(request("/dashboard", await signSession("user-1")));
  assert.ok(isPassThrough(response));
  assert.equal(response.headers.get("set-cookie"), null);
});

test("proxy: a session older than a day is re-issued on GET with the same user and version", async () => {
  const response = await proxy(request("/dashboard", await oldToken()));
  assert.ok(isPassThrough(response));

  const cookie = response.cookies.get(SESSION_COOKIE);
  assert.ok(cookie);
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.sameSite, "lax");
  assert.equal(cookie.path, "/");
  assert.equal(cookie.maxAge, SESSION_MAX_AGE);

  const payload = await verifySessionPayload(cookie.value);
  assert.equal(payload?.userId, "user-1");
  assert.equal(payload?.sessionVersion, 5);
  assert.ok(payload!.expiresAt >= Math.floor(Date.now() / 1000) + SESSION_MAX_AGE - 5);
});

test("proxy: a POST (server action) never re-issues the cookie", async () => {
  const response = await proxy(request("/dashboard", await oldToken(), "POST"));
  assert.ok(isPassThrough(response));
  assert.equal(response.headers.get("set-cookie"), null);
});

test("proxy: an expired token is not renewed", async () => {
  const response = await proxy(request("/dashboard", await signSession("user-1", -10)));
  assert.equal(response.status, 307);
  assert.match(response.headers.get("location") ?? "", /\/login\?from=/);
  assert.equal(response.headers.get("set-cookie"), null);
});
