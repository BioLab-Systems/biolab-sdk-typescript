# What every BioLab.run SDK does

One public API, described in `openapi/biolab-v1.json` (copied from the portal's
`/api/public/v1/openapi.json`; refresh it with `scripts/refresh-openapi.sh`).
Every SDK in this repository behaves the same way, so a lab can switch language
without relearning anything. `testserver/server.py` and `testdata/` hold the
shared tests.

## Client

- Made with an API key (`blr_…`), or with none, in which case it reads
  `BIOLAB_API_KEY`. No key at all is an error at construction, not at the first
  call. The key is never logged or included in an error message.
- Base URL `https://api.biolab.run/v1` by default. A `test` option (or
  `environment: "test"`) selects `https://test.biolab.run/api/public/v1` and reads
  `BIOLAB_TEST_API_KEY` instead. A `baseUrl` option overrides both (the tests use
  it).
- Sends `Authorization: Bearer <key>`, `Accept: application/json` and
  `User-Agent: biolab-sdk-<language>/<version>`.
- Timeout 60 s by default, configurable.

## Methods

One method per `operationId` (27), named idiomatically for the language
(`listWorkspaces`, `list_workspaces`, `ListWorkspaces`, `list_workspaces`, …).
Path parameters are positional and URL-encoded; query parameters and bodies are
an options object/struct/named arguments. Records are typed (classes, structs,
dataclasses or TypedDicts as the language prefers) with the API's field names in
the language's case; unknown fields are tolerated, never an error.

Each method's documentation names its operationId exactly once in the form
`operationId: listWorkspaces`, so `scripts/check-coverage.py` can prove every
SDK covers every operation.

## Lists

Lists answer `{data, next}`. Each list method returns one page, and each SDK
also offers an iterator/generator/stream over every item that follows `next` as
`after` until it is null (`listWorkspacesAll`, `iter_workspaces`, …, idiomatic).
`listEvents` also answers `last`.

## Errors

A non-2xx answer becomes the SDK's error type with `status`, `code`,
`message`, `field` and `requestId` from the body `{"error": {...}}` (and
`X-Request-Id` when the body has none). A network failure or timeout is a
different, clearly named error.

## Retries

429, 500, 502, 503 and 504 are retried up to 3 times (4 tries) for GET, PUT,
DELETE and for POST/PATCH only when the caller passed an idempotency key or the
operation is one the API documents as safe to repeat (`startUpload`,
`resumeUpload`, `confirmUpload`, `registerSample`: "repeat the same request").
Wait `Retry-After` seconds when given (the tests send 0), otherwise
0.5 s × 2^attempt with jitter, at most 8 s. Configurable `maxRetries` (0 turns
it off).

## Files

`downloadFile` takes area, path, generation and an inclusive byte range and
returns the bytes (206). Also a helper that downloads a whole file to a path or
stream in ranges of at most 16 MiB, pinned to the generation from `statFile`,
and checks the CRC32C at the end (Castagnoli, big-endian, compared with the
`crc32c` hex from stat). Uploads: the three upload operations only; the
storage-side PUT is not in this version.

## Webhooks

`verifyWebhook(secret, headers, body, tolerance = 300 s)` (idiomatic name)
checks Standard Webhooks signatures as the portal makes them:
`webhook-signature` holds one or more `v1,<base64>` separated by spaces; the
signed content is `<webhook-id>.<webhook-timestamp>.<raw body>`; the key is the
base64 after `whsec_`; HMAC-SHA256; constant-time comparison; reject a timestamp
more than the tolerance away from now. It returns the parsed event or raises
the SDK's webhook error. `testdata/webhooks.json` holds cases every SDK must
pass (each case gives `now` to use as the current time).

## Tests (each SDK)

Start `python3 testserver/server.py 0`, read the port from its first line
(`listening on <port>`), point the client at `http://127.0.0.1:<port>/v1` with
key `blr_test_key`, and check at least: `me`; a list's first page and the
iterator reaching both items across two pages (`after=p2`); a get with a
URL-encoded path parameter; a POST body (`registerSample` code); 404 → error with
code `not_found` and requestId `req_test`; wrong key → 401 `unauthorized`;
`POST /__control/fail?status=429&count=2` then a GET succeeds after retries,
and with `maxRetries: 0` it fails; `downloadFile` with range 1–3 returns `ell`;
every case in `testdata/webhooks.json`. `GET /__log` shows what was sent.

## Packaging and rules

- Few dependencies: the language's standard HTTP client where it has a good
  one. Name any dependency you add in the SDK's README with why.
- Apache-2.0, `LICENSE` at the root. Version 0.1.0.
- Package names: npm `@biolabrun/sdk`, PyPI `biolabrun`, crates.io `biolabrun`,
  Go module `github.com/BioLab-Systems/biolab-sdk-go`, R package `biolabrun`,
  Maven `run.biolab:biolabrun-sdk`, NuGet `BioLabRun.Sdk`.
- Each SDK's README: install, a five-line example (list workspaces, iterate
  runs, verify a webhook), and how to run its tests.
- Comments say why, not what. British spelling. No em dashes in prose.
- Never write that something works unless its tests ran here.
