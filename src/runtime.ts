// Small bridges to whatever runtime the SDK finds itself in (Node, Deno, Bun or
// a browser), so the package needs no dependency and no Node type definitions.

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as any;

/** Reads an environment variable where the runtime has them; undefined elsewhere. */
export function readEnv(name: string): string | undefined {
  try {
    const v = g.process?.env?.[name];
    if (typeof v === "string" && v !== "") return v;
  } catch {
    // Some sandboxes throw on access to process.env.
  }
  try {
    const v = g.Deno?.env?.get?.(name);
    if (typeof v === "string" && v !== "") return v;
  } catch {
    // Deno without --allow-env throws; treat as unset.
  }
  return undefined;
}

// A module name held in a variable keeps bundlers from trying to pull Node
// built-ins into a browser build; only the code paths that need them load them.
async function nodeModule(name: string): Promise<any> {
  return import(/* @vite-ignore */ /* webpackIgnore: true */ name);
}

let subtlePromise: Promise<SubtleCrypto> | undefined;

/** Web Crypto's SubtleCrypto: global in browsers, Deno, Bun and Node 19+, imported on Node 18. */
export function subtleCrypto(): Promise<SubtleCrypto> {
  if (!subtlePromise) {
    subtlePromise = (async () => {
      if (g.crypto?.subtle) return g.crypto.subtle as SubtleCrypto;
      const mod = await nodeModule("node:crypto");
      if (mod?.webcrypto?.subtle) return mod.webcrypto.subtle as SubtleCrypto;
      throw new Error("Web Crypto (crypto.subtle) is not available in this runtime");
    })();
  }
  return subtlePromise;
}

/** Opens a file for writing through node:fs/promises (Node, Bun, Deno's Node layer). */
export async function openFileForWrite(path: string): Promise<{ write(chunk: Uint8Array): Promise<void>; close(): Promise<void> }> {
  const fs = await nodeModule("node:fs/promises");
  const handle = await fs.open(path, "w");
  return {
    async write(chunk) {
      let off = 0;
      while (off < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, off, chunk.length - off);
        off += bytesWritten;
      }
    },
    close: () => handle.close(),
  };
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
