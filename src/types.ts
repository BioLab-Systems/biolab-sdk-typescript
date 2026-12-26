// Records of the BioLab.run public API, field for field from openapi/biolab-v1.json.
// Fields the API marks as required are required here; the rest are optional,
// because older and newer servers may leave them out. Unknown fields that a
// newer server adds are passed through untouched.

/** An API key scope. */
export type Scope =
  | "read"
  | "files:list"
  | "files:download"
  | "files:upload"
  | "samples:upload"
  | "webhooks"
  | "run"
  | "samples"
  | "search";

/** A storage area that files can be listed and downloaded from. */
export type FileArea = "drive" | "result";

/** An event type that webhooks can subscribe to. */
export type WebhookEventType =
  | "run.started"
  | "run.finished"
  | "run.failed"
  | "sequencing_run.loaded"
  | "sequencing_run.failed"
  | "report.released";

/** Every event type, including the test event an endpoint can be sent. */
export type EventType = WebhookEventType | "webhook.test";

/** Where a pipeline run is in its life. The last four are final. */
export type RunState =
  | "starting"
  | "running"
  | "cancelling"
  | "succeeded"
  | "partially_failed"
  | "failed"
  | "cancelled";

/** Whether a run's machines are Standard (on demand) or Spot. */
export type Provisioning = "standard" | "spot";

/** The kind of analysis a sample is registered for. */
export type SampleAnalysis = "Exome" | "Genome" | "Re-annotation";

/** Where one webhook delivery is: waiting to be tried again, delivered, or given up. */
export type DeliveryState = "pending" | "succeeded" | "failed";

/** The error body of every non-2xx answer. */
export interface ErrorBody {
  /** What went wrong. The SDK turns it into a `BioLabApiError`. */
  error?: {
    /** Machine-readable code, such as `not_found`. */
    code: string;
    /** A sentence for people. */
    message: string;
    /** The request field the error is about, when there is one. */
    field?: string | null;
    /** Quote this when asking BioLab.run for help. */
    requestId: string;
  };
}

/** Workspaces and projects; both empty means every workspace. */
export interface Links {
  /** Whole workspaces, by id. */
  workspaceIds?: string[];
  /** Single projects, each named by its workspace and project ids. */
  projects?: Array<{ workspaceId?: string; projectId?: string }>;
}

/** Which organisation and key this is. */
export interface Me {
  /** The organisation the key belongs to. */
  organisation?: {
    /** Organisation id. */
    id?: string;
    /** Display name. */
    name?: string | null;
    /** The organisation's short name in addresses. */
    slug?: string | null;
  };
  /** The API key making the call. Its secret is never returned. */
  key?: {
    /** Key id. */
    id?: string;
    /** The name the key was given in the portal. */
    name?: string;
    /** What the key may do. */
    scopes?: Scope[];
    /** The workspaces and projects the key reaches. */
    links?: Links;
    /** When the key stops working, or null if it does not expire. */
    expiresAt?: string | null;
    /** When the key was made. */
    createdAt?: string;
  };
}

/** A workspace: a cloud location holding projects. */
export interface Workspace {
  /** Workspace id. */
  id?: string;
  /** Short name used in addresses and cloud names; never changes. */
  slug?: string;
  /** Display name. */
  name?: string;
  /** Free text, or null. */
  description?: string | null;
  /** The workspace's cloud provider. */
  cloud?: string;
  /** Cloud location id, such as `us-central1`. */
  location?: string;
  /** The workspace's provisioning state. */
  state?: string;
  /** Samples across all of the workspace's projects. */
  sampleCount?: number;
  /** ISO 8601 date and time. */
  createdAt?: string;
}

/** A project inside a workspace. It holds samples, files and runs. */
export interface Project {
  /** Project id. */
  id?: string;
  /** The workspace the project is in. */
  workspaceId?: string;
  /** Short name used in addresses; fixed once made. */
  slug?: string;
  /** Display name. */
  name?: string;
  /** Free text, or null. */
  description?: string | null;
  /** Samples in the project. */
  sampleCount?: number;
  /** ISO 8601 date and time. */
  createdAt?: string;
}

/** A sample in a project, known by your lab's own code. */
export interface Sample {
  /** Sample id, such as `S-0004`. */
  id?: string;
  /** The workspace the sample is in. */
  workspaceId?: string;
  /** The project the sample is in. */
  projectId?: string;
  /** Your lab's own code. */
  code?: string;
  /** The analysis it was registered for, or null. */
  analysis?: string | null;
  /** The data it starts from, such as `fastq_pair`, `cram` or `vcf`, or null. */
  entry?: string | null;
  /** The batch it came in, or null. */
  batch?: string | null;
  /** ISO 8601 date and time. */
  createdAt?: string;
}

/** The body of `BioLabClient.registerSample`. */
export interface SampleRegistrationInput {
  /** Opaque project-scoped accession, 1 to 64 of `A-Za-z0-9._-`. Do not send patient identifiers. */
  code: string;
  /** The analysis the sample is for. */
  analysis?: SampleAnalysis;
}

/** The answer of `BioLabClient.registerSample`. */
export interface SampleRegistration {
  /** The new sample, or the one already registered with that code. */
  sample: Sample;
  /** False when the code was already registered and the existing sample is returned. */
  created: boolean;
}

/** One stored file of a project. */
export interface ProjectFile {
  /** The storage area the file is in. */
  area: FileArea;
  /** Path relative to the area. */
  path: string;
  /** Size in bytes. */
  size: number;
  /** Object generation, decimal digits. Pin downloads to it. */
  generation: string;
  /** CRC32C of the stored bytes, lowercase hexadecimal. */
  crc32c: string;
  /** When the file was last written, ISO 8601. */
  updated: string;
}

/** A signed download link for one file. */
export interface ProjectFileLink {
  /** Signed address. A secret until it expires. */
  url: string;
  /** When the link stops working, ISO 8601. */
  expiresAt: string;
  /** Size of the file in bytes. */
  size: number;
  /** The generation the link serves. */
  generation: string;
}

/** Identity of a file being uploaded to a project's Drive. */
export interface DriveUploadInput {
  /** Always `"drive"`. */
  area: "drive";
  /** File path relative to the project's Drive. */
  path: string;
  /** Size in bytes. */
  size: number;
  /** CRC32C of the complete stored bytes, lowercase hexadecimal. */
  crc32c: string;
  /** SHA-256 of the complete local file, lowercase hexadecimal. */
  sha256: string;
}

/** Identity of a FASTQ being uploaded to an existing sample. */
export interface SampleUploadInput {
  /** Always `"sample"`. */
  area: "sample";
  /** The sample's accession. */
  code: string;
  /** FASTQ basename with a matching accession and R1 or R2 read number. */
  name: string;
  /** Size in bytes. */
  size: number;
  /** CRC32C of the complete file, lowercase hexadecimal. */
  crc32c: string;
  /** SHA-256 of the complete file, lowercase hexadecimal. */
  sha256: string;
}

/** The body of `BioLabClient.startUpload`: a Drive file or a sample's FASTQ. */
export type UploadStartInput = DriveUploadInput | SampleUploadInput;

/** The same file identity as at start, with the transfer id start answered. */
export type UploadResumeInput =
  | (DriveUploadInput & { transferId: string })
  | (SampleUploadInput & { transferId: string });

/** The body of `BioLabClient.confirmUpload`: the same as for resuming. */
export type UploadConfirmInput = UploadResumeInput;

/** An upload that still has bytes to send. */
export interface UploadInProgress {
  /** Always `"uploading"`. */
  state: "uploading";
  /** Keep this to resume or confirm the upload. */
  transferId: string;
  /** Secret direct storage session URL. Never log it or send the API key to it. */
  sessionUrl: string;
  /** Accepted byte count. Resume at this offset. */
  offset: number;
}

/** An upload whose bytes have all arrived and been checked. */
export interface UploadComplete {
  /** Always `"complete"`. */
  state: "complete";
  /** The transfer this answers. */
  transferId: string;
  /** Stored size in bytes. */
  size: number;
  /** CRC32C of the stored bytes, lowercase hexadecimal. */
  crc32c: string;
  /** Generation of the stored object. */
  generation: string;
  /** Whether both FASTQ reads of the sample have been recorded. Present for sample uploads. */
  ready?: boolean;
}

/** Either state an upload can be in; check `state`. */
export type UploadState = UploadInProgress | UploadComplete;

/** How many of a run's samples are in each state. */
export interface RunSampleCounts {
  /** Waiting for a machine. */
  queued?: number;
  /** Working now. */
  running?: number;
  /** Finished without error. */
  succeeded?: number;
  /** Finished with an error. */
  failed?: number;
  /** Stopped before finishing. */
  cancelled?: number;
  /** Not run, because nothing had changed since an earlier run. */
  skipped?: number;
}

/** A pipeline run on a project's samples. */
export interface Run {
  /** Run id. */
  id?: string;
  /** The run's number, such as `R-0005` or `R-0005-R1`. */
  ref?: string;
  /** The workspace the run is in. */
  workspaceId?: string;
  /** The project the run is in. */
  projectId?: string;
  /** The pipeline that ran. */
  pipelineId?: string;
  /** The pipeline revision that ran. */
  revision?: string;
  /** Where the run is in its life. */
  state?: RunState;
  /** Standard or Spot machines. */
  provisioning?: Provisioning;
  /** Samples in the run. */
  sampleCount?: number;
  /** Samples in each state. */
  samples?: RunSampleCounts;
  /** Steps finished so far, across samples. */
  stepsDone?: number;
  /** Steps in all, across samples. */
  steps?: number;
  /** Credits held when the run started. */
  creditsHeld?: number;
  /** Credits charged once the run settled, or null while it is going. */
  creditsCharged?: number | null;
  /** What started the run, when it was not a person in the portal, such as `assistant`. */
  startedVia?: string;
  /** ISO 8601 date and time. */
  startedAt?: string;
  /** ISO 8601 date and time, or null while the run is going. */
  endedAt?: string | null;
  /** The run this one repeats, or null. */
  repeatOf?: string | null;
}

/** Something that happened in the organisation, as webhooks deliver it. */
export interface Event {
  /** Event id; also the `webhook-id` header of its deliveries. */
  id: string;
  /** What happened. */
  type: EventType;
  /** ISO 8601 date and time. */
  createdAt: string;
  /** The workspace it happened in, if any. */
  workspaceId?: string | null;
  /** The project it happened in, if any. */
  projectId?: string | null;
  /** Ids, numbers and states only. */
  data?: Record<string, string | number | boolean | null>;
}

/** The body of `BioLabClient.createWebhook`. */
export interface WebhookInput {
  /** A name to know the endpoint by. */
  name: string;
  /** https, a public name, port 443. */
  url: string;
  /** The event types to deliver. */
  events: WebhookEventType[];
  /** Limit deliveries to these workspaces and projects; leave out for all. */
  links?: Links;
}

/** The body of `BioLabClient.updateWebhook`: only the fields to change. */
export interface WebhookChange {
  /** A new name. */
  name?: string;
  /** A new address: https, a public name, port 443. */
  url?: string;
  /** A new list of event types. */
  events?: string[];
  /** False pauses deliveries; true resumes them. */
  enabled?: boolean;
  /** New workspace and project limits. */
  links?: Links;
}

/** How well an endpoint has been receiving deliveries. */
export interface WebhookHealth {
  /** Last delivery attempt, or null. */
  lastDeliveryAt?: string | null;
  /** Last successful delivery, or null. */
  lastSuccessAt?: string | null;
  /** When the current run of failures began, or null if it is healthy. */
  failingSince?: string | null;
  /** Why BioLab.run switched the endpoint off, or null. */
  switchedOffBecause?: string | null;
}

/** A webhook endpoint. Its signing secret is shown only when made or rotated. */
export interface Webhook {
  /** Webhook id. */
  id?: string;
  /** The endpoint's name. */
  name?: string;
  /** Where deliveries are sent. */
  url?: string;
  /** The event types delivered. */
  events?: string[];
  /** Whether deliveries are being sent. */
  enabled?: boolean;
  /** The workspaces and projects deliveries are limited to. */
  links?: Links;
  /** ISO 8601 date and time. */
  createdAt?: string;
  /** ISO 8601 date and time. */
  updatedAt?: string;
  /** Recent delivery health. */
  health?: WebhookHealth;
  /** When the current signing secret was made. */
  signing?: { since?: string } | null;
}

/** A webhook as answered when made or when its secret is rotated. */
export interface WebhookWithSecret extends Webhook {
  /** `whsec_…`, shown this once. */
  secret?: string | null;
}

/** One attempt to deliver an event. */
export interface DeliveryTry {
  /** When the attempt was made. */
  at?: string;
  /** HTTP status the endpoint answered, or null if it did not answer. */
  status?: number | null;
  /** How long the attempt took, in milliseconds. */
  ms?: number;
  /** Why the attempt failed, or null. */
  error?: string | null;
}

/** One event's delivery to one endpoint, with its attempts. */
export interface Delivery {
  /** Delivery id. */
  id?: string;
  /** The event delivered. */
  eventId?: string;
  /** The event's type. */
  type?: string;
  /** Waiting, delivered or given up. */
  state?: DeliveryState;
  /** Attempts so far. */
  attempts?: number;
  /** HTTP status of the last attempt, or null. */
  lastStatus?: number | null;
  /** Error of the last attempt, or null. */
  lastError?: string | null;
  /** When the last attempt was made, or null. */
  lastAttemptAt?: string | null;
  /** When the next attempt is due, or null. */
  nextAttemptAt?: string | null;
  /** ISO 8601 date and time. */
  createdAt?: string;
  /** Every attempt, oldest first. */
  tries?: DeliveryTry[];
}

/** The answer of `BioLabClient.deleteWebhook`. */
export interface DeleteWebhookResult {
  /** Always true. */
  deleted?: true;
}

/** One page of a list. Pass `next` as `after` for the following page. */
export interface Page<T> {
  /** The records on this page. */
  data: T[];
  /** Null on the last page. */
  next: string | null;
}

/** A page of events also answers `last`, the id to pass as `after` next time. */
export interface EventPage extends Page<Event> {
  /** The newest event id seen, to poll from next time; null if there are none. */
  last: string | null;
}
