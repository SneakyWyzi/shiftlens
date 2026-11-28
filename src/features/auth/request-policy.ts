type RequestHeaders = Pick<Headers, "get">;

export interface AccessScope {
  origin: string;
  secure: boolean;
}

export function accessScope(headers: RequestHeaders, env: Readonly<Record<string, string | undefined>> = process.env): AccessScope | null {
  const host = headers.get("host")?.toLowerCase();
  const configured = env.SHIFTLENS_HTTPS_ORIGIN;
  try {
    if (configured) {
      const url = new URL(configured);
      if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash
        || url.host !== host || headers.get("x-forwarded-proto") !== "https") return null;
      return { origin: url.origin, secure: true };
    }
    if (env.SHIFTLENS_HTTP_DEMO !== "1" || !host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/.test(host)) return null;
    return { origin: new URL(`http://${host}`).origin, secure: false };
  } catch {
    return null;
  }
}

export function cookieName({ secure }: AccessScope) {
  return secure ? "__Host-shiftlens_session" : "shiftlens_demo_session";
}

export function requestToken(headers: RequestHeaders, scope: AccessScope) {
  const prefix = `${cookieName(scope)}=`;
  const matches = headers.get("cookie")?.split(";").map((part) => part.trim()).filter((part) => part.startsWith(prefix));
  return matches?.length === 1 ? matches[0].slice(prefix.length) : null;
}

export function sameOrigin(headers: RequestHeaders, scope: AccessScope) {
  const fetchSite = headers.get("sec-fetch-site");
  return headers.get("origin") === scope.origin && (fetchSite === null || fetchSite === "same-origin");
}

export function validJsonWrite(request: Request, expectedOrigin?: string) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  return request.headers.get("sec-fetch-site") !== "cross-site"
    && (expectedOrigin ? origin === expectedOrigin : origin === null || origin === `${url.protocol}//${host}`)
    && request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json";
}
