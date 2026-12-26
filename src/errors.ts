/** Base class of every error this SDK throws, so one `instanceof` catches them all. */
export class BioLabError extends Error {
  /** Makes the error. `cause` is the underlying error, when there is one. */
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BioLabError";
  }
}

/** The client could not be made, for example because no API key was found. */
export class BioLabConfigError extends BioLabError {
  /** Makes the error with a message saying what is missing. */
  constructor(message: string) {
    super(message);
    this.name = "BioLabConfigError";
  }
}

/** The API answered with a non-2xx status. */
export class BioLabApiError extends BioLabError {
  /** HTTP status. */
  readonly status: number;
  /** Machine-readable code from the body, such as `not_found` or `scope_missing`. */
  readonly code: string;
  /** The field the error is about, when there is one. */
  readonly field: string | null;
  /** Quote this when asking BioLab.run for help. */
  readonly requestId: string | null;

  /** Makes the error from the API's answer. Called by the client, not usually by you. */
  constructor(init: { status: number; code: string; message: string; field?: string | null; requestId?: string | null }) {
    super(init.message);
    this.name = "BioLabApiError";
    this.status = init.status;
    this.code = init.code;
    this.field = init.field ?? null;
    this.requestId = init.requestId ?? null;
  }
}

/** The request never got an answer: DNS, connection, TLS or an aborted request. */
export class BioLabNetworkError extends BioLabError {
  /** Makes the error. `cause` is the error fetch threw. */
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BioLabNetworkError";
  }
}

/** No answer came within the timeout. */
export class BioLabTimeoutError extends BioLabNetworkError {
  /** Makes the error. `cause` is the abort reason, when there is one. */
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BioLabTimeoutError";
  }
}

/** A downloaded file's CRC32C did not match the one `statFile` gave. */
export class BioLabChecksumError extends BioLabError {
  /** The CRC32C the API reported, lowercase hexadecimal. */
  readonly expected: string;
  /** The CRC32C of the bytes received, lowercase hexadecimal. */
  readonly actual: string;
  /** Makes the error from the two checksums. */
  constructor(expected: string, actual: string) {
    super(`CRC32C mismatch: expected ${expected}, got ${actual}`);
    this.name = "BioLabChecksumError";
    this.expected = expected;
    this.actual = actual;
  }
}

/** A webhook request failed verification and must not be trusted. */
export class BioLabWebhookError extends BioLabError {
  /** Makes the error with the reason verification failed. */
  constructor(message: string) {
    super(message);
    this.name = "BioLabWebhookError";
  }
}
