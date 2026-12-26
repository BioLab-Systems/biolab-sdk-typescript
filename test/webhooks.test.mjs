import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyWebhook, BioLabWebhookError } from "../dist/index.js";
import { root } from "./helpers.mjs";

const fixtures = JSON.parse(readFileSync(join(root, "testdata", "webhooks.json"), "utf8"));

for (const c of fixtures.cases) {
  test(`webhook: ${c.name}`, async () => {
    const headers = { "webhook-id": c.id, "webhook-timestamp": String(c.timestamp), "webhook-signature": c.signature };
    const run = () => verifyWebhook(c.secret, headers, c.body, { tolerance: fixtures.toleranceSeconds, now: c.now });
    if (c.valid) {
      const event = await run();
      assert.deepEqual(event, JSON.parse(c.body));
    } else {
      await assert.rejects(run(), BioLabWebhookError);
    }
  });
}

test("webhook: fetch Headers, bytes and mixed-case header names work too", async () => {
  const c = fixtures.cases[0];
  const h = new Headers({ "Webhook-Id": c.id, "Webhook-Timestamp": String(c.timestamp), "Webhook-Signature": c.signature });
  const event = await verifyWebhook(c.secret, h, new TextEncoder().encode(c.body), { now: new Date(c.now * 1000) });
  assert.equal(event.id, "evt_1");
  const plain = { "Webhook-Id": c.id, "WEBHOOK-TIMESTAMP": String(c.timestamp), "webhook-signature": c.signature };
  assert.equal((await verifyWebhook(c.secret, plain, c.body, { now: c.now })).type, "run.finished");
});

test("webhook: missing headers are rejected", async () => {
  const c = fixtures.cases[0];
  await assert.rejects(verifyWebhook(c.secret, { "webhook-id": c.id }, c.body, { now: c.now }), BioLabWebhookError);
});
