// The NearDrop wire format (docs/PROTOCOL.md), as much of it as a browser sender needs.
export const PROTOCOL_VERSION = 1;
export const MAX_DATA = 128 * 1024;
// The PC sends larger chunks than this page does.
const MAX_FRAME_DATA = 256 * 1024;

const text = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true });

function head(out, major, n) {
  if (n < 24) return out.push((major << 5) | n);
  const size = n < 0x100 ? 1 : n < 0x10000 ? 2 : n < 0x100000000 ? 4 : 8;
  out.push((major << 5) | (24 + Math.log2(size)));
  for (let i = size - 1; i >= 0; i--) out.push(Math.floor(n / 256 ** i) % 256);
}

/** CBOR for the value types the protocol uses: integers, booleans, text, arrays, maps. */
function encode(out, value) {
  if (typeof value === "number") head(out, 0, value);
  else if (typeof value === "boolean") out.push(value ? 0xf5 : 0xf4);
  else if (typeof value === "string") {
    const bytes = text.encode(value);
    head(out, 3, bytes.length);
    for (const b of bytes) out.push(b);
  } else if (Array.isArray(value)) {
    head(out, 4, value.length);
    for (const item of value) encode(out, item);
  } else {
    const entries = Object.entries(value);
    head(out, 5, entries.length);
    for (const [key, item] of entries) {
      encode(out, key);
      encode(out, item);
    }
  }
}

function decode(bytes, at) {
  const take = (n) => {
    if (at.i + n > bytes.length) throw new Error("malformed message");
    at.i += n;
    return bytes.subarray(at.i - n, at.i);
  };
  const first = take(1)[0];
  if (first === 0xf4 || first === 0xf5) return first === 0xf5;
  const major = first >> 5;
  let n = first & 31;
  if (n > 27) throw new Error("malformed message");
  if (n >= 24) n = take(2 ** (n - 24)).reduce((total, b) => total * 256 + b, 0);
  if (major === 0) return n;
  if (major === 3) return utf8.decode(take(n));
  if (major === 4) return Array.from({ length: n }, () => decode(bytes, at));
  if (major === 5) {
    const map = {};
    for (let i = 0; i < n; i++) {
      const key = decode(bytes, at);
      map[key] = decode(bytes, at);
    }
    return map;
  }
  throw new Error("malformed message");
}

export function frame(kind, body) {
  const out = new Uint8Array(5 + body.length);
  out[0] = kind;
  new DataView(out.buffer).setUint32(1, body.length);
  out.set(body, 5);
  return out;
}

export function control(message) {
  const out = [];
  encode(out, message);
  return frame(0, Uint8Array.from(out));
}

/** Returns a function that yields the next frame: `{ message }`, or `{ data }` for file bytes. */
export function frames(reader, limit = 64 * 1024) {
  let held = new Uint8Array(0);
  async function need(n) {
    while (held.length < n) {
      const { value, done } = await reader.read();
      if (done) throw new Error("The PC closed the connection.");
      const joined = new Uint8Array(held.length + value.length);
      joined.set(held);
      joined.set(value, held.length);
      held = joined;
    }
    const part = held.subarray(0, n);
    held = held.subarray(n);
    return part;
  }
  return async function next() {
    const header = await need(5);
    const kind = header[0];
    const length = new DataView(header.buffer, header.byteOffset).getUint32(1);
    // The length is checked before anything is collected.
    if (kind > 1 || length > (kind ? MAX_FRAME_DATA : limit)) throw new Error("malformed message");
    const body = await need(length);
    return kind ? { data: body } : { message: decode(body, { i: 0 }) };
  };
}

/** The next control message, where file bytes are not expected. */
export function messages(reader, limit) {
  const next = frames(reader, limit);
  return async () => {
    const frame = await next();
    if (frame.data) throw new Error("malformed message");
    return frame.message;
  };
}

const K = Uint32Array.from(
  (
    "428a2f98 71374491 b5c0fbcf e9b5dba5 3956c25b 59f111f1 923f82a4 ab1c5ed5 " +
    "d807aa98 12835b01 243185be 550c7dc3 72be5d74 80deb1fe 9bdc06a7 c19bf174 " +
    "e49b69c1 efbe4786 0fc19dc6 240ca1cc 2de92c6f 4a7484aa 5cb0a9dc 76f988da " +
    "983e5152 a831c66d b00327c8 bf597fc7 c6e00bf3 d5a79147 06ca6351 14292967 " +
    "27b70a85 2e1b2138 4d2c6dfc 53380d13 650a7354 766a0abb 81c2c92e 92722c85 " +
    "a2bfe8a1 a81a664b c24b8b70 c76c51a3 d192e819 d6990624 f40e3585 106aa070 " +
    "19a4c116 1e376c08 2748774c 34b0bcb5 391c0cb3 4ed8aa4a 5b9cca4f 682e6ff3 " +
    "748f82ee 78a5636f 84c87814 8cc70208 90befffa a4506ceb bef9a3f7 c67178f2"
  ).split(" "),
  (word) => parseInt(word, 16),
);
const rotate = (x, n) => (x >>> n) | (x << (32 - n));

/** Incremental SHA-256. WebCrypto can only hash a whole file held in memory. */
export class Sha256 {
  #h = Uint32Array.of(
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
    0x5be0cd19,
  );
  #w = new Uint32Array(64);
  #block = new Uint8Array(64);
  #used = 0;
  #length = 0;

  #compress(data, at) {
    const w = this.#w;
    for (let i = 0; i < 16; i++, at += 4) {
      w[i] = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
      const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = this.#h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => (this.#h[i] += v));
  }

  update(data) {
    this.#length += data.length;
    let at = 0;
    if (this.#used) {
      at = Math.min(64 - this.#used, data.length);
      this.#block.set(data.subarray(0, at), this.#used);
      this.#used += at;
      if (this.#used < 64) return;
      this.#compress(this.#block, 0);
      this.#used = 0;
    }
    for (; at + 64 <= data.length; at += 64) this.#compress(data, at);
    this.#block.set(data.subarray(at), 0);
    this.#used = data.length - at;
  }

  /** The 32 digest bytes. The object cannot be used afterwards. */
  digest() {
    const bits = this.#length * 8;
    const pad = new Uint8Array(((this.#used < 56 ? 56 : 120) - this.#used) + 8);
    pad[0] = 0x80;
    for (let i = 0; i < 8; i++) pad[pad.length - 1 - i] = Math.floor(bits / 256 ** i) % 256;
    this.update(pad);
    return Array.from(this.#h).flatMap((v) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
  }
}

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³])$/i;

/** File names the PC will accept, unique regardless of letter case. Photos often repeat names. */
export function safeNames(names) {
  const used = new Set();
  return names.map((original) => {
    let name = original.replace(/[\u0000-\u001f\u007f-\u009f\\/:*?"<>|]/g, "_");
    const dot = name.lastIndexOf(".");
    let stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot, dot + 20) : "";
    stem = [...stem].slice(0, 60).join("");
    if (RESERVED.test(stem.split(".")[0].trim()) || /^\.neardrop-partial/i.test(stem)) {
      stem = `_${stem}`;
    }
    let suffix = extension.replace(/[. ]+$/, "");
    if (!suffix) stem = stem.replace(/[. ]+$/, "") || "file";
    const join = (n) => `${stem}${n > 1 ? ` (${n})` : ""}${suffix}`;
    let n = 1;
    do name = join(n++);
    while (used.has(name.normalize("NFC").toLowerCase()));
    used.add(name.normalize("NFC").toLowerCase());
    return name;
  });
}
