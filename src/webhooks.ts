import { BioLabWebhookError } from "./errors.js";
import { subtleCrypto } from "./runtime.js";
import type { Event } from "./types.js";

/** Headers as a fetch `Headers`, or a plain object such as Node's `req.headers`. */
export type WebhookHeaders = Headers | Record<string, string | string[] | undefined>;

/** Options for {@link verifyWebhook}. */
export interface VerifyWebhookOptions {
  /** How far, in seconds, the timestamp may be from now. Default 300. */
  tolerance?: number;
  /** The current time, as a Date or in seconds since the epoch. For tests. */
  now?: Date | number;
}

const DEFAULT_TOLERANCE = 300;

function header(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) ?? undefined;
  const rec = headers as Record<string, string | string[] | undefined>;
  for (const k of Object.keys(rec)) {
    if (k.toLowerCase() === name) {
      const v = rec[k];
      return Array.isArray(v) ? v.join(" ") : v;
    }
  }
  return undefined;
}

function base64ToBytes(b64: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) return null;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function toBytes(body: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  return new Uint8Array(body);
}

/**
 * Checks a webhook request's Standard Webhooks signature and answers the event
 * it carries. Throws `BioLabWebhookError` when the request must not be trusted.
 *
 * Pass the raw body exactly as received: parsing and re-serialising JSON
 * changes the bytes and breaks the signature.
 *
 * Async because it uses Web Crypto, which runs in every runtime the SDK supports.
 */
export async function verifyWebhook(
  secret: string,
  headers: WebhookHeaders,
  body: string | Uint8Array | ArrayBuffer,
  options: VerifyWebhookOptions = {},
): Promise<Event> {
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const id = header(headers, "webhook-id");
  const timestamp = header(headers, "webhook-timestamp");
  const signatures = header(headers, "webhook-signature");
  if (!id || !timestamp || !signatures) throw new BioLabWebhookError("Missing webhook-id, webhook-timestamp or webhook-signature header");
  if (!/^\d+$/.test(timestamp.trim())) throw new BioLabWebhookError("webhook-timestamp is not a whole number of seconds");

  const nowSeconds =
    options.now === undefined ? Date.now() / 1000 : options.now instanceof Date ? options.now.getTime() / 1000 : options.now;
  const ts = Number(timestamp.trim());
  // Rejecting stale and future timestamps stops a captured request being replayed later.
  if (Math.abs(nowSeconds - ts) > tolerance) throw new BioLabWebhookError("webhook-timestamp is outside the tolerance");

  const keyText = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  const keyBytes = base64ToBytes(keyText);
  if (!keyBytes || keyBytes.length === 0) throw new BioLabWebhookError("The webhook secret is not valid base64 after whsec_");

  const bodyBytes = toBytes(body);
  const prefix = new TextEncoder().encode(`${id}.${timestamp.trim()}.`);
  const signed = new Uint8Array(prefix.length + bodyBytes.length);
  signed.set(prefix, 0);
  signed.set(bodyBytes, prefix.length);

  const subtle = await subtleCrypto();
  const key = await subtle.importKey("raw", keyBytes as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);

  let ok = false;
  // After a secret rotation the portal sends one signature per secret; any match will do.
  for (const part of signatures.split(" ")) {
    const [version, sig] = part.split(",", 2);
    if (version !== "v1" || !sig) continue;
    const sigBytes = base64ToBytes(sig);
    if (!sigBytes) continue;
    // subtle.verify compares in constant time, so the result leaks nothing about the expected MAC.
    if (await subtle.verify("HMAC", key, sigBytes as BufferSource, signed as BufferSource)) {
      ok = true;
      break;
    }
  }
  if (!ok) throw new BioLabWebhookError("No webhook signature matched");

  try {
    return JSON.parse(new TextDecoder().decode(bodyBytes)) as Event;
  } catch {
    throw new BioLabWebhookError("The webhook body is not JSON");
  }
}
