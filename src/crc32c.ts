// CRC32C (Castagnoli, reflected polynomial 0x82F63B78), the checksum Cloud
// Storage keeps for every object, so a finished download can be checked
// against `statFile` without hashing the whole file again.

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** Feeds `data` into a running CRC32C. Start from 0; the result is the CRC so far. */
export function crc32cUpdate(crc: number, data: Uint8Array): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

/** CRC32C of `data` as 8 lowercase hexadecimal digits, big-endian, as the API writes it. */
export function crc32cHex(data: Uint8Array | number): string {
  const crc = typeof data === "number" ? data : crc32cUpdate(0, data);
  return (crc >>> 0).toString(16).padStart(8, "0");
}
