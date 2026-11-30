import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { accessScope, requestToken } from "./features/auth/request-policy";

export function proxy(request: NextRequest) {
  const scope = accessScope(request.headers);
  if (!scope) {
    return request.nextUrl.pathname.startsWith("/api/")
      ? NextResponse.json({ ok: false, error: "forbidden" }, { status: 403, headers: { "Cache-Control": "private, no-store" } })
      : new NextResponse("Доступ разрешён через HTTPS или в режиме локальной демонстрации.", {
        status: 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
      });
  }
  const protectedPage = ["/", "/stops", "/monitoring", "/analytics", "/imports"].includes(request.nextUrl.pathname);
  const response = protectedPage && !requestToken(request.headers, scope)
    ? NextResponse.redirect(new URL("/login", scope.origin)) : NextResponse.next();
  response.headers.set("Cache-Control", "private, no-store");
  if (scope.secure) response.headers.set("Strict-Transport-Security", "max-age=31536000");
  return response;
}

export const config = { matcher: ["/", "/stops", "/monitoring", "/analytics", "/imports", "/login", "/api/:path*"] };
