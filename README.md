# @biolabrun/sdk

The TypeScript SDK for the [BioLab.run public API](https://docs.biolab.run/development/api/):
workspaces, projects, samples, runs, project files, uploads, events and webhooks.

ESM, typed records for every schema, no runtime dependencies. It uses the global
`fetch` and Web Crypto, so it runs on Node 18 or later, Deno, Bun and in browsers
(keep API keys out of browser code that strangers can read).

## Install

From [JSR](https://jsr.io/@biolabrun/sdk):

```sh
npx jsr add @biolabrun/sdk      # Node, Bun
deno add jsr:@biolabrun/sdk     # Deno
```

npm follows.

## Example

```ts
import { BioLabClient, verifyWebhook } from "@biolabrun/sdk";

const biolab = new BioLabClient(); // reads BIOLAB_API_KEY; or new BioLabClient({ apiKey: "blr_…" })
const { data: workspaces } = await biolab.listWorkspaces();
for await (const run of biolab.listRunsAll("ws_1", "prj_1")) console.log(run.ref, run.state);
const event = await verifyWebhook(process.env.BIOLAB_WEBHOOK_SECRET!, req.headers, rawBody);
```

`verifyWebhook` needs the raw request body exactly as it arrived (a string or
bytes), not JSON that was parsed and written out again. It answers the event or
throws `BioLabWebhookError`. It is async because it uses Web Crypto.

## The client

```ts
new BioLabClient({
  apiKey: "blr_…",        // default: BIOLAB_API_KEY, or BIOLAB_TEST_API_KEY for test
  environment: "test",    // or test: true; talks to https://test.biolab.run/api/public/v1
  baseUrl: "http://…/v1", // overrides both
  timeout: 60_000,        // milliseconds per request
  maxRetries: 3,          // 0 turns retrying off
});
```

No key at all throws `BioLabConfigError` straight away. The key is kept in a
private field, so it does not show up in logs, `JSON.stringify` or error messages.

There is one method per API operation, named after its operationId
(`listWorkspaces`, `getRun`, `registerSample`, …). Path parameters come first,
then query parameters or the body as one object, then `RequestOptions`
(`signal`, `timeout`, `maxRetries`, `idempotencyKey`). Each list method answers
one page `{ data, next }`; the matching `…All` method (`listWorkspacesAll`,
`listRunsAll`, `listEventsAll`, …) is an async iterator over every item.

Files: `downloadFile(ws, prj, { area, path, generation, start, end })` answers
one inclusive byte range as a `Uint8Array`. `downloadFileTo(ws, prj, { area, path },
destination)` downloads a whole file to a path, a `WritableStream` or a Node
stream in ranges of at most 16 MiB pinned to the generation from `statFile`, and
checks the CRC32C at the end (`BioLabChecksumError` on a mismatch).

## Errors and retries

| Error | When |
| --- | --- |
| `BioLabApiError` | A non-2xx answer: `status`, `code`, `message`, `field`, `requestId` |
| `BioLabNetworkError` | No answer: connection, DNS or TLS failure, or an aborted request |
| `BioLabTimeoutError` | No answer within the timeout (a kind of `BioLabNetworkError`) |
| `BioLabChecksumError` | A downloaded file did not match its CRC32C |
| `BioLabWebhookError` | A webhook request failed verification |
| `BioLabConfigError` | The client could not be made (no key) |

All of them extend `BioLabError`. 429, 500, 502, 503 and 504 are retried up to 3
times for GET, PUT and DELETE, and for POST or PATCH only with an
`idempotencyKey` or on the operations the API documents as safe to repeat
(`registerSample`, `startUpload`, `resumeUpload`, `confirmUpload`). The client
waits `Retry-After` when the API sends it, otherwise 0.5 s doubling each time
with jitter, at most 8 s.

## Tests

The tests run the compiled package against the shared stand-in API in
`testserver/server.py` (Python 3, standard library) and check every case in
`testdata/webhooks.json`.

```sh
npm install
npm test   # tsc, then node --test test/*.test.mjs
```

## Dependencies

None at run time. `typescript` is the only development dependency, to compile
`src/` to `dist/` (ESM and `.d.ts`).

## Licence

Apache-2.0. See `LICENSE`.
