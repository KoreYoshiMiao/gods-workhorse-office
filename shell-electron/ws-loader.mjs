import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const resolvedUrls = new Map();

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "ws" || specifier.startsWith("ws/")) {
    if (!resolvedUrls.has(specifier)) {
      try {
        const target =
          specifier === "ws"
            ? (() => {
                try {
                  return require.resolve("ws/wrapper.mjs");
                } catch {
                  return require.resolve("ws");
                }
              })()
            : require.resolve(specifier);
        resolvedUrls.set(specifier, pathToFileURL(target).href);
      } catch {
        return nextResolve(specifier, context);
      }
    }
    return { url: resolvedUrls.get(specifier), shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
