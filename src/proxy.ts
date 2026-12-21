import { NextResponse, type NextRequest } from "next/server";

import {
  SESSION_COOKIE,
  renewedSessionToken,
  sessionCookieOptions,
  verifySessionPayload,
} from "@/lib/session";
import { isLandingOnlyHost } from "@/lib/landing-mode";
import { isPublicPath } from "@/lib/public-paths";

// Front door for the whole app (Next 16 "proxy" convention, formerly
// middleware).
//
// 1) Public-launch gate: hosts listed in LANDING_ONLY_HOSTS serve ONLY the
//    landing page — every matched path (incl. /login and /register) 303s
//    to "/". The internal app stays reachable on hosts not listed there.
//    /api/internal is intentionally exempt (own Bearer auth; cron needs it).
//    See src/lib/landing-mode.ts.
// 2) Session gate: everything matched except the public paths (login,
//    register, set-password, portal — src/lib/public-paths.ts) requires a valid
//    session cookie; without one the request is redirected to /login.
//    /join-organization and /admin require a session but NOT an org
//    membership (checked at the page level).
// 3) Stay signed in: a session older than a day is re-issued for another 30
//    days on a page GET (sliding lifetime), and a signed-in visitor of "/" on a
//    normal host goes straight to /dashboard.
//
// The proxy only checks the token's signature and expiry, never the DB. That
// is why it must NEVER redirect /login anywhere: a token revoked in the DB
// (password change, deactivation) is still signature-valid, and getAuthUser
// sends it to /login — a proxy redirect from /login back into the app would
// loop forever. The /login redirect lives in the page, behind a DB check.
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const landingOnly = isLandingOnlyHost(
    request.headers.get("x-forwarded-host") ?? request.headers.get("host"),
  );
  const token = request.cookies.get(SESSION_COOKIE)?.value;

  if (pathname === "/") {
    if (
      !landingOnly &&
      request.method === "GET" &&
      (await verifySessionPayload(token))
    ) {
      // With a revoked token this ends on the login form: / → /dashboard →
      // getAuthUser → /login, which renders the form (no DB user).
      const url = request.nextUrl.clone();
      url.pathname = "/dashboard";
      url.search = "";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (landingOnly) {
    // 303: a stray POST (e.g. a replayed server action) must not re-play
    // its body against the landing page.
    return NextResponse.redirect(new URL("/", request.url), 303);
  }

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const session = await verifySessionPayload(token);

  if (session) {
    const response = NextResponse.next();
    // GET only: server actions are POSTs that may write this cookie themselves
    // (login, password change with a NEW sessionVersion, logout) and a renewal
    // of the old token in the same response must not override them.
    if (request.method === "GET") {
      const renewed = await renewedSessionToken(session);
      if (renewed) {
        response.cookies.set(SESSION_COOKIE, renewed, sessionCookieOptions);
      }
    }
    return response;
  }

  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  url.searchParams.set(
    "from",
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
  );
  return NextResponse.redirect(url);
}

export const config = {
  // Negative matcher: every route is behind the front door BY DEFAULT — a
  // newly added app route is session-gated without touching this file.
  // Excluded: Next internals, /api (each route authenticates itself:
  // /api/internal = Bearer secret, /api/calendar = session cookie),
  // and static files (anything with a file extension).
  matcher: ["/((?!_next/|api/|.*\\..*).*)"],
};
