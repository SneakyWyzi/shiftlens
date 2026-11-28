import { z } from "zod";
import { readBoundedJson } from "../downtime-ai/bounded-json";
import { normalizeUsername, PASSWORD_MAX, USERNAME_MAX, validUsername } from "./passwords";
import { can } from "./permissions";
import type { Permission, UserIdentity } from "./permissions";
import type { AuthRepository } from "./repository";
import { accessScope, cookieName, requestToken, sameOrigin, validJsonWrite } from "./request-policy";
import type { AccessScope } from "./request-policy";

const loginSchema = z.strictObject({
  username: z.string().min(1).max(USERNAME_MAX).transform(normalizeUsername).refine(validUsername),
  password: z.string().min(1).max(PASSWORD_MAX),
});

const WINDOW_MS = 15 * 60 * 1000;
const privateCache = "private, no-store";

function json(status: number, body: object, headers?: Record<string, string>) {
  return Response.json(body, { status, headers: { "Cache-Control": privateCache, ...headers } });
}

function failure(status: number, error: string, headers?: Record<string, string>) {
  return json(status, { ok: false, error }, headers);
}

export function createLoginLimiter(clock = Date.now) {
  let windowEnd = 0;
  let attempts = 0;
  let active = 0;
  const perAccount = new Map<string, number>();
  return {
    take(username: string) {
      const now = clock();
      if (now >= windowEnd) {
        windowEnd = now + WINDOW_MS;
        attempts = 0;
        perAccount.clear();
      }
      const count = perAccount.get(username) ?? 0;
      if (count >= 5 || attempts >= 40) return Math.max(1, Math.ceil((windowEnd - now) / 1000));
      if (active >= 2) return 2;
      active++;
      attempts++;
      perAccount.set(username, count + 1);
      return 0;
    },
    release() { active--; },
  };
}

function sessionCookie(scope: AccessScope, token: string, expiresAt: number) {
  const secure = scope.secure ? "; Secure" : "";
  return `${cookieName(scope)}=${token}; Path=/; HttpOnly; SameSite=Strict; Expires=${new Date(expiresAt).toUTCString()}${secure}`;
}

type RepositoryLoader = () => AuthRepository;
type ScopeReader = (headers: Headers) => AccessScope | null;

export function createAuthHandlers(getRepository: RepositoryLoader, scopeFor: ScopeReader = accessScope, limiter = createLoginLimiter()) {
  return {
    async login(request: Request) {
      const scope = scopeFor(request.headers);
      if (!scope || !sameOrigin(request.headers, scope)) return failure(403, "forbidden");
      if (!validJsonWrite(request, scope.origin)) return failure(400, "invalid_request");
      const input = loginSchema.safeParse(await readBoundedJson(request, 4096).catch(() => null));
      if (!input.success) return failure(401, "invalid_credentials");
      const retryAfter = limiter.take(input.data.username);
      if (retryAfter) return failure(429, "rate_limited", { "Retry-After": String(retryAfter) });
      try {
        const session = await getRepository().login(input.data.username, input.data.password, requestToken(request.headers, scope));
        if (!session) return failure(401, "invalid_credentials");
        return json(200, { ok: true }, { "Set-Cookie": sessionCookie(scope, session.token, session.expiresAt) });
      } catch {
        return failure(500, "internal_error");
      } finally {
        limiter.release();
      }
    },
    logout(request: Request) {
      const scope = scopeFor(request.headers);
      if (!scope || !sameOrigin(request.headers, scope)) return failure(403, "forbidden");
      try {
        getRepository().logout(requestToken(request.headers, scope));
        return json(200, { ok: true }, { "Set-Cookie": sessionCookie(scope, "", 0) });
      } catch {
        return failure(500, "internal_error");
      }
    },
  };
}

export function protect(
  getRepository: RepositoryLoader,
  permission: Permission,
  handler: (request: Request, user: UserIdentity, scope: AccessScope) => Response | Promise<Response>,
  scopeFor: ScopeReader = accessScope,
) {
  return async (request: Request) => {
    const scope = scopeFor(request.headers);
    if (!scope) return failure(403, "forbidden");
    const token = requestToken(request.headers, scope);
    if (!token) return failure(401, "unauthorized");
    try {
      const user = getRepository().getSession(token);
      if (!user) return failure(401, "unauthorized");
      if (!can(user.role, permission) || (request.method !== "GET" && !sameOrigin(request.headers, scope))) {
        return failure(403, "forbidden");
      }
      return await handler(request, user, scope);
    } catch {
      return failure(500, "internal_error");
    }
  };
}
