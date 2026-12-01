import { NextResponse, type NextRequest } from "next/server";
import { authEnabled, readBasicAuth, readSession, safeNext, SESSION_COOKIE } from "@/lib/session";

// Login for the whole dashboard. Set BLOOM_USER and BLOOM_PASSWORD to enable.
// Browsers use the /login page; scripts can still send HTTP basic auth.
export async function proxy(request: NextRequest) {
  if (!authEnabled()) return NextResponse.next();

  const { pathname, search } = request.nextUrl;
  const user =
    (await readSession(request.cookies.get(SESSION_COOKIE)?.value)) ??
    (await readBasicAuth(request.headers.get("authorization")));

  if (pathname === "/login") {
    if (user) return NextResponse.redirect(siteUrl(request, safeNext(request.nextUrl.searchParams.get("next"))));
    return NextResponse.next();
  }
  if (user) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }
  const login = siteUrl(request, "/login");
  if (pathname !== "/") login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

// nginx talks plain http to the app, so take the scheme and host the browser used.
function siteUrl(request: NextRequest, path: string) {
  const proto = request.headers.get("x-forwarded-proto");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const scheme = proto === "https" || proto === "http" ? proto : request.nextUrl.protocol.replace(":", "");
  return new URL(path, host ? `${scheme}://${host}` : request.url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
