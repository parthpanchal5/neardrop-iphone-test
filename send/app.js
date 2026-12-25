import { PROTOCOL_VERSION, MAX_DATA, Sha256, control, frame, messages, safeNames } from "./protocol.js";
import { apply, feedback, loadPreferences, savePreferences, unlock } from "./feedback.js";
import { fileType } from "./filetype.js";

// The connection details arrive in the URL fragment, which is never sent to the web host.
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, "", location.pathname);
const address = params.get("a") ?? "";
const hash = params.get("h") ?? "";
const token = params.get("t") ?? "";
// Display only: the PC's name and when its code window closes.
const pcName = (params.get("n") ?? "").slice(0, 40) || "your PC";
const closes = Number(params.get("e")) * 1000 || Infinity;

const $ = (id) => document.getElementById(id);
const [choose, list, send, cancel, bar, status, card, title, help, facts, log] = [
  "choose", "list", "send", "cancel", "bar", "status", "card", "state", "help", "facts", "log",
].map($);
const pickers = ["photos", "camera", "picker"].map($);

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
const TITLES = {
  waiting: "Waiting to connect",
  connecting: "Connecting",
  verifying: "Verifying connection",
  connected: "Connected",
  sent: "Sent",
  stopped: "Not sent",
  failed: "Connection failed",
  expired: "Session expired",
};

function say(message, state = card.dataset.state) {
  card.dataset.state = state;
  if (title.textContent !== TITLES[state]) title.textContent = TITLES[state];
  status.textContent = message;
  help.hidden = state !== "failed" && state !== "expired";
}

/** A line in Technical details. The session code is never written there. */
function note(message) {
  const item = document.createElement("li");
  item.textContent = `${new Date().toLocaleTimeString()} ${message}`;
  log.append(item);
}

function fact(name, value) {
  const term = document.createElement("dt");
  const data = document.createElement("dd");
  term.textContent = name;
  data.textContent = value;
  facts.append(term, data);
}

/** Marks how far the transfer has really got: 0 Connect, 1 Accept, 2 Send, 3 Verify, 4 Done. */
function step(current) {
  const stages = $("stages");
  stages.hidden = false;
  stages.dataset.done = String(current === 4);
  [...stages.children].forEach((item, i) => {
    item.dataset.past = String(i < current);
    if (i === current) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  });
}

let previews = [];

/** A thumbnail for pictures, otherwise an illustration of the kind of file. */
function picture(file) {
  if (file.type.startsWith("image/")) {
    const image = document.createElement("img");
    image.alt = "";
    image.src = URL.createObjectURL(file);
    previews.push(image.src);
    // Some formats cannot be shown by every browser.
    image.addEventListener("error", () => image.replaceWith(art(file.name)));
    return image;
  }
  return art(file.name);
}

function art(name) {
  const { kind, label } = fileType(name);
  const mark = document.createElement("i");
  mark.className = "file-art";
  mark.dataset.kind = kind;
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = label;
  return mark;
}

function show() {
  previews.forEach((url) => URL.revokeObjectURL(url));
  previews = [];
  const total = $("total");
  total.hidden = !files.length;
  const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  total.textContent = `${count} · ${size(files.reduce((sum, f) => sum + f.size, 0))}`;
  if (send.textContent !== "Try again") send.textContent = files.length ? `Send ${count}` : "Send";
  list.replaceChildren(
    ...files.map((file) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      const length = document.createElement("small");
      name.textContent = file.name;
      length.textContent = size(file.size);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "✕";
      remove.setAttribute("aria-label", `Remove ${file.name}`);
      remove.disabled = choose.inert;
      remove.addEventListener("click", () => {
        feedback("removal");
        files = files.filter((other) => other !== file);
        show();
      });
      item.append(picture(file), name, length, remove);
      return item;
    }),
  );
  send.disabled = !linked || !files.length;
}

function busy(on) {
  choose.inert = on;
  choose.hidden = on;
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
    say("Connecting to your PC…", "connecting");
    step(0);
    note("Opening a connection pinned to the PC's certificate");
    await Promise.race([
      transport.ready,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Could not reach your PC.")), 10000);
      }),
    ]);
    // Reaching this line means the certificate matched the fingerprint in the scanned code.
    note("Certificate fingerprint matched");
    step(1);
    feedback("connectionSuccess");
    say(`Secure connection to ${pcName}. Waiting for you to accept there…`, "verifying");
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

    say(`Waiting for you to accept on ${pcName}…`);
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
          say(`Sending to ${pcName}… ${size(done)} of ${size(total)}`);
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
    note("Accepted on the PC");
    step(2);
    feedback("transferStarted");
    say("Sending…", "connected");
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
      note("All data handed to the connection");
      step(3);
    } catch (error) {
      // The PC's own explanation, if it sent one, is more useful than a failed write.
      await new Promise((resolve) => setTimeout(resolve, 200));
      throw failure ?? error;
    }
    await finished;
    bar.value = 1;
    say(`Sent. ${files.length === 1 ? "The file is" : "The files are"} on ${pcName}.`, "sent");
    note("The PC saved and verified everything");
    step(4);
    feedback("transferCompleted");
    files = [];
    send.textContent = "Send";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stopped);
    transport.close();
  }
}

for (const input of pickers) {
  input.addEventListener("change", () => {
    files = files.concat(Array.from(input.files));
    input.value = "";
    bar.hidden = true;
    $("stages").hidden = true;
    send.textContent = "Send";
    feedback("selection");
    if (linked) say(`${files.length} ready to send to ${pcName}.`, "waiting");
    show();
  });
}
choose.addEventListener("click", (event) => {
  const which = event.target.closest("[data-pick]")?.dataset.pick;
  if (which) $(which).click();
});
cancel.addEventListener("click", () => abort?.abort());
send.addEventListener("click", async () => {
  abort = new AbortController();
  say("Connecting to your PC…", "connecting");
  busy(true);
  show();
  // Keeps the screen on; the transfer stops if the phone locks.
  const awake = await navigator.wakeLock?.request("screen").catch(() => null);
  try {
    if (!("WebTransport" in window)) {
      throw new Error("This browser is too old. Update iOS to 26.4 or later.");
    }
    await transfer(abort.signal);
  } catch (error) {
    bar.hidden = true;
    // The raw error is what tells apart a lost network from a refused or broken stream.
    note(
      [error.name, error.message, error.source, error.streamErrorCode]
        .filter((part) => part !== undefined && part !== null && part !== "")
        .join(" · "),
    );
    if (abort.signal.aborted) say("Cancelled.", "stopped");
    else if (/^(Declined|Stopped)/.test(error.message)) say(error.message, "stopped");
    else if (Date.now() > closes) say("Show a new code on your PC and scan it.", "expired");
    else {
      say(
        error.name === "WebTransportError"
          ? "Lost the connection to your PC. Show a new code there and scan it."
          : error.message,
        "failed",
      );
    }
    send.textContent = "Try again";
    feedback(card.dataset.state === "stopped" ? "cancelled" : "error");
  } finally {
    awake?.release().catch(() => {});
    busy(false);
    show();
  }
});

// Sounds and vibration. Browsers allow audio only after a tap or key press.
addEventListener("pointerdown", unlock);
addEventListener("keydown", unlock);
apply();
const preferences = loadPreferences();
// iPhone browsers have no vibration; do not offer a switch that does nothing.
$("haptics").hidden = !("vibrate" in navigator);
for (const input of $("options").querySelectorAll("input")) {
  if (input.type === "range") input.value = preferences[input.name];
  else input.checked = preferences[input.name];
  input.addEventListener("change", () => {
    preferences[input.name] = input.type === "range" ? Number(input.value) : input.checked;
    savePreferences(preferences);
    if (input.type === "range") feedback("transferCompleted");
  });
}

// Appearance: follow the system unless the user picks one.
const THEME = "neardrop.theme";
function theme(choice) {
  if (choice === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  for (const button of document.querySelectorAll("[data-theme-choice]")) {
    button.setAttribute("aria-pressed", String(button.dataset.themeChoice === choice));
  }
}
let saved = "system";
try {
  saved = localStorage.getItem(THEME) ?? saved;
} catch {
  // Storage can be blocked; the system appearance still works.
}
theme(["light", "dark"].includes(saved) ? saved : "system");
for (const button of document.querySelectorAll("[data-theme-choice]")) {
  button.addEventListener("click", () => {
    theme(button.dataset.themeChoice);
    try {
      localStorage.setItem(THEME, button.dataset.themeChoice);
    } catch {
      // Not remembered, but applied.
    }
  });
}

fact("Browser", navigator.userAgent);
fact("WebTransport", "WebTransport" in window ? "Available" : "Not available");
if (linked) {
  fact("PC address", address);
  fact("Certificate fingerprint", `${hash.slice(0, 8)}… (rest hidden)`);
  fact("Session code", "Hidden");
}

function expire() {
  if (card.dataset.state !== "waiting") return;
  say("This code has probably closed. Show a new one on your PC and scan it.", "expired");
}

if (!linked) {
  choose.inert = true;
  for (const button of choose.querySelectorAll("button")) button.disabled = true;
  say("On your PC, open NearDrop, choose “Receive from phone” and scan the code.", "waiting");
} else if (Date.now() > closes) {
  expire();
} else {
  say(`Choose what to send to ${pcName}.`, "waiting");
  // Send stays usable: a phone clock that runs fast must not lock anyone out.
  if (closes !== Infinity) setTimeout(expire, closes - Date.now());
}
show();
