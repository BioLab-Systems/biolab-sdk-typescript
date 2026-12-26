"""A stand-in BioLab.run API for the SDKs' tests. Standard library only.

    python3 testserver/server.py [port]       # prints "listening on <port>"

It answers every operation in openapi/biolab-v1.json with fixed records in
the shapes that file gives (keep them in step when it changes), so
each SDK's tests check the same things: the key is sent as a bearer token,
paths and query strings are built right, lists page with `after`, errors come
back as the SDK's own error with code and request id, and 429/5xx are retried.

Test controls (no key needed):
    POST /__control/fail?status=429&count=1   the next `count` API calls fail
    GET  /__log                               every API call so far, as JSON
    POST /__control/reset                     forget failures and the log
"""
import json, re, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

KEY = "blr_test_key"
SPEC = json.loads((Path(__file__).resolve().parent.parent / "openapi" / "biolab-v1.json").read_text())
T = "2026-12-26T00:00:00.000Z"
WS = {"id": "ws_1", "slug": "clinical", "name": "Clinical", "description": None, "cloud": "gcp", "location": "us-central1", "state": "ready", "sampleCount": 2, "createdAt": T}
PRJ = {"id": "prj_1", "workspaceId": "ws_1", "slug": "cohort", "name": "Cohort", "description": None, "sampleCount": 2, "createdAt": T}
def sample(i): return {"id": f"smp_{i}", "workspaceId": "ws_1", "projectId": "prj_1", "code": f"S-000{i}", "analysis": None, "entry": None, "batch": None, "createdAt": T}
def run(i): return {"id": f"run_{i}", "ref": f"R-000{i}", "workspaceId": "ws_1", "projectId": "prj_1", "pipelineId": "pl_1", "revision": "1", "state": "succeeded", "provisioning": "ready", "sampleCount": 1, "samples": {}, "stepsDone": 3, "steps": 3, "creditsHeld": 3, "creditsCharged": 3, "startedVia": "api", "startedAt": T, "endedAt": T, "repeatOf": None}
def event(i): return {"id": f"evt_{i}", "type": "run.finished", "createdAt": T, "workspaceId": "ws_1", "projectId": "prj_1", "data": {"runId": "run_1"}}
WHK = {"id": "whk_1", "name": "LIMS", "url": "https://example.com/hook", "events": ["run.finished"], "enabled": True, "links": {"workspaceIds": [], "projects": []}, "createdAt": T, "updatedAt": T, "health": {"state": "healthy"}, "signing": None}
def delivery(i): return {"id": f"dlv_{i}", "eventId": f"evt_{i}", "type": "run.finished", "state": "delivered", "attempts": 1, "lastStatus": 200, "lastError": None, "lastAttemptAt": T, "nextAttemptAt": None, "createdAt": T, "tries": []}
def pfile(i): return {"area": "result", "path": f"out/file{i}.txt", "size": 5, "generation": "1700000000000000", "crc32c": "9a71bb4c", "updated": T}
BODY = b"hello"

def two_pages(make, q):
    """Page 1 holds item 1 and points at page 2; page 2 holds item 2 and ends."""
    return {"data": [make(2)], "next": None} if q.get("after") == "p2" else {"data": [make(1)], "next": "p2"}

def answer(op, params, q, body):
    if op == "me": return 200, {"organisation": {"id": "org_1", "name": "Test lab", "slug": "testlab"}, "key": {"id": "key_1", "name": "SDK tests", "scopes": ["read", "webhooks"], "expiresAt": None}}
    if op == "listWorkspaces": return 200, two_pages(lambda i: {**WS, "id": f"ws_{i}"}, q)
    if op == "getWorkspace": return (200, WS) if params["wsId"] == "ws_1" else (404, None)
    if op == "listProjects": return 200, two_pages(lambda i: {**PRJ, "id": f"prj_{i}"}, q)
    if op == "getProject": return 200, PRJ
    if op == "listSamples": return 200, two_pages(sample, q)
    if op == "registerSample": return 201, {"sample": {**sample(3), "code": body.get("code", "S-0003")}, "created": True}
    if op == "getSampleByCode": return 200, {**sample(1), "code": q.get("code", "S-0001")}
    if op == "listFiles": return 200, two_pages(pfile, q)
    if op == "statFile": return 200, {**pfile(1), "path": q.get("path", "")}
    if op == "linkFile": return 200, {"url": "https://storage.example.com/signed", "expiresAt": T, "size": 5, "generation": q.get("generation", "1")}
    if op == "startUpload": return 200, {"state": "uploading", "transferId": "trf_1", "sessionUrl": "https://storage.example.com/session", "offset": 0}
    if op == "resumeUpload": return 200, {"state": "uploading", "transferId": body.get("transferId", "trf_1"), "sessionUrl": "https://storage.example.com/session", "offset": 2}
    if op == "confirmUpload": return 200, {"state": "complete", "transferId": body.get("transferId", "trf_1"), "size": 5, "crc32c": "9a71bb4c", "generation": "1", "ready": True}
    if op == "listRuns": return 200, two_pages(run, q)
    if op == "getRun": return 200, {**run(1), "ref": params["ref"]}
    if op == "listEvents":
        page = two_pages(event, q); page["last"] = page["data"][-1]["id"]; return 200, page
    if op == "listWebhooks": return 200, {"data": [WHK], "next": None}
    if op == "createWebhook": return 201, {**WHK, "name": body.get("name", "LIMS"), "url": body.get("url", WHK["url"]), "secret": "whsec_" + "A" * 32}
    if op in ("getWebhook",): return 200, WHK
    if op == "updateWebhook": return 200, {**WHK, **{k: v for k, v in body.items() if k in WHK}}
    if op == "deleteWebhook": return 200, {"deleted": True}
    if op == "sendTestEvent": return 200, {**delivery(9), "eventId": "evt_test", "type": "webhook.test"}
    if op == "rotateWebhookSecret": return 200, {**WHK, "secret": "whsec_" + "B" * 32}
    if op == "listDeliveries": return 200, two_pages(delivery, q)
    if op == "redeliver": return 200, {**delivery(1), "eventId": params["evtId"], "state": "pending"}
    return 500, None

ROUTES = []
for path, ops in SPEC["paths"].items():
    names = re.findall(r"{(\w+)}", path)
    rx = re.compile("^" + re.sub(r"{\w+}", r"([^/]+)", path) + "$")
    for method, o in ops.items():
        if method in ("get", "post", "patch", "delete", "put"):
            ROUTES.append((method.upper(), rx, names, o["operationId"]))

STATE = {"fail": [], "log": []}

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, status, obj=None, headers=None, raw=None):
        data = raw if raw is not None else (b"" if obj is None else json.dumps(obj).encode())
        self.send_response(status)
        for k, v in (headers or {}).items(): self.send_header(k, v)
        if raw is None and obj is not None: self.send_header("Content-Type", "application/json")
        self.send_header("X-Request-Id", "req_test")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def error(self, status, code, message, headers=None):
        self.send(status, {"error": {"code": code, "message": message, "field": None, "requestId": "req_test"}}, headers)
    def handle_any(self):
        url = urlsplit(self.path)
        q = {k: v[-1] for k, v in parse_qs(url.query).items()}
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        if url.path == "/__control/reset": STATE["fail"].clear(); STATE["log"].clear(); return self.send(204)
        if url.path == "/__control/fail":
            STATE["fail"] += [int(q.get("status", "429"))] * int(q.get("count", "1")); return self.send(204)
        if url.path == "/__log": return self.send(200, STATE["log"])
        path = url.path[3:] if url.path.startswith("/v1") else url.path
        try: body = json.loads(raw) if raw else {}
        except ValueError: return self.error(400, "invalid_json", "Body is not JSON.")
        STATE["log"].append({"method": self.command, "path": url.path, "query": q, "body": body,
                             "authorization": self.headers.get("Authorization"), "userAgent": self.headers.get("User-Agent"),
                             "range": self.headers.get("Range"), "idempotencyKey": self.headers.get("Idempotency-Key")})
        if STATE["fail"]:
            status = STATE["fail"].pop(0)
            return self.error(status, "rate_limited" if status == 429 else "unavailable", "Try again.", {"Retry-After": "0"})
        if self.headers.get("Authorization") != f"Bearer {KEY}": return self.error(401, "unauthorized", "Send a valid API key.")
        for method, rx, names, op in ROUTES:
            m = rx.match(path)
            if m and method == self.command:
                params = dict(zip(names, m.groups()))
                if op == "downloadFile":
                    rng = self.headers.get("Range", "bytes=0-4"); a, b = re.match(r"bytes=(\d+)-(\d+)", rng).groups()
                    part = BODY[int(a):int(b) + 1]
                    return self.send(206, raw=part, headers={"Content-Type": "application/octet-stream", "Content-Range": f"bytes {a}-{int(a)+len(part)-1}/{len(BODY)}"})
                status, obj = answer(op, params, q, body)
                if status == 404: return self.error(404, "not_found", "No such record.")
                return self.send(status, obj)
        return self.error(404, "not_found", "No such route.")
    do_GET = do_POST = do_PATCH = do_DELETE = do_PUT = handle_any

if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 0), Handler)
    print(f"listening on {srv.server_address[1]}", flush=True)
    srv.serve_forever()
