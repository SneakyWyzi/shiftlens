import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Use the exact sources in the benchmark release. Next's server-only marker has no runtime work.
export function registerReleaseSources(release) {
  const sourceRoot = pathToFileURL(resolve(release, "src") + "/");
  registerHooks({ resolve(specifier, context, next) {
    const fromRelease = context.parentURL?.startsWith(sourceRoot.href);
    if (fromRelease && specifier === "server-only") return { url: "data:text/javascript,export%20{}", shortCircuit: true };
    const local = specifier.startsWith("@/") && fromRelease ? new URL(specifier.slice(2), sourceRoot)
      : specifier.startsWith(".") && fromRelease ? new URL(specifier, context.parentURL) : null;
    if (local && !extname(fileURLToPath(local)) && existsSync(fileURLToPath(local) + ".ts")) return next(local.href + ".ts", context);
    return next(local?.href ?? specifier, context);
  } });
  return (path) => import(new URL(path, sourceRoot).href);
}
