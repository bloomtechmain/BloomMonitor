import { NextResponse, type NextRequest } from "next/server";

// HTTP basic auth for the whole dashboard. Set BLOOM_USER and BLOOM_PASSWORD to enable.
export function proxy(request: NextRequest) {
  const user = process.env.BLOOM_USER;
  const password = process.env.BLOOM_PASSWORD;
  if (!user || !password) return NextResponse.next();

  const header = request.headers.get("authorization");
  if (header?.startsWith("Basic ")) {
    const [u, ...rest] = atob(header.slice(6)).split(":");
    if (u === user && rest.join(":") === password) return NextResponse.next();
  }
  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="BloomMonitor"' },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
