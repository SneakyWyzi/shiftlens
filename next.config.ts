import type { NextConfig } from "next";
import { IMPORT_LIMITS } from "./src/features/data-ingestion/contracts";

const nextConfig: NextConfig = {
  experimental: { proxyClientMaxBodySize: IMPORT_LIMITS.packageBytes + IMPORT_LIMITS.multipartOverhead },
  agentRules: false,
  cacheComponents: true,
  partialPrefetching: true,
  outputFileTracingRoot: process.cwd(),
  async headers() {
    const development = process.env.NODE_ENV === "development";
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: [
          "default-src 'self'", `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}`,
          "style-src 'self' 'unsafe-inline'", "font-src 'self'", "img-src 'self' data:",
          `connect-src 'self'${development ? " ws: wss:" : ""}`, "object-src 'none'",
          "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
        ].join("; ") },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    }];
  },
  turbopack: {
    root: process.cwd(),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
