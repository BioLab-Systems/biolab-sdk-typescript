import { crc32cHex, crc32cUpdate } from "./crc32c.js";
import {
  BioLabApiError,
  BioLabChecksumError,
  BioLabConfigError,
  BioLabError,
  BioLabNetworkError,
  BioLabTimeoutError,
} from "./errors.js";
import { openFileForWrite, readEnv, sleep } from "./runtime.js";
import type {
  DeleteWebhookResult,
  Delivery,
  Event,
  EventPage,
  EventType,
  FileArea,
  Me,
  Page,
  Project,
  ProjectFile,
  ProjectFileLink,
  Run,
  Sample,
  SampleRegistration,
  SampleRegistrationInput,
  UploadComplete,
  UploadConfirmInput,
  UploadResumeInput,
  UploadStartInput,
  UploadState,
  Webhook,
  WebhookChange,
  WebhookInput,
  WebhookWithSecret,
  Workspace,
} from "./types.js";
import { VERSION } from "./version.js";

/** Address of the live API, biolab.run. The default. */
export const LIVE_BASE_URL = "https://api.biolab.run/v1";
/** Address of the test API, test.biolab.run. Used with `environment: "test"`. */
export const TEST_BASE_URL = "https://test.biolab.run/api/public/v1";

/** Largest range the API serves in one download request. */
export const MAX_DOWNLOAD_CHUNK = 16 * 1024 * 1024;

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 3;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
// The API documents these as safe to repeat ("repeat the same request"), so a
// lost answer or a 5xx can be retried even without an idempotency key.
const SAFE_TO_REPEAT = new Set(["startUpload", "resumeUpload", "confirmUpload", "registerSample"]);

/** Settings for a new {@link BioLabClient}. Every field is optional. */
export interface ClientOptions {
  /** An API key, `blr_…`. Read from BIOLAB_API_KEY (or BIOLAB_TEST_API_KEY for test) when left out. */
  apiKey?: string;
  /** `"test"` talks to test.biolab.run. Default `"live"`. */
  environment?: "live" | "test";
  /** Shorthand for `environment: "test"`. */
  test?: boolean;
  /** Overrides the address chosen by `environment`. */
  baseUrl?: string;
  /** Milliseconds to wait for each request, answer body included. Default 60 000. */
  timeout?: number;
  /** Retries after 429, 500, 502, 503 and 504. Default 3; 0 turns retrying off. */
  maxRetries?: number;
  /** A fetch to use instead of the global one, for example to add a proxy. */
  fetch?: typeof fetch;
}

/** Options every method accepts as its last argument. */
export interface RequestOptions {
  /** Cancels the request. */
  signal?: AbortSignal;
  /** Overrides the client's timeout for this call, in milliseconds. */
  timeout?: number;
  /** Overrides the client's maxRetries for this call. */
  maxRetries?: number;
  /** Sent as `Idempotency-Key`; also makes a POST or PATCH safe to retry. */
  idempotencyKey?: string;
}

/** Paging for the list methods. Leave both out for the first page. */
export interface PageParams {
  /** 1 to 100, default 50. */
  limit?: number;
  /** The `next` of the previous page. */
  after?: string;
}

/** Paging and a filter for {@link BioLabClient.listEvents}. */
export interface ListEventsParams extends PageParams {
  /** Only events of this type. */
  type?: EventType;
}

/** Which files {@link BioLabClient.listFiles} lists, and paging. */
export interface ListFilesParams extends PageParams {
  /** The storage area to list: `"result"` or `"drive"`. */
  area: FileArea;
  /** A flat path prefix. */
  prefix?: string;
}

/** One file in a project: its storage area and path. */
export interface FileRef {
  /** The storage area the file is in: `"result"` or `"drive"`. */
  area: FileArea;
  /** Object path relative to the project's storage area. */
  path: string;
}

/** The file a signed link is made for, and how long the link lasts. */
export interface LinkFileParams extends FileRef {
  /** 1 to 10 080, default 60. Shortened to what the organisation allows. */
  expiresMinutes?: number;
}

/** One byte range of one generation of a file, for {@link BioLabClient.downloadFile}. */
export interface DownloadFileParams extends FileRef {
  /** The generation `statFile` answered; the download fails with 412 if the object changed. */
  generation: string;
  /** First byte, inclusive. */
  start: number;
  /** Last byte, inclusive. At most 16 MiB after `start`. */
  end: number;
}

/** Anything a downloaded file can be written to. */
export type DownloadDestination =
  | string
  | WritableStream<Uint8Array>
  | { write(chunk: Uint8Array): unknown; once?: (event: "drain", cb: () => void) => unknown };

/** The file to download whole, with {@link BioLabClient.downloadFileTo}. */
export interface DownloadFileToParams extends FileRef {
  /** Bytes per range request, at most 16 MiB (the default). */
  chunkSize?: number;
  /** Called after each range with the bytes written so far and the file's size. */
  onProgress?: (done: number, total: number) => void;
}

type Query = Record<string, string | number | boolean | undefined>;

interface CallSpec {
  operation: string;
  method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
  path: string;
  query?: Query;
  body?: unknown;
  headers?: Record<string, string>;
  binary?: boolean;
}

const enc = encodeURIComponent;

/**
 * A client for the BioLab.run public API.
 *
 * ```ts
 * const biolab = new BioLabClient(); // reads BIOLAB_API_KEY
 * for await (const ws of biolab.listWorkspacesAll()) console.log(ws.name);
 * ```
 */
export class BioLabClient {
  /** The API address this client talks to, without a trailing slash. */
  readonly baseUrl: string;
  /** Milliseconds each request may take before it fails with {@link BioLabTimeoutError}. */
  readonly timeout: number;
  /** How many times a 429 or 5xx answer is tried again. */
  readonly maxRetries: number;
  // A private field keeps the key out of console.log, JSON.stringify and error messages.
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;

  /** Makes a client. Throws {@link BioLabConfigError} when no API key is given or found in the environment. */
  constructor(options: ClientOptions = {}) {
    const test = options.test === true || options.environment === "test";
    const envName = test ? "BIOLAB_TEST_API_KEY" : "BIOLAB_API_KEY";
    const key = options.apiKey ?? readEnv(envName);
    if (!key) throw new BioLabConfigError(`No API key: pass apiKey or set ${envName}`);
    this.#apiKey = key;
    this.baseUrl = (options.baseUrl ?? (test ? TEST_BASE_URL : LIVE_BASE_URL)).replace(/\/+$/, "");
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    const f = options.fetch ?? (globalThis.fetch as typeof fetch | undefined);
    if (!f) throw new BioLabConfigError("No fetch in this runtime: use Node 18 or later, or pass options.fetch");
    this.#fetch = f;
  }

  // ---------------------------------------------------------------- account

  /**
   * Which organisation and key this is.
   *
   * operationId: me
   */
  me(options?: RequestOptions): Promise<Me> {
    return this.#json({ operation: "me", method: "GET", path: "/me" }, options);
  }

  // ------------------------------------------------------------- workspaces

  /**
   * One page of workspaces. Needs the `read` scope.
   *
   * operationId: listWorkspaces
   */
  listWorkspaces(params: PageParams = {}, options?: RequestOptions): Promise<Page<Workspace>> {
    return this.#json({ operation: "listWorkspaces", method: "GET", path: "/workspaces", query: { ...params } }, options);
  }

  /** Every workspace, following `next` across pages of listWorkspaces. */
  listWorkspacesAll(params: Omit<PageParams, "after"> = {}, options?: RequestOptions): AsyncIterableIterator<Workspace> {
    return this.#all((after) => this.listWorkspaces({ ...params, after }, options));
  }

  /**
   * A workspace by id, `ws_…`. Needs the `read` scope.
   *
   * operationId: getWorkspace
   */
  getWorkspace(wsId: string, options?: RequestOptions): Promise<Workspace> {
    return this.#json({ operation: "getWorkspace", method: "GET", path: `/workspaces/${enc(wsId)}` }, options);
  }

  // --------------------------------------------------------------- projects

  /**
   * One page of a workspace's projects. Needs the `read` scope.
   *
   * operationId: listProjects
   */
  listProjects(wsId: string, params: PageParams = {}, options?: RequestOptions): Promise<Page<Project>> {
    return this.#json(
      { operation: "listProjects", method: "GET", path: `/workspaces/${enc(wsId)}/projects`, query: { ...params } },
      options,
    );
  }

  /** Every project in a workspace, following `next` across pages of listProjects. */
  listProjectsAll(wsId: string, params: Omit<PageParams, "after"> = {}, options?: RequestOptions): AsyncIterableIterator<Project> {
    return this.#all((after) => this.listProjects(wsId, { ...params, after }, options));
  }

  /**
   * A project by id, `prj_…`. Needs the `read` scope.
   *
   * operationId: getProject
   */
  getProject(wsId: string, prjId: string, options?: RequestOptions): Promise<Project> {
    return this.#json({ operation: "getProject", method: "GET", path: `/workspaces/${enc(wsId)}/projects/${enc(prjId)}` }, options);
  }

  // ---------------------------------------------------------------- samples

  /**
   * One page of a project's samples. Needs the `read` scope.
   *
   * operationId: listSamples
   */
  listSamples(wsId: string, prjId: string, params: PageParams = {}, options?: RequestOptions): Promise<Page<Sample>> {
    return this.#json(
      { operation: "listSamples", method: "GET", path: `${projectPath(wsId, prjId)}/samples`, query: { ...params } },
      options,
    );
  }

  /** Every sample in a project, following `next` across pages of listSamples. */
  listSamplesAll(
    wsId: string,
    prjId: string,
    params: Omit<PageParams, "after"> = {},
    options?: RequestOptions,
  ): AsyncIterableIterator<Sample> {
    return this.#all((after) => this.listSamples(wsId, prjId, { ...params, after }, options));
  }

  /**
   * Registers an opaque sample accession. Needs the `samples` scope. Repeating
   * the same code answers the existing sample with `created: false`, so it is
   * retried like a GET. Never send patient information.
   *
   * operationId: registerSample
   */
  registerSample(wsId: string, prjId: string, input: SampleRegistrationInput, options?: RequestOptions): Promise<SampleRegistration> {
    return this.#json(
      { operation: "registerSample", method: "POST", path: `${projectPath(wsId, prjId)}/samples`, body: input },
      options,
    );
  }

  /**
   * A sample by its exact accession. Needs the `read` scope.
   *
   * operationId: getSampleByCode
   */
  getSampleByCode(wsId: string, prjId: string, params: { code: string }, options?: RequestOptions): Promise<Sample> {
    return this.#json(
      { operation: "getSampleByCode", method: "GET", path: `${projectPath(wsId, prjId)}/samples/by-code`, query: { code: params.code } },
      options,
    );
  }

  // ------------------------------------------------------------------ files

  /**
   * One page of a project's result or drive files. Needs `read` and `files:list`.
   *
   * operationId: listFiles
   */
  listFiles(wsId: string, prjId: string, params: ListFilesParams, options?: RequestOptions): Promise<Page<ProjectFile>> {
    return this.#json(
      { operation: "listFiles", method: "GET", path: `${projectPath(wsId, prjId)}/files`, query: { ...params } },
      options,
    );
  }

  /** Every file in an area (and prefix), following `next` across pages of listFiles. */
  listFilesAll(
    wsId: string,
    prjId: string,
    params: Omit<ListFilesParams, "after">,
    options?: RequestOptions,
  ): AsyncIterableIterator<ProjectFile> {
    return this.#all((after) => this.listFiles(wsId, prjId, { ...params, after }, options));
  }

  /**
   * A file's size, generation and CRC32C. Needs `read` and `files:list`.
   *
   * operationId: statFile
   */
  statFile(wsId: string, prjId: string, params: FileRef, options?: RequestOptions): Promise<ProjectFile> {
    return this.#json(
      { operation: "statFile", method: "GET", path: `${projectPath(wsId, prjId)}/files/stat`, query: { area: params.area, path: params.path } },
      options,
    );
  }

  /**
   * A signed download address for one file. Anyone holding it can download the
   * file until it expires and it cannot be withdrawn, so treat it as a secret.
   * Needs `read`, `files:list` and `files:download`.
   *
   * operationId: linkFile
   */
  linkFile(wsId: string, prjId: string, params: LinkFileParams, options?: RequestOptions): Promise<ProjectFileLink> {
    return this.#json(
      {
        operation: "linkFile",
        method: "GET",
        path: `${projectPath(wsId, prjId)}/files/link`,
        query: { area: params.area, path: params.path, expiresMinutes: params.expiresMinutes },
      },
      options,
    );
  }

  /**
   * One inclusive byte range of a file, pinned to a generation. Needs `read`,
   * `files:list` and `files:download`. For a whole file use `downloadFileTo`.
   *
   * operationId: downloadFile
   */
  async downloadFile(wsId: string, prjId: string, params: DownloadFileParams, options?: RequestOptions): Promise<Uint8Array> {
    const { start, end } = params;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      throw new RangeError("downloadFile needs whole numbers with 0 <= start <= end");
    }
    if (end - start + 1 > MAX_DOWNLOAD_CHUNK) throw new RangeError("downloadFile serves at most 16 MiB per range");
    const res = await this.#call(
      {
        operation: "downloadFile",
        method: "GET",
        path: `${projectPath(wsId, prjId)}/files/download`,
        query: { area: params.area, path: params.path, generation: params.generation },
        headers: { Range: `bytes=${start}-${end}`, Accept: "application/octet-stream" },
        binary: true,
      },
      options,
    );
    return res as Uint8Array;
  }

  /**
   * Downloads a whole file to a path (Node, Bun, Deno) or a stream, in ranges of
   * at most 16 MiB pinned to the generation from statFile, then checks the
   * CRC32C. Throws `BioLabChecksumError` on a mismatch and answers the stat.
   */
  async downloadFileTo(
    wsId: string,
    prjId: string,
    params: DownloadFileToParams,
    destination: DownloadDestination,
    options?: RequestOptions,
  ): Promise<ProjectFile> {
    const chunk = Math.min(MAX_DOWNLOAD_CHUNK, Math.max(1, Math.floor(params.chunkSize ?? MAX_DOWNLOAD_CHUNK)));
    const stat = await this.statFile(wsId, prjId, { area: params.area, path: params.path }, options);
    const sink = await openSink(destination);
    let crc = 0;
    let done = 0;
    try {
      while (done < stat.size) {
        const end = Math.min(stat.size, done + chunk) - 1;
        const bytes = await this.downloadFile(
          wsId,
          prjId,
          { area: params.area, path: params.path, generation: stat.generation, start: done, end },
          options,
        );
        // An empty range would loop forever; a short one is fine, the next request continues from it.
        if (bytes.length === 0) throw new BioLabError(`Empty range at byte ${done} of ${stat.size}`);
        crc = crc32cUpdate(crc, bytes);
        await sink.write(bytes);
        done += bytes.length;
        params.onProgress?.(done, stat.size);
      }
    } finally {
      await sink.close();
    }
    const actual = crc32cHex(crc);
    if (actual !== stat.crc32c.toLowerCase()) throw new BioLabChecksumError(stat.crc32c, actual);
    return stat;
  }

  // ---------------------------------------------------------------- uploads

  /**
   * Starts an upload, or recovers the identical one when repeated. Answers the
   * storage session to send bytes to; keep `sessionUrl` secret and never send
   * the API key to it. Needs `read` and `files:upload` (Drive) or
   * `samples:upload` (sample FASTQs).
   *
   * operationId: startUpload
   */
  startUpload(wsId: string, prjId: string, input: UploadStartInput, options?: RequestOptions): Promise<UploadState> {
    return this.#json({ operation: "startUpload", method: "POST", path: `${projectPath(wsId, prjId)}/uploads/start`, body: input }, options);
  }

  /**
   * Re-authorises a transfer and answers how many bytes storage has accepted.
   *
   * operationId: resumeUpload
   */
  resumeUpload(wsId: string, prjId: string, input: UploadResumeInput, options?: RequestOptions): Promise<UploadState> {
    return this.#json({ operation: "resumeUpload", method: "POST", path: `${projectPath(wsId, prjId)}/uploads/resume`, body: input }, options);
  }

  /**
   * Checks the stored object's size and CRC32C against the original request and
   * records the sample file where there is one. Safe to repeat.
   *
   * operationId: confirmUpload
   */
  confirmUpload(wsId: string, prjId: string, input: UploadConfirmInput, options?: RequestOptions): Promise<UploadComplete> {
    return this.#json(
      { operation: "confirmUpload", method: "POST", path: `${projectPath(wsId, prjId)}/uploads/confirm`, body: input },
      options,
    );
  }

  // ------------------------------------------------------------------- runs

  /**
   * One page of a project's pipeline runs, newest first. Needs the `read` scope.
   *
   * operationId: listRuns
   */
  listRuns(wsId: string, prjId: string, params: PageParams = {}, options?: RequestOptions): Promise<Page<Run>> {
    return this.#json({ operation: "listRuns", method: "GET", path: `${projectPath(wsId, prjId)}/runs`, query: { ...params } }, options);
  }

  /** Every run in a project, newest first, following `next` across pages of listRuns. */
  listRunsAll(wsId: string, prjId: string, params: Omit<PageParams, "after"> = {}, options?: RequestOptions): AsyncIterableIterator<Run> {
    return this.#all((after) => this.listRuns(wsId, prjId, { ...params, after }, options));
  }

  /**
   * A pipeline run by its number, such as `R-0005` or `R-0005-R1`. Needs the `read` scope.
   *
   * operationId: getRun
   */
  getRun(ref: string, options?: RequestOptions): Promise<Run> {
    return this.#json({ operation: "getRun", method: "GET", path: `/runs/${enc(ref)}` }, options);
  }

  // ----------------------------------------------------------------- events

  /**
   * One page of events, oldest first. Keep the `last` id you handled and pass
   * it as `after` to catch up after your webhook receiver was down. Needs the
   * `read` scope.
   *
   * operationId: listEvents
   */
  listEvents(params: ListEventsParams = {}, options?: RequestOptions): Promise<EventPage> {
    return this.#json({ operation: "listEvents", method: "GET", path: "/events", query: { ...params } }, options);
  }

  /** Every event after `after` (or from the start), following `next` across pages of listEvents. */
  listEventsAll(params: ListEventsParams = {}, options?: RequestOptions): AsyncIterableIterator<Event> {
    return this.#all((after) => this.listEvents({ ...params, after }, options), params.after);
  }

  // --------------------------------------------------------------- webhooks

  /**
   * One page of webhook endpoints. Needs the `webhooks` scope.
   *
   * operationId: listWebhooks
   */
  listWebhooks(params: PageParams = {}, options?: RequestOptions): Promise<Page<Webhook>> {
    return this.#json({ operation: "listWebhooks", method: "GET", path: "/webhooks", query: { ...params } }, options);
  }

  /** Every webhook endpoint, following `next` across pages of listWebhooks. */
  listWebhooksAll(params: Omit<PageParams, "after"> = {}, options?: RequestOptions): AsyncIterableIterator<Webhook> {
    return this.#all((after) => this.listWebhooks({ ...params, after }, options));
  }

  /**
   * Adds a webhook endpoint. The answer carries the signing `secret` this once.
   * Needs the `webhooks` scope.
   *
   * operationId: createWebhook
   */
  createWebhook(input: WebhookInput, options?: RequestOptions): Promise<WebhookWithSecret> {
    return this.#json({ operation: "createWebhook", method: "POST", path: "/webhooks", body: input }, options);
  }

  /**
   * A webhook endpoint by id, `whk_…`. Needs the `webhooks` scope.
   *
   * operationId: getWebhook
   */
  getWebhook(whkId: string, options?: RequestOptions): Promise<Webhook> {
    return this.#json({ operation: "getWebhook", method: "GET", path: `/webhooks/${enc(whkId)}` }, options);
  }

  /**
   * Changes a webhook endpoint; fields left out stay as they are. Needs the `webhooks` scope.
   *
   * operationId: updateWebhook
   */
  updateWebhook(whkId: string, change: WebhookChange, options?: RequestOptions): Promise<Webhook> {
    return this.#json({ operation: "updateWebhook", method: "PATCH", path: `/webhooks/${enc(whkId)}`, body: change }, options);
  }

  /**
   * Deletes a webhook endpoint. Needs the `webhooks` scope.
   *
   * operationId: deleteWebhook
   */
  async deleteWebhook(whkId: string, options?: RequestOptions): Promise<DeleteWebhookResult> {
    const res = await this.#json<DeleteWebhookResult | undefined>(
      { operation: "deleteWebhook", method: "DELETE", path: `/webhooks/${enc(whkId)}` },
      options,
    );
    // Some deployments answer 204 with no body; a 2xx means it is gone either way.
    return res ?? { deleted: true };
  }

  /**
   * Sends a test event to an endpoint now. Needs the `webhooks` scope.
   *
   * operationId: sendTestEvent
   */
  sendTestEvent(whkId: string, options?: RequestOptions): Promise<Delivery> {
    return this.#json({ operation: "sendTestEvent", method: "POST", path: `/webhooks/${enc(whkId)}/test` }, options);
  }

  /**
   * Makes a new signing secret, answered this once. For a while the portal signs
   * with both secrets, so receivers can switch without dropping events. Needs
   * the `webhooks` scope.
   *
   * operationId: rotateWebhookSecret
   */
  rotateWebhookSecret(whkId: string, options?: RequestOptions): Promise<WebhookWithSecret> {
    return this.#json({ operation: "rotateWebhookSecret", method: "POST", path: `/webhooks/${enc(whkId)}/rotate-secret` }, options);
  }

  /**
   * One page of an endpoint's deliveries, newest first. Needs the `webhooks` scope.
   *
   * operationId: listDeliveries
   */
  listDeliveries(whkId: string, params: PageParams = {}, options?: RequestOptions): Promise<Page<Delivery>> {
    return this.#json(
      { operation: "listDeliveries", method: "GET", path: `/webhooks/${enc(whkId)}/deliveries`, query: { ...params } },
      options,
    );
  }

  /** Every delivery of an endpoint, following `next` across pages of listDeliveries. */
  listDeliveriesAll(whkId: string, params: Omit<PageParams, "after"> = {}, options?: RequestOptions): AsyncIterableIterator<Delivery> {
    return this.#all((after) => this.listDeliveries(whkId, { ...params, after }, options));
  }

  /**
   * Delivers an event to an endpoint again. Needs the `webhooks` scope.
   *
   * operationId: redeliver
   */
  redeliver(whkId: string, evtId: string, options?: RequestOptions): Promise<Delivery> {
    return this.#json(
      { operation: "redeliver", method: "POST", path: `/webhooks/${enc(whkId)}/deliveries/${enc(evtId)}/redeliver` },
      options,
    );
  }

  // --------------------------------------------------------------- plumbing

  async *#all<T>(page: (after: string | undefined) => Promise<Page<T>>, first?: string): AsyncIterableIterator<T> {
    let after = first;
    for (;;) {
      const p = await page(after);
      for (const item of p.data ?? []) yield item;
      // listWebhooks may answer without `next`; missing means the last page.
      if (p.next === null || p.next === undefined || p.next === "") return;
      after = p.next;
    }
  }

  async #json<T>(spec: CallSpec, options?: RequestOptions): Promise<T> {
    return (await this.#call(spec, options)) as T;
  }

  async #call(spec: CallSpec, options: RequestOptions = {}): Promise<unknown> {
    const url = this.#url(spec.path, spec.query);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: "application/json",
      "User-Agent": `biolab-sdk-typescript/${VERSION}`,
      ...spec.headers,
    };
    let body: string | undefined;
    if (spec.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(spec.body);
    }
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;

    const retryable =
      spec.method === "GET" ||
      spec.method === "PUT" ||
      spec.method === "DELETE" ||
      options.idempotencyKey !== undefined ||
      SAFE_TO_REPEAT.has(spec.operation);
    const maxRetries = retryable ? Math.max(0, options.maxRetries ?? this.maxRetries) : 0;
    const timeout = options.timeout ?? this.timeout;

    for (let attempt = 0; ; attempt++) {
      const { status, resHeaders, bytes } = await this.#send(url, spec.method, headers, body, timeout, options.signal, spec.binary === true);
      if (status >= 200 && status < 300) {
        if (spec.binary) return bytes;
        if (status === 204 || bytes.length === 0) return undefined;
        try {
          return JSON.parse(new TextDecoder().decode(bytes));
        } catch (cause) {
          throw new BioLabError(`The API answered ${status} with a body that is not JSON`, { cause });
        }
      }
      if (attempt < maxRetries && RETRY_STATUSES.has(status)) {
        await sleep(retryDelayMs(resHeaders.get("Retry-After"), attempt), options.signal);
        continue;
      }
      throw apiError(status, resHeaders, bytes);
    }
  }

  async #send(
    url: string,
    method: string,
    headers: Record<string, string>,
    body: string | undefined,
    timeout: number,
    signal: AbortSignal | undefined,
    binary: boolean,
  ): Promise<{ status: number; resHeaders: Headers; bytes: Uint8Array }> {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeout);
    const onAbort = () => ctrl.abort(signal?.reason);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    try {
      // Downloads must not follow a redirect (the API never sends one for them, and
      // a redirect could carry the bearer token elsewhere); JSON calls follow fetch's default.
      const init: RequestInit = { method, headers, body, signal: ctrl.signal };
      if (binary) init.redirect = "error";
      // Called as a plain function: browsers and Cloudflare Workers refuse a global fetch whose
      // `this` is another object ("Illegal invocation").
      const send = this.#fetch;
      const res = await send(url, init);
      // The body is read inside the timeout too, so a stalled stream cannot hang the caller.
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { status: res.status, resHeaders: res.headers, bytes };
    } catch (cause) {
      if (timedOut) throw new BioLabTimeoutError(`${method} ${redactUrl(url)} timed out after ${timeout} ms`, { cause });
      if (signal?.aborted) throw new BioLabNetworkError(`${method} ${redactUrl(url)} was aborted`, { cause });
      const why = cause instanceof Error ? cause.message : String(cause);
      throw new BioLabNetworkError(`${method} ${redactUrl(url)} failed: ${why}`, { cause });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  #url(path: string, query?: Query): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) qs.set(k, String(v));
    const s = qs.toString();
    return `${this.baseUrl}${path}${s ? `?${s}` : ""}`;
  }
}

function projectPath(wsId: string, prjId: string): string {
  return `/workspaces/${enc(wsId)}/projects/${enc(prjId)}`;
}

// Error messages show the address without its query, which can hold file paths.
function redactUrl(url: string): string {
  const i = url.indexOf("?");
  return i < 0 ? url : url.slice(0, i);
}

function retryDelayMs(retryAfter: string | null, attempt: number): number {
  if (retryAfter !== null && retryAfter.trim() !== "") {
    const secs = Number(retryAfter.trim());
    if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) return Math.max(0, at - Date.now());
  }
  const base = Math.min(8000, 500 * 2 ** attempt);
  // Jitter spreads out clients that failed together so they do not retry in step.
  return Math.min(8000, base / 2 + Math.random() * (base / 2));
}

function apiError(status: number, headers: Headers, bytes: Uint8Array): BioLabApiError {
  let err: { code?: unknown; message?: unknown; field?: unknown; requestId?: unknown } | undefined;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (parsed && typeof parsed === "object" && parsed.error && typeof parsed.error === "object") err = parsed.error;
  } catch {
    // Not JSON (a proxy's HTML page, say); fall back to the status alone.
  }
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
  return new BioLabApiError({
    status,
    code: str(err?.code) ?? `http_${status}`,
    message: str(err?.message) ?? `The API answered ${status}`,
    field: str(err?.field),
    requestId: str(err?.requestId) ?? headers.get("X-Request-Id"),
  });
}

interface Sink {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

async function openSink(dest: DownloadDestination): Promise<Sink> {
  if (typeof dest === "string") return openFileForWrite(dest);
  if (typeof (dest as WritableStream<Uint8Array>).getWriter === "function") {
    const w = (dest as WritableStream<Uint8Array>).getWriter();
    return {
      write: (c) => w.write(c),
      close: async () => {
        await w.close();
      },
    };
  }
  const d = dest as { write(chunk: Uint8Array): unknown; once?: (e: "drain", cb: () => void) => unknown };
  return {
    async write(c) {
      const r = d.write(c);
      // A Node Writable answers false when its buffer is full; wait so 16 MiB chunks do not pile up.
      if (r === false && typeof d.once === "function") await new Promise<void>((res) => d.once!("drain", res));
      else if (r && typeof (r as Promise<unknown>).then === "function") await r;
    },
    close: async () => {},
  };
}
