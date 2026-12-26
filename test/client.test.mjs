import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BioLabClient,
  BioLabApiError,
  BioLabConfigError,
  BioLabNetworkError,
  BioLabTimeoutError,
  BioLabChecksumError,
  crc32cHex,
  VERSION,
} from "../dist/index.js";
import { startServer } from "./helpers.mjs";

const KEY = "blr_test_key";
let srv;
let client;

before(async () => {
  srv = await startServer();
  client = new BioLabClient({ apiKey: KEY, baseUrl: srv.baseUrl });
});
after(() => srv.stop());
beforeEach(() => srv.reset());

test("me sends the key, Accept and User-Agent", async () => {
  const me = await client.me();
  assert.equal(me.organisation.slug, "testlab");
  const [entry] = await srv.log();
  assert.equal(entry.method, "GET");
  assert.equal(entry.path, "/v1/me");
  assert.equal(entry.authorization, `Bearer ${KEY}`);
  assert.equal(entry.userAgent, `biolab-sdk-typescript/${VERSION}`);
});

test("fetch is called without the client as `this`, as browsers and Workers need", async () => {
  let receiver = "not called";
  const c = new BioLabClient({
    apiKey: "blr_test_key",
    fetch: function () { "use strict"; receiver = this; return Promise.resolve(Response.json({})); },
  });
  await c.me();
  assert.equal(receiver, undefined);
});

test("a list answers one page with next", async () => {
  const page = await client.listWorkspaces({ limit: 1 });
  assert.deepEqual(page.data.map((w) => w.id), ["ws_1"]);
  assert.equal(page.next, "p2");
  const [entry] = await srv.log();
  assert.deepEqual(entry.query, { limit: "1" });
});

test("the iterator follows next as after across two pages", async () => {
  const ids = [];
  for await (const run of client.listRunsAll("ws_1", "prj_1")) ids.push(run.id);
  assert.deepEqual(ids, ["run_1", "run_2"]);
  const log = await srv.log();
  assert.equal(log.length, 2);
  assert.deepEqual(log[0].query, {});
  assert.deepEqual(log[1].query, { after: "p2" });
  assert.equal(log[1].path, "/v1/workspaces/ws_1/projects/prj_1/runs");
});

test("every list iterator reaches both items", async () => {
  const collect = async (it) => {
    const out = [];
    for await (const x of it) out.push(x.id ?? x.path);
    return out;
  };
  assert.deepEqual(await collect(client.listWorkspacesAll()), ["ws_1", "ws_2"]);
  assert.deepEqual(await collect(client.listProjectsAll("ws_1")), ["prj_1", "prj_2"]);
  assert.deepEqual(await collect(client.listSamplesAll("ws_1", "prj_1")), ["smp_1", "smp_2"]);
  assert.deepEqual(await collect(client.listFilesAll("ws_1", "prj_1", { area: "result" })), ["out/file1.txt", "out/file2.txt"]);
  assert.deepEqual(await collect(client.listEventsAll()), ["evt_1", "evt_2"]);
  assert.deepEqual(await collect(client.listDeliveriesAll("whk_1")), ["dlv_1", "dlv_2"]);
  // listWebhooks answers without next: one page, then stop.
  assert.deepEqual(await collect(client.listWebhooksAll()), ["whk_1"]);
});

test("listEvents answers last", async () => {
  const page = await client.listEvents({ type: "run.finished" });
  assert.equal(page.last, "evt_1");
  const [entry] = await srv.log();
  assert.deepEqual(entry.query, { type: "run.finished" });
});

test("path parameters are URL-encoded", async () => {
  const run = await client.getRun("R-0005/R1 x");
  // The stand-in server echoes the raw path segment, which proves it arrived encoded.
  assert.equal(run.ref, "R-0005%2FR1%20x");
  const [entry] = await srv.log();
  assert.equal(entry.path, "/v1/runs/R-0005%2FR1%20x");
});

test("query parameters carry file paths", async () => {
  const stat = await client.statFile("ws_1", "prj_1", { area: "result", path: "out/a b&c.txt" });
  assert.equal(stat.path, "out/a b&c.txt");
  const [entry] = await srv.log();
  assert.deepEqual(entry.query, { area: "result", path: "out/a b&c.txt" });
  const link = await client.linkFile("ws_1", "prj_1", { area: "drive", path: "x", expiresMinutes: 5 });
  assert.equal(link.url, "https://storage.example.com/signed");
  const sample = await client.getSampleByCode("ws_1", "prj_1", { code: "S-0042" });
  assert.equal(sample.code, "S-0042");
});

test("a POST body reaches the server (registerSample)", async () => {
  const reg = await client.registerSample("ws_1", "prj_1", { code: "LAB-77", analysis: "Exome" });
  assert.equal(reg.created, true);
  assert.equal(reg.sample.code, "LAB-77");
  const [entry] = await srv.log();
  assert.equal(entry.method, "POST");
  assert.deepEqual(entry.body, { code: "LAB-77", analysis: "Exome" });
});

test("webhook management calls", async () => {
  const created = await client.createWebhook({ name: "LIMS 2", url: "https://example.org/h", events: ["run.finished"] });
  assert.equal(created.name, "LIMS 2");
  assert.match(created.secret, /^whsec_/);
  assert.equal((await client.getWebhook("whk_1")).id, "whk_1");
  const updated = await client.updateWebhook("whk_1", { enabled: false });
  assert.equal(updated.enabled, false);
  assert.deepEqual(await client.deleteWebhook("whk_1"), { deleted: true });
  assert.equal((await client.sendTestEvent("whk_1")).eventId, "evt_test");
  assert.match((await client.rotateWebhookSecret("whk_1")).secret, /^whsec_B/);
  assert.equal((await client.redeliver("whk_1", "evt_9")).eventId, "evt_9");
  const methods = (await srv.log()).map((e) => `${e.method} ${e.path}`);
  assert.deepEqual(methods, [
    "POST /v1/webhooks",
    "GET /v1/webhooks/whk_1",
    "PATCH /v1/webhooks/whk_1",
    "DELETE /v1/webhooks/whk_1",
    "POST /v1/webhooks/whk_1/test",
    "POST /v1/webhooks/whk_1/rotate-secret",
    "POST /v1/webhooks/whk_1/deliveries/evt_9/redeliver",
  ]);
});

test("upload calls", async () => {
  const id = { area: "drive", path: "in/a.txt", size: 5, crc32c: "9a71bb4c", sha256: "0".repeat(64) };
  const started = await client.startUpload("ws_1", "prj_1", id);
  assert.equal(started.transferId, "trf_1");
  const resumed = await client.resumeUpload("ws_1", "prj_1", { ...id, transferId: "trf_9" });
  assert.equal(resumed.offset, 2);
  const done = await client.confirmUpload("ws_1", "prj_1", { ...id, transferId: "trf_9" });
  assert.equal(done.state, "complete");
  assert.equal(done.transferId, "trf_9");
});

test("404 becomes BioLabApiError with code and requestId", async () => {
  await assert.rejects(client.getWorkspace("ws_missing"), (err) => {
    assert.ok(err instanceof BioLabApiError);
    assert.equal(err.status, 404);
    assert.equal(err.code, "not_found");
    assert.equal(err.requestId, "req_test");
    assert.equal(err.message, "No such record.");
    return true;
  });
});

test("a wrong key becomes 401 unauthorized, and the key is never in the error", async () => {
  const bad = new BioLabClient({ apiKey: "blr_wrong_secret", baseUrl: srv.baseUrl });
  await assert.rejects(bad.me(), (err) => {
    assert.ok(err instanceof BioLabApiError);
    assert.equal(err.status, 401);
    assert.equal(err.code, "unauthorized");
    assert.ok(!JSON.stringify({ ...err, message: err.message, stack: err.stack }).includes("blr_wrong_secret"));
    return true;
  });
  assert.ok(!JSON.stringify(bad).includes("blr_wrong_secret"));
});

test("429 twice, then the GET succeeds after retries", async () => {
  await srv.fail(429, 2);
  const me = await client.me();
  assert.equal(me.key.id, "key_1");
  assert.equal((await srv.log()).length, 3);
});

test("with maxRetries 0 the 429 is thrown", async () => {
  await srv.fail(429, 2);
  const noRetry = new BioLabClient({ apiKey: KEY, baseUrl: srv.baseUrl, maxRetries: 0 });
  await assert.rejects(noRetry.me(), (err) => err instanceof BioLabApiError && err.status === 429 && err.code === "rate_limited");
  assert.equal((await srv.log()).length, 1);
});

test("5xx on a plain POST is not retried, but is with an idempotency key or on a safe operation", async () => {
  await srv.fail(503, 1);
  await assert.rejects(client.createWebhook({ name: "x", url: "https://e.org", events: [] }), (e) => e.status === 503);
  await srv.reset();
  await srv.fail(503, 1);
  await client.createWebhook({ name: "x", url: "https://e.org", events: [] }, { idempotencyKey: "idem-1" });
  const log = await srv.log();
  assert.equal(log.length, 2);
  assert.equal(log[1].idempotencyKey, "idem-1");
  await srv.reset();
  await srv.fail(500, 1);
  await client.registerSample("ws_1", "prj_1", { code: "S-1" });
  assert.equal((await srv.log()).length, 2);
});

test("retries stop after 3 (4 tries in all)", async () => {
  await srv.fail(502, 5);
  await assert.rejects(client.me(), (e) => e.status === 502);
  assert.equal((await srv.log()).length, 4);
});

test("downloadFile with range 1-3 answers ell", async () => {
  const bytes = await client.downloadFile("ws_1", "prj_1", { area: "result", path: "out/file1.txt", generation: "1700000000000000", start: 1, end: 3 });
  assert.equal(new TextDecoder().decode(bytes), "ell");
  const [entry] = await srv.log();
  assert.equal(entry.range, "bytes=1-3");
  assert.equal(entry.query.generation, "1700000000000000");
});

test("downloadFileTo writes the whole file in ranges and checks CRC32C", async () => {
  const dir = await mkdtemp(join(tmpdir(), "biolab-sdk-ts-"));
  try {
    const dest = join(dir, "file1.txt");
    const seen = [];
    const stat = await client.downloadFileTo("ws_1", "prj_1", { area: "result", path: "out/file1.txt", chunkSize: 2, onProgress: (d) => seen.push(d) }, dest);
    assert.equal(stat.crc32c, "9a71bb4c");
    assert.equal(await readFile(dest, "utf8"), "hello");
    assert.deepEqual(seen, [2, 4, 5]);
    const ranges = (await srv.log()).filter((e) => e.path.endsWith("/download")).map((e) => e.range);
    assert.deepEqual(ranges, ["bytes=0-1", "bytes=2-3", "bytes=4-4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloadFileTo writes to a WritableStream", async () => {
  const chunks = [];
  const stream = new WritableStream({ write: (c) => void chunks.push(c) });
  await client.downloadFileTo("ws_1", "prj_1", { area: "result", path: "out/file1.txt" }, stream);
  assert.equal(new TextDecoder().decode(Buffer.concat(chunks)), "hello");
});

test("downloadFileTo throws BioLabChecksumError on a CRC32C mismatch", async () => {
  // A fetch that alters the stat's checksum stands in for corrupted bytes.
  const tampering = async (url, init) => {
    const res = await fetch(url, init);
    if (!String(url).includes("/files/stat")) return res;
    const body = await res.json();
    return new Response(JSON.stringify({ ...body, crc32c: "00000000" }), { status: 200, headers: res.headers });
  };
  const c = new BioLabClient({ apiKey: KEY, baseUrl: srv.baseUrl, fetch: tampering });
  await assert.rejects(
    c.downloadFileTo("ws_1", "prj_1", { area: "result", path: "out/file1.txt" }, { write() {} }),
    (e) => e instanceof BioLabChecksumError && e.actual === "9a71bb4c",
  );
});

test("CRC32C is Castagnoli, big-endian hex", () => {
  assert.equal(crc32cHex(new TextEncoder().encode("hello")), "9a71bb4c");
  assert.equal(crc32cHex(new TextEncoder().encode("123456789")), "e3069283");
  assert.equal(crc32cHex(new Uint8Array()), "00000000");
});

test("no key at all fails at construction; environment selects base URL and key", () => {
  const saved = { live: process.env.BIOLAB_API_KEY, test: process.env.BIOLAB_TEST_API_KEY };
  try {
    delete process.env.BIOLAB_API_KEY;
    delete process.env.BIOLAB_TEST_API_KEY;
    assert.throws(() => new BioLabClient(), BioLabConfigError);
    process.env.BIOLAB_API_KEY = "blr_from_env";
    assert.equal(new BioLabClient().baseUrl, "https://api.biolab.run/v1");
    assert.throws(() => new BioLabClient({ environment: "test" }), /BIOLAB_TEST_API_KEY/);
    process.env.BIOLAB_TEST_API_KEY = "blr_test_env";
    assert.equal(new BioLabClient({ test: true }).baseUrl, "https://test.biolab.run/api/public/v1");
    assert.equal(new BioLabClient({ environment: "test", baseUrl: "http://x/v1/" }).baseUrl, "http://x/v1");
  } finally {
    for (const [k, v] of [["BIOLAB_API_KEY", saved.live], ["BIOLAB_TEST_API_KEY", saved.test]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("a timeout is a BioLabTimeoutError; a refused connection a BioLabNetworkError", async () => {
  const hanging = (_url, init) =>
    new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
  const slow = new BioLabClient({ apiKey: KEY, baseUrl: srv.baseUrl, fetch: hanging, timeout: 50 });
  await assert.rejects(slow.me(), (e) => e instanceof BioLabTimeoutError && !e.message.includes(KEY));
  const nowhere = new BioLabClient({ apiKey: KEY, baseUrl: "http://127.0.0.1:1/v1" });
  await assert.rejects(nowhere.me(), (e) => e instanceof BioLabNetworkError && !(e instanceof BioLabTimeoutError));
});
