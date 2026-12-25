import { PROTOCOL_VERSION, MAX_DATA, Sha256, control, frame, messages, safeNames } from "./protocol.js";

// The connection details arrive in the URL fragment, which is never sent to the web host.
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, "", location.pathname);
const address = params.get("a") ?? "";
const hash = params.get("h") ?? "";
const token = params.get("t") ?? "";

const $ = (id) => document.getElementById(id);
const [picker, choose, list, send, cancel, bar, status] = [
  "picker", "choose", "list", "send", "cancel", "bar", "status",
].map($);

// Only private IPv4 addresses: a crafted link must not point this page anywhere else.
const privateAddress =
  /^(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01])|127\.\d{1,3})(\.\d{1,3}){2}:\d{1,5}$/;
const linked =
  privateAddress.test(address) && /^[0-9a-f]{64}$/.test(hash) && /^[0-9a-f]{32}$/.test(token);

const ERRORS = {
  Unsupported: "This page and the app on your PC are different versions.",
  Busy: "The PC is busy. Try again in a moment.",
  UnsafeManifest: "The PC refused these file names.",
  NoSpace: "The PC does not have enough free space.",
  Io: "The PC could not save the files.",
  Integrity: "The files did not arrive intact. Nothing was kept.",
};

let files = [];
let abort = null;

const size = (n) => {
  const units = ["B", "KB", "MB", "GB"];
  const u = Math.min(units.length - 1, n ? Math.floor(Math.log10(n) / 3) : 0);
  return `${(n / 1000 ** u).toFixed(u ? 1 : 0)} ${units[u]}`;
};
const say = (message) => (status.textContent = message);

function show() {
  list.replaceChildren(
    ...files.map((file) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      const length = document.createElement("small");
      name.textContent = file.name;
      length.textContent = size(file.size);
      item.append(name, length);
      return item;
    }),
  );
  send.disabled = !linked || !files.length;
}

function busy(on) {
  choose.disabled = on;
  send.hidden = on;
  cancel.hidden = !on;
}

async function transfer(signal) {
  const fromHex = (h) => Uint8Array.from(h.match(/../g), (pair) => parseInt(pair, 16));
  const transport = new WebTransport(`https://${address}/`, {
    serverCertificateHashes: [{ algorithm: "sha-256", value: fromHex(hash) }],
  });
  transport.closed.catch(() => {});
  const stopped = () => transport.close();
  signal.addEventListener("abort", stopped);
  let timer;
  try {
    say("Connecting to your PC…");
    await Promise.race([
      transport.ready,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Could not reach your PC.")), 10000);
      }),
    ]);
    const stream = await transport.createBidirectionalStream();
    const writer = stream.writable.getWriter();
    const next = messages(stream.readable.getReader());

    const names = safeNames(files.map((f) => f.name));
    const total = files.reduce((sum, f) => sum + f.size, 0);
    await writer.write(new TextEncoder().encode(token));
    await writer.write(
      control({
        Hello: {
          version: PROTOCOL_VERSION,
          purpose: "Transfer",
          name: /iPhone/.test(navigator.userAgent)
            ? "iPhone"
            : /iPad/.test(navigator.userAgent)
              ? "iPad"
              : "Phone browser",
          platform: "browser",
          listen_port: 0,
        },
      }),
    );
    await writer.write(
      control({
        Offer: {
          transfer_id: Array.from(crypto.getRandomValues(new Uint8Array(16))),
          manifest: {
            files: files.map((f, i) => ({
              path: names[i],
              size: f.size,
              modified_ms: Math.max(0, f.lastModified),
            })),
            dirs: [],
          },
        },
      }),
    );

    say("Waiting for you to accept on your PC…");
    const answer = await next();
    if (answer === "Decline") throw new Error("Declined on your PC.");
    if (!answer.Accept) throw new Error(ERRORS[answer.Error?.code] ?? "The PC refused.");

    // Replies are read while sending. Progress is only what the PC has saved to disk.
    let failure = null;
    const saved = new Array(files.length).fill(0);
    const finished = (async () => {
      for (;;) {
        const message = await next();
        if (message === "Complete") return;
        if (message.DurableAck) {
          saved[message.DurableAck.file] = message.DurableAck.offset;
          const done = saved.reduce((a, b) => a + b, 0);
          bar.value = total ? done / total : 1;
          say(`Sending… ${size(done)} of ${size(total)}`);
        } else if (message === "Cancel" || message === "Pause") {
          throw new Error("Stopped on your PC.");
        } else {
          throw new Error(ERRORS[message.Error?.code] ?? "The transfer failed.");
        }
      }
    })();
    finished.catch((error) => (failure = error));

    bar.hidden = false;
    bar.value = 0;
    say("Sending…");
    const write = async (bytes) => {
      if (failure) throw failure;
      await writer.write(bytes);
    };
    try {
      for (const [index, file] of files.entries()) {
        await write(control({ FileStart: { file: index, offset: 0 } }));
        const sha = new Sha256();
        for (let at = 0; at < file.size; at += MAX_DATA) {
          const chunk = new Uint8Array(await file.slice(at, at + MAX_DATA).arrayBuffer());
          if (chunk.length !== Math.min(MAX_DATA, file.size - at)) {
            throw new Error(`${file.name} changed while sending.`);
          }
          sha.update(chunk);
          await write(frame(1, chunk));
        }
        await write(control({ FileEnd: { file: index, sha256: sha.digest() } }));
      }
      await write(control("Done"));
      say("Checking on your PC…");
    } catch (error) {
      // The PC's own explanation, if it sent one, is more useful than a failed write.
      await new Promise((resolve) => setTimeout(resolve, 200));
      throw failure ?? error;
    }
    await finished;
    bar.value = 1;
    say(`Sent. ${files.length === 1 ? "The file is" : "The files are"} on your PC.`);
    files = [];
    picker.value = "";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stopped);
    transport.close();
  }
}

choose.addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
  files = Array.from(picker.files);
  bar.hidden = true;
  say("");
  show();
});
cancel.addEventListener("click", () => abort?.abort());
send.addEventListener("click", async () => {
  abort = new AbortController();
  busy(true);
  // Keeps the screen on; the transfer stops if the phone locks.
  const awake = await navigator.wakeLock?.request("screen").catch(() => null);
  try {
    if (!("WebTransport" in window)) {
      throw new Error("This browser is too old. Update iOS to 26.4 or later.");
    }
    await transfer(abort.signal);
  } catch (error) {
    bar.hidden = true;
    say(
      abort.signal.aborted
        ? "Cancelled."
        : error.name === "WebTransportError"
          ? "Lost the connection to your PC. Show a new code there and scan it."
          : error.message,
    );
  } finally {
    awake?.release().catch(() => {});
    busy(false);
    show();
  }
});

if (!linked) {
  choose.disabled = true;
  say("On your PC, open NearDrop, choose “Receive from phone” and scan the code.");
}
show();
