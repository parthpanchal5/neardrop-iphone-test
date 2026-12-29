import { PROTOCOL_VERSION, MAX_DATA, Sha256, control, frame, frames, messages, safeNames } from "./protocol.js";
import { LIMIT, receive } from "./receive.js";
import { TUNES, apply, feedback, loadPreferences, savePreferences, unlock } from "./feedback.js";
import { fileType } from "./filetype.js";
import { icon } from "./icons.js";
import { estimator } from "./eta.js";
import { walkthrough } from "./walkthrough.js";

const TYPE_ICONS = {
  pdf: "file-pdf",
  doc: "file-word",
  xls: "file-excel",
  ppt: "file-powerpoint",
  zip: "file-zipper",
  img: "file-image",
  vid: "file-video",
  aud: "file-audio",
};

// The connection details arrive in the URL fragment, which is never sent to the web host.
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, "", location.pathname);
const address = params.get("a") ?? "";
const hash = params.get("h") ?? "";
const token = params.get("t") ?? "";
// Display only: the PC's name and when its code window closes.
const pcName = (params.get("n") ?? "").slice(0, 40) || "your PC";
const closes = Number(params.get("e")) * 1000 || Infinity;
// Older PC apps take one transfer per connection and cannot send to the phone.
const twoWay = params.get("v") === "2";

const $ = (id) => document.getElementById(id);

// iPadOS calls itself a Mac; the touch screen gives it away.
const IOS =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
// Connection advice differs: only the lines for this kind of device are shown.
for (const line of document.querySelectorAll("[data-for]"))
  line.hidden = line.dataset.for !== (IOS ? "ios" : "other");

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

let files = []; // chosen to send
let received = []; // arrived from the PC and not yet dismissed
let session = null; // the shared connection, or the attempt at one
let listening = false; // the PC can send to this phone right now
let active = null; // the running transfer's AbortController

const size = (n) => {
  if (n < 1024) return `${n} ${n === 1 ? "byte" : "bytes"}`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let u = 0;
  while (value >= 1023.95 && u < units.length - 1) {
    value /= 1024;
    u++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0).replace(/\.0$/, "")} ${units[u]}`;
};
const sum = (list) => list.reduce((total, f) => total + f.size, 0);

/** "3 photos", "1 video", "2 files". */
function count(list) {
  const all = (kind) => list.every((f) => fileType(f.name ?? f.path).kind === kind);
  const noun = all("img") ? "photo" : all("vid") ? "video" : "file";
  return `${list.length} ${noun}${list.length === 1 ? "" : "s"}`;
}

const guide = walkthrough(IOS);

const say = (message) => ($("status").textContent = message);

/** For debugging from a connected computer. The session code is never written. */
const note = (message) => console.info(message);

function screen(name) {
  const changed = document.body.dataset.screen !== name;
  document.body.dataset.screen = name;
  for (const view of document.querySelectorAll("[data-view]")) {
    view.hidden = view.dataset.view !== name;
  }
  guide.leave(name);
  if (changed) document.querySelector(`[data-view="${name}"] h2`)?.focus({ preventScroll: true });
  guide.update(name, files.length > 0);
}

/** The full-screen states with nothing to choose: connecting and everything that stops it. */
function wait(mark, title, text, retry = false) {
  $("wait-mark").dataset.mark = mark;
  $("wait-title").textContent = title;
  $("wait-text").textContent = text;
  $("retry").hidden = !retry;
  $("help").hidden = !(mark === "bad");
  $("walk-help").hidden = !(mark === "bad");
  say(`${title}. ${text}`);
  screen("wait");
}

const expired = () =>
  wait("bad", "Session expired", "Show a new code on your PC and scan it with this phone.");

/** Shows real progress, or a turning ring while waiting for the other side. */
function meter(fraction) {
  const waiting = fraction === null;
  const percent = waiting ? 0 : Math.floor(fraction * 100);
  $("arc").parentNode.parentNode.toggleAttribute("data-waiting", waiting);
  $("arc").setAttribute("stroke-dashoffset", waiting ? 75 : 100 - percent);
  $("percent").textContent = waiting ? "" : `${percent}%`;
  $("bar").value = percent;
}

function art(name) {
  const { kind } = fileType(name);
  const mark = document.createElement("i");
  mark.className = "file-art";
  mark.dataset.kind = kind;
  mark.setAttribute("aria-hidden", "true");
  mark.append(icon(TYPE_ICONS[kind] ?? "file"));
  return mark;
}

const previews = new Map();

/** A thumbnail for pictures, otherwise an illustration of the kind of file. */
function picture(file) {
  if (!file.type?.startsWith("image/")) return art(file.name);
  if (!previews.has(file)) previews.set(file, URL.createObjectURL(file));
  const image = document.createElement("img");
  image.alt = "";
  image.src = previews.get(file);
  // Some formats cannot be shown by every browser.
  image.addEventListener("error", () => image.replaceWith(art(file.name)));
  return image;
}

function row(picture, name, detail) {
  const item = document.createElement("li");
  const text = document.createElement("div");
  const title = document.createElement("span");
  const small = document.createElement("small");
  title.textContent = name;
  small.textContent = detail;
  text.append(title, small);
  item.append(picture, text, icon("check", "done-icon"));
  return item;
}

function home() {
  if (!linked) return;
  $("pc-name").textContent = pcName;
  const lost = twoWay && !listening;
  $("pc-state").textContent = !twoWay ? "Ready" : lost ? "Not connected" : "Connected";
  $("pc-check").hidden = !listening;
  // Green around the computer while it can be reached, red once it cannot.
  $("pc-name").closest(".head").dataset.link = lost ? "lost" : "on";
  $("reconnect").hidden = !lost;
  $("ready").hidden = !files.length;
  $("add").hidden = !files.length;
  $("send").hidden = !files.length;
  // The same arrow as on the slider, turned to point up.
  $("send").replaceChildren($("knob").querySelector("svg").cloneNode(true), `Send ${count(files)}`);
  $("ready").textContent = IOS ? "Ready to send" : `Ready to send · ${size(sum(files))}`;
  // On iPhone and iPad a slide replaces the tap, so nothing is sent by a stray touch.
  $("send").classList.toggle("sr", IOS);
  $("slide").hidden = !IOS || !files.length;
  $("slide-count").hidden = !IOS || !files.length;
  $("slide-count").textContent = `${count(files)}, ${size(sum(files))}`;
  slideTo(0);
  $("list").replaceChildren(
    ...files.map((file) => {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.append(icon("xmark"));
      remove.setAttribute("aria-label", `Remove ${file.name}`);
      remove.addEventListener("click", () => {
        feedback("removal");
        files = files.filter((other) => other !== file);
        home();
      });
      const item = row(picture(file), file.name, size(file.size));
      item.append(remove);
      return item;
    }),
  );
  say(
    files.length
      ? `${count(files)} ready to send to ${pcName}.`
      : `${$("pc-state").textContent}: ${pcName}.`,
  );
  screen("home");
}

/** The connection is shared: one scan serves every transfer in either direction. */
function open() {
  session ??= dial().catch((error) => {
    session = null;
    throw error;
  });
  return session;
}

async function dial() {
  if (!("WebTransport" in window)) {
    throw new Error(
      IOS ? "This browser is too old. Update iOS to 26.4 or later." : "This browser is too old. Update it and try again.",
    );
  }
  const fromHex = (h) => Uint8Array.from(h.match(/../g), (pair) => parseInt(pair, 16));
  note("Opening a connection pinned to the PC's certificate");
  const transport = new WebTransport(`https://${address}/`, {
    serverCertificateHashes: [{ algorithm: "sha-256", value: fromHex(hash) }],
  });
  const gone = () => {
    session = null;
    note("The connection closed");
  };
  transport.closed.then(gone, gone);
  let timer;
  try {
    await Promise.race([
      transport.ready,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Could not reach your PC.")), 10000);
      }),
    ]);
  } catch (error) {
    transport.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  // Reaching this line means the certificate matched the fingerprint in the scanned code.
  note("Certificate fingerprint matched");
  return transport;
}

const hello = (purpose) =>
  control({
    Hello: {
      version: PROTOCOL_VERSION,
      purpose,
      name: /iPhone/.test(navigator.userAgent)
        ? "iPhone"
        : /iPad/.test(navigator.userAgent)
          ? "iPad"
          : /Android/.test(navigator.userAgent)
            ? "Android phone"
            : "Phone browser",
      platform: "browser",
      listen_port: 0,
    },
  });

/** Opens a stream the PC can offer files on. Resolves once it has made its one offer. */
async function listen(onReady) {
  const transport = await open();
  const stream = await transport.createBidirectionalStream();
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const next = frames(reader, 1024 * 1024);
  await writer.write(new TextEncoder().encode(token));
  await writer.write(hello("Listen"));
  if (!(await next()).message?.HelloAck) throw new Error("The PC refused.");
  onReady();
  const { message } = await next();
  if (message?.Offer) await incoming(message.Offer, next, writer);
  writer.close().catch(() => {});
  // Whatever is still arriving on an abandoned stream must not hold back the next one. The pause
  // lets the PC read why before it is told to stop.
  setTimeout(() => reader.cancel().catch(() => {}), 2000);
}

/** Keeps the phone reachable until the PC closes the code. */
async function connect() {
  if (!twoWay) return home();
  wait("spin", "Connecting", `Checking the connection to ${pcName}…`);
  let ready = false;
  const onReady = () => {
    listening = true;
    if (!ready) {
      ready = true;
      feedback("connectionSuccess");
    }
    // A message about what just happened stays until the person moves on.
    const { screen: shown } = document.body.dataset;
    if (shown === "home" || (shown === "wait" && $("wait-mark").dataset.mark === "spin")) home();
  };
  try {
    for (;;) await listen(onReady);
  } catch (error) {
    note([error.name, error.message].filter(Boolean).join(" · "));
  }
  listening = false;
  // A transfer, or files waiting to be saved, stay on screen.
  if (active || ["offer", "done", "save"].includes(document.body.dataset.screen)) return;
  if (Date.now() > closes) expired();
  else if (ready) {
    if (document.body.dataset.screen === "home") home();
  } else {
    wait(
      "bad",
      "Connection failed",
      "Could not reach your PC. Check that the code is still open there.",
      true,
    );
    feedback("error");
  }
}

/** A promise that fails when the transfer is cancelled here. */
const cancelled = (signal) => {
  const promise = new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error("Cancelled.")), { once: true }),
  );
  promise.catch(() => {});
  return promise;
};

// Keeps the screen on; a transfer stops if the phone locks.
const stayAwake = () => navigator.wakeLock?.request("screen").catch(() => null);

function failed(error) {
  // The raw error is what tells apart a lost network from a refused or broken stream.
  note(
    [error.name, error.message, error.source, error.streamErrorCode]
      .filter((part) => part !== undefined && part !== null && part !== "")
      .join(" · "),
  );
  const stopped = /^(Cancelled|Declined|Stopped)/.test(error.message);
  if (!stopped && Date.now() > closes) expired();
  else {
    wait(
      stopped ? "scan" : "bad",
      stopped ? error.message.replace(/\.$/, "") : "Not sent",
      stopped
        ? "Nothing was saved."
        : error.name === "WebTransportError"
          ? "Lost the connection to your PC."
          : error.message,
      true,
    );
  }
  feedback(stopped ? "cancelled" : "error");
  // Only where trying again is possible: an expired code takes the button and the files with it.
  if (!stopped && files.length && !$("retry").hidden) guide.interrupted("wait");
}

async function incoming({ manifest }, next, writer) {
  const offered = manifest.files;
  const total = sum(offered);
  const reply = (message) => writer.write(control(message));
  if (total > LIMIT) return reply("Decline");
  // Finish what this phone is sending before asking.
  while (active) await new Promise((resolve) => setTimeout(resolve, 300));

  $("offer-title").textContent = pcName;
  $("offer-from").textContent = `wants to send you ${count(offered)} · ${size(total)}`;
  $("offer-files").replaceChildren(
    ...offered.slice(0, 50).map((f) => row(art(f.path), f.path.split("/").pop(), size(f.size))),
  );
  say(`${pcName} wants to send ${count(offered)}, ${size(total)}.`);
  screen("offer");
  feedback("incomingTransfer");

  // The PC may withdraw the offer while it is on screen.
  let pending = next();
  const answer = await Promise.race([
    new Promise((resolve) => {
      $("accept").onclick = () => resolve("accept");
      $("decline").onclick = () => resolve("decline");
    }),
    pending.then(
      () => "withdrawn",
      () => "withdrawn",
    ),
  ]);
  if (answer === "decline") {
    await reply("Decline");
    return home();
  }
  if (answer === "withdrawn") return failed(new Error("Stopped on your PC."));

  active = new AbortController();
  const stop = cancelled(active.signal);
  const awake = await stayAwake();
  const rows = offered.map((f) => row(art(f.path), f.path.split("/").pop(), size(f.size)));
  $("progress-files").replaceChildren(...rows);
  $("progress-files").hidden = false;
  $("progress-title").textContent = `Receiving ${count(offered)}…`;
  $("progress-text").textContent = `0 B of ${size(total)}`;
  meter(0);
  const left = estimator();
  $("progress-eta").textContent = "";
  screen("progress");
  say(`Receiving from ${pcName}.`);
  try {
    await reply({ Accept: { resume: [] } });
    const arrived = await receive({
      files: offered,
      next: () => {
        const frameRead = pending ?? next();
        pending = null;
        return Promise.race([frameRead, stop]);
      },
      reply,
      progress: (got) => {
        const done = got.reduce((a, b) => a + b, 0);
        meter(total ? done / total : 1);
        $("progress-text").textContent = `${size(done)} of ${size(total)}`;
        $("progress-eta").textContent = left(done, total);
        rows.forEach((item, i) => (item.dataset.done = String(got[i] === offered[i].size)));
        if (done === total) $("progress-title").textContent = "Checking the files…";
      },
    });
    received = received.concat(arrived);
    feedback("transferCompleted");
    saveScreen();
  } catch (error) {
    if (active.signal.aborted) await reply("Cancel").catch(() => {});
    failed(error);
  } finally {
    awake?.release().catch(() => {});
    active = null;
  }
}

const isMedia = (f) => /^(image|video)\//.test(f.type);

function saveScreen() {
  $("save-title").textContent = `${count(received)} ready to save`;
  $("save-text").textContent = `Received from ${pcName} and checked.`;
  $("save-files").replaceChildren(
    ...received.map((f) => row(picture(f), f.name, size(f.size))),
  );
  const media = received.filter(isMedia);
  $("share").hidden = !(media.length && navigator.canShare?.({ files: media }));
  $("share").textContent = media.length === 1 ? "Save photo" : "Save photos";
  $("discard").textContent = "Done";
  delete $("discard").dataset.saved;
  $("download").textContent = IOS ? "Save to Files" : "Save files";
  say(`${count(received)} ready to save.`);
  screen("save");
}

$("download").addEventListener("click", () => {
  for (const file of received) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }
  $("discard").dataset.saved = "true";
});
$("share").addEventListener("click", async () => {
  try {
    await navigator.share({ files: received.filter(isMedia) });
    $("discard").dataset.saved = "true";
  } catch (error) {
    note(`Sharing: ${error.name}`);
  }
});
$("discard").addEventListener("click", () => {
  const button = $("discard");
  // Once gone, the files would have to be sent again.
  if (!button.dataset.saved) {
    button.dataset.saved = "asked";
    button.textContent = "Discard without saving?";
    return;
  }
  received = [];
  home();
});

async function transfer(signal) {
  const stop = cancelled(signal);
  const until = (promise) => Promise.race([promise, stop]);
  const chosen = files;
  const names = safeNames(chosen.map((f) => f.name));
  const total = sum(chosen);

  $("progress-files").hidden = true;
  $("progress-title").textContent = `Sending to ${pcName}`;
  $("progress-text").textContent = "Connecting…";
  $("progress-eta").textContent = "";
  meter(null);
  screen("progress");
  say(`Connecting to ${pcName}.`);
  const transport = await until(open());
  let writer;
  try {
    const stream = await until(transport.createBidirectionalStream());
    writer = stream.writable.getWriter();
    const next = messages(stream.readable.getReader());
    await writer.write(new TextEncoder().encode(token));
    await writer.write(hello("Transfer"));
    await writer.write(
      control({
        Offer: {
          transfer_id: Array.from(crypto.getRandomValues(new Uint8Array(16))),
          manifest: {
            files: chosen.map((f, i) => ({
              path: names[i],
              size: f.size,
              modified_ms: Math.max(0, f.lastModified),
            })),
            dirs: [],
          },
        },
      }),
    );
    $("progress-text").textContent = `Waiting for you to accept on ${pcName}…`;
    say(`Waiting for you to accept on ${pcName}.`);
    const answer = await until(next());
    if (answer === "Decline") throw new Error("Declined on your PC.");
    if (!answer.Accept) throw new Error(ERRORS[answer.Error?.code] ?? "The PC refused.");

    // Replies are read while sending. Progress is only what the PC has saved to disk.
    let failure = null;
    const saved = new Array(chosen.length).fill(0);
    const left = estimator();
    const showProgress = () => {
      const done = saved.reduce((a, b) => a + b, 0);
      const whole = chosen.filter((f, i) => saved[i] === f.size && f.size).length;
      meter(total ? done / total : 1);
      $("progress-text").textContent = `${whole} of ${count(chosen)} sent · ${size(done)} of ${size(total)}`;
      $("progress-eta").textContent = left(done, total);
    };
    const finished = (async () => {
      for (;;) {
        const message = await next();
        if (message === "Complete") return;
        if (message.DurableAck) {
          saved[message.DurableAck.file] = message.DurableAck.offset;
          showProgress();
        } else if (message === "Cancel" || message === "Pause") {
          throw new Error("Stopped on your PC.");
        } else {
          throw new Error(ERRORS[message.Error?.code] ?? "The transfer failed.");
        }
      }
    })();
    finished.catch((error) => (failure = error));

    note("Accepted on the PC");
    showProgress();
    say(`Sending to ${pcName}.`);
    feedback("transferStarted");
    const write = async (bytes) => {
      if (failure) throw failure;
      await until(writer.write(bytes));
    };
    try {
      for (const [index, file] of chosen.entries()) {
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
      $("progress-text").textContent = "Checking on your PC…";
      $("progress-eta").textContent = "";
      say("Checking on your PC.");
      note("All data handed to the connection");
    } catch (error) {
      // The PC's own explanation, if it sent one, is more useful than a failed write.
      if (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 200));
      throw failure ?? error;
    }
    await until(finished);
    note("The PC saved and verified everything");
  } catch (error) {
    if (signal.aborted && writer) {
      // Tell the PC, so it records a cancellation rather than a lost connection.
      await Promise.race([
        writer.write(control("Cancel")).then(() => writer.close()),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]).catch(() => {});
    }
    throw error;
  } finally {
    if (!twoWay) transport.close();
  }
}

async function send() {
  active = new AbortController();
  const awake = await stayAwake();
  try {
    const chosen = files;
    await transfer(active.signal);
    files = [];
    // Files from the computer that are still unsaved come first.
    $("again").textContent = received.length ? "Save received files" : "Send more files";
    $("done-title").textContent = chosen.length === 1 ? "File sent" : "Files sent";
    $("done-text").textContent = `${count(chosen)} ${chosen.length === 1 ? "is" : "are"} on ${pcName}, checked and complete.`;
    say(`Sent. ${$("done-text").textContent}`);
    screen("done");
    feedback("transferCompleted");
  } catch (error) {
    // The chosen files are kept, so trying again does not mean choosing again.
    failed(error);
  } finally {
    awake?.release().catch(() => {});
    active = null;
  }
}

for (const input of ["photos", "camera", "picker"].map($)) {
  input.addEventListener("change", () => {
    files = files.concat(Array.from(input.files));
    input.value = "";
    feedback("selection");
    home();
  });
}
$("choose").addEventListener("click", (event) => {
  const which = event.target.closest("[data-pick]")?.dataset.pick;
  if (which) $(which).click();
});
$("send").addEventListener("click", send);
// Beside Send: the system picker offers photos, the camera and files on a phone.
$("add").addEventListener("click", () => $("picker").click());

/** Where the finger went down, while the knob is being dragged. */
let grabbed = null;
const reach = () => $("track").clientWidth - $("knob").offsetWidth - 8;
function slideTo(x) {
  $("knob").style.transform = `translateX(${x}px)`;
  $("track").style.setProperty("--slid", String(x / Math.max(reach(), 1)));
}
const travelled = (event) => Math.min(Math.max(event.clientX - grabbed, 0), reach());
$("knob").addEventListener("pointerdown", (event) => {
  grabbed = event.clientX;
  $("knob").setPointerCapture(event.pointerId);
  $("track").classList.add("held");
});
$("knob").addEventListener("pointermove", (event) => {
  if (grabbed !== null) slideTo(travelled(event));
});
for (const end of ["pointerup", "pointercancel"]) {
  $("knob").addEventListener(end, (event) => {
    if (grabbed === null) return;
    // Only a deliberate release near the far end sends; an interrupted touch never does.
    const go = end === "pointerup" && travelled(event) >= reach() * 0.9;
    grabbed = null;
    $("track").classList.remove("held");
    slideTo(go ? reach() : 0);
    if (go) $("send").click();
  });
}
$("cancel").addEventListener("click", () => active?.abort());
$("again").addEventListener("click", () => (received.length ? saveScreen() : home()));
$("reconnect").addEventListener("click", connect);
$("retry").addEventListener("click", () => (twoWay && !listening ? connect() : home()));
// Phones drop connections when the page is in the background or Wi-Fi goes away; come back without
// a new scan. The short wait lets a dead connection report itself first.
let returning;
function comeBack() {
  clearTimeout(returning);
  returning = setTimeout(() => {
    if (document.hidden || !linked || !twoWay || listening || active || Date.now() >= closes) return;
    const { screen: shown } = document.body.dataset;
    const failedToConnect = shown === "wait" && $("wait-mark").dataset.mark === "bad";
    if (shown === "home" || failedToConnect) connect();
  }, 1000);
}
document.addEventListener("visibilitychange", comeBack);
addEventListener("online", comeBack);

// Sounds and vibration. Browsers allow audio only after a tap or key press.
// A finger counts as a tap only once it lifts, so phones need "click"; a mouse counts on the way down.
// iOS Safari shows :active only on a page that listens for touches.
addEventListener("touchstart", () => {}, { passive: true });
addEventListener("pointerdown", unlock);
addEventListener("click", unlock, true);
addEventListener("keydown", unlock);
apply();
const preferences = loadPreferences();
// One switch covers every sound.
const SOUNDS = ["completion", "connection", "notifications", "interaction"];
// Earlier versions had an animation switch; the system's reduced motion setting does that job.
if (preferences.calm) {
  preferences.calm = false;
  savePreferences(preferences);
}
for (const input of $("feedback").querySelectorAll("input")) {
  const names = input.name === "sounds" ? SOUNDS : [input.name];
  input.checked = names.some((name) => preferences[name]);
  input.addEventListener("change", () => {
    for (const name of names) preferences[name] = input.checked;
    savePreferences(preferences);
    showTunes();
  });
}
function showTunes() {
  const on = SOUNDS.some((name) => preferences[name]);
  for (const button of $("tunes").children) button.disabled = !on;
}
// The tune for a device connecting; tapping one plays it.
for (const [tune, name] of TUNES) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = name;
  button.setAttribute("aria-pressed", String(preferences.tune === tune));
  button.addEventListener("click", () => {
    preferences.tune = tune;
    savePreferences(preferences);
    for (const other of $("tunes").children) {
      other.setAttribute("aria-pressed", String(other === button));
    }
    unlock();
    feedback("connectionSuccess");
  });
  $("tunes").append(button);
}
showTunes();
$("more").addEventListener("click", () => $("options").showModal());
$("replay").addEventListener("click", () => {
  $("options").close();
  guide.replay(document.body.dataset.screen);
});
$("walk-help").addEventListener("click", () => guide.help("wait"));

// Appearance: follow the system unless the user picks one.
const THEME = "neardrop.theme";
function theme(choice) {
  if (choice === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  for (const button of document.querySelectorAll("[data-theme-choice]")) {
    button.setAttribute("aria-pressed", String(button.dataset.themeChoice === choice));
  }
  tint();
}
// The browser's own bars take the colour at the top of the page.
function tint() {
  const probe = document.body.appendChild(document.createElement("i"));
  probe.hidden = true;
  probe.style.color = "var(--sky)";
  const sky = getComputedStyle(probe).color;
  probe.remove();
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = sky;
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", tint);
let chosenTheme = "system";
try {
  chosenTheme = localStorage.getItem(THEME) ?? chosenTheme;
} catch {
  // Storage can be blocked; the system appearance still works.
}
theme(["light", "dark"].includes(chosenTheme) ? chosenTheme : "system");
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


if (!linked) {
  wait("scan", "Scan the code on your PC", "Open NearDrop on your computer, choose “Connect device” (or “Add device”, then “Connect a phone”) and scan the code.");
} else if (Date.now() > closes) {
  expired();
} else {
  // An idle page notices the code closing even if the connection does not say so.
  if (closes !== Infinity) {
    setTimeout(() => {
      if (!active && !listening && document.body.dataset.screen === "home" && !files.length) expired();
    }, closes - Date.now());
  }
  connect();
}

// Theme: one of the five in style.css, remembered on this phone. Colour choices saved by earlier
// versions move to the nearest theme.
const RENAMED = {
  green: "aurora",
  lime: "aurora",
  coral: "solstice",
  blue: "glacier",
  sky: "glacier",
  ink: "eclipse",
};
const PALETTE = "neardrop.palette";
const swatches = [...document.querySelectorAll("[data-palette-choice]")];
function palette(choice) {
  choice = RENAMED[choice] ?? choice;
  if (!swatches.some((button) => button.dataset.paletteChoice === choice)) choice = "lunar";
  document.documentElement.dataset.palette = choice;
  for (const button of swatches) {
    button.setAttribute("aria-pressed", String(button.dataset.paletteChoice === choice));
  }
  tint();
  return choice;
}
let chosenPalette = "lunar";
try {
  chosenPalette = localStorage.getItem(PALETTE) ?? chosenPalette;
} catch {
  // Storage can be blocked; the default colour still works.
}
palette(chosenPalette);
for (const button of swatches) {
  button.addEventListener("click", () => {
    const applied = palette(button.dataset.paletteChoice);
    try {
      localStorage.setItem(PALETTE, applied);
    } catch {
      // Not remembered, but applied.
    }
  });
}
