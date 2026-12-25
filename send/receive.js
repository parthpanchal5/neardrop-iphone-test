// Taking files from the PC: the NearDrop transfer protocol's receiving side.
import { Sha256 } from "./protocol.js";

/** A browser holds what it receives in memory until it is saved. The PC applies the same limit. */
export const LIMIT = 500_000_000;
const ACK_EVERY = 4 * 1024 * 1024;
const FOLD_EVERY = 8 * 1024 * 1024;

const TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  pdf: "application/pdf",
};

export const mediaType = (name) =>
  TYPES[name.split(".").pop().toLowerCase()] ?? "application/octet-stream";

const problem = (message) => new Error(message);

/**
 * Receives an accepted offer and resolves with the files once every one of them matches the PC's
 * checksum. `next` yields frames, `reply` sends a control message, `progress` gets the bytes
 * received per file.
 */
export async function receive({ files, next, reply, progress }) {
  const got = new Array(files.length).fill(0);
  const done = [];
  let current = null;
  let acked = 0;
  for (;;) {
    const { data, message } = await next();
    if (data) {
      if (!current) throw problem("The PC sent something unexpected.");
      const { entry, index } = current;
      if (got[index] + data.length > entry.size) throw problem("The PC sent more than it offered.");
      current.hash.update(data);
      // A copy, so that the larger buffer behind it can be freed.
      current.pending.push(data.slice());
      current.held += data.length;
      got[index] += data.length;
      if (current.held >= FOLD_EVERY) {
        current.parts.push(new Blob(current.pending));
        current.pending = [];
        current.held = 0;
      }
      if (got[index] - acked >= ACK_EVERY) {
        acked = got[index];
        await reply({ DurableAck: { file: index, offset: acked } });
      }
      progress(got);
    } else if (message.FileStart) {
      const { file, offset } = message.FileStart;
      if (current || file !== done.length || !files[file] || offset !== 0) {
        throw problem("The PC sent something unexpected.");
      }
      current = { entry: files[file], index: file, hash: new Sha256(), parts: [], pending: [], held: 0 };
      acked = 0;
    } else if (message.FileEnd) {
      const { file, sha256 } = message.FileEnd;
      const digest = current?.hash.digest();
      if (
        !current ||
        file !== current.index ||
        got[file] !== current.entry.size ||
        digest.some((byte, i) => byte !== sha256[i])
      ) {
        await reply({ Error: { code: "Integrity" } });
        throw problem("A file did not arrive intact. Nothing was kept.");
      }
      // Folders are not recreated on a phone; only the file's own name is used.
      const name = current.entry.path.split("/").pop();
      done.push(new File([...current.parts, ...current.pending], name, { type: mediaType(name) }));
      current = null;
      await reply({ DurableAck: { file, offset: got[file] } });
      progress(got);
    } else if (message === "Done") {
      if (done.length !== files.length) throw problem("Some files did not arrive.");
      await reply("Complete");
      return done;
    } else if (message === "Cancel" || message === "Pause") {
      throw problem("Stopped on your PC.");
    } else {
      throw problem("The PC could not send the files.");
    }
  }
}
