import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
// testserver/ and testdata/ sit at this package's root in the public
// repository and one level up in biolab-sdks.
export const root = [join(here, ".."), join(here, "..", "..")].find((d) => existsSync(join(d, "testserver", "server.py"))) ?? join(here, "..", "..");

/** Starts the shared stand-in API on a free port and answers its base URL and a stop function. */
export async function startServer() {
  const proc = spawn("python3", [join(root, "testserver", "server.py"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise((resolve, reject) => {
    let buf = "";
    proc.stdout.on("data", (d) => {
      buf += d;
      const m = buf.match(/listening on (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    proc.on("exit", (code) => reject(new Error(`test server exited with ${code}`)));
  });
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    baseUrl: `${origin}/v1`,
    async reset() {
      await fetch(`${origin}/__control/reset`, { method: "POST" });
    },
    async fail(status, count) {
      await fetch(`${origin}/__control/fail?status=${status}&count=${count}`, { method: "POST" });
    },
    async log() {
      return (await fetch(`${origin}/__log`)).json();
    },
    stop() {
      proc.kill();
    },
  };
}
