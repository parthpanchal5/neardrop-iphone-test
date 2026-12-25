"use strict";
// The connection details arrive in the URL fragment, which is never sent to the web host.
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, "", location.pathname);
const address = params.get("a") ?? "";
const hash = params.get("h") ?? "";
const token = params.get("t") ?? "";

const run = document.getElementById("run");
const log = document.getElementById("log");
const verdict = document.getElementById("verdict");
const [card, title, help, facts] = ["card", "state", "help", "facts"].map((id) =>
  document.getElementById(id),
);
const say = (text) => log.appendChild(document.createElement("li")).append(text);

const TITLES = {
  waiting: "Waiting to connect",
  connecting: "Connecting",
  verifying: "Verifying connection",
  connected: "Connected",
  failed: "Connection failed",
};

function status(state, message) {
  card.dataset.state = state;
  title.textContent = TITLES[state];
  verdict.textContent = message;
  help.hidden = state !== "failed";
}

function fact(name, value) {
  facts.appendChild(document.createElement("dt")).append(name);
  facts.appendChild(document.createElement("dd")).append(value);
}

// Only private IPv4 addresses: a crafted link must not point this page anywhere else.
const privateAddress =
  /^(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01])|127\.\d{1,3})(\.\d{1,3}){2}:\d{1,5}$/;
const valid =
  privateAddress.test(address) && /^[0-9a-f]{64}$/.test(hash) && /^[0-9a-f]{32}$/.test(token);

const fromHex = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
const within = (ms, promise) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), ms)),
  ]);

async function connect(fingerprint) {
  const transport = new WebTransport(`https://${address}/`, {
    serverCertificateHashes: [{ algorithm: "sha-256", value: fingerprint }],
  });
  transport.closed.catch(() => {});
  try {
    await within(10000, transport.ready);
  } catch (error) {
    transport.close();
    throw error;
  }
  return transport;
}

async function exchange() {
  const transport = await connect(fromHex(hash));
  try {
    const stream = await within(5000, transport.createBidirectionalStream());
    const writer = stream.writable.getWriter();
    await writer.write(new TextEncoder().encode(token));
    const reader = stream.readable.getReader();
    let reply = "";
    while (reply.length < 11) {
      const { value, done } = await within(5000, reader.read());
      if (done) break;
      reply += new TextDecoder().decode(value);
    }
    if (reply !== "NEARDROP-OK") throw new Error("unexpected reply");
  } finally {
    transport.close();
  }
}

/** A wrong fingerprint must be refused, otherwise pinning protects nothing. */
async function refusesWrongFingerprint() {
  const wrong = fromHex(hash);
  wrong[0] ^= 0xff;
  try {
    (await connect(wrong)).close();
    return false;
  } catch {
    return true;
  }
}

run.addEventListener("click", async () => {
  run.disabled = true;
  log.textContent = "";
  try {
    if (!("WebTransport" in window)) {
      throw new Error("This browser is too old. Update iOS to 26.4 or later.");
    }
    status("connecting", "Connecting to your PC…");
    say("Connecting with the PC's fingerprint");
    await exchange();
    say("Connected, and the PC answered");
    status("verifying", "Checking that an impostor would be refused…");
    say("Trying a wrong fingerprint");
    if (!(await refusesWrongFingerprint())) {
      status("failed", "A wrong fingerprint was accepted. This is not safe, do not send files.");
      return;
    }
    say("The wrong fingerprint was refused");
    status("connected", "This phone can connect to your PC securely.");
  } catch (error) {
    say(`${error.name}: ${error.message}`);
    status("failed", "Could not connect to your PC.");
    run.textContent = "Try again";
  } finally {
    run.disabled = false;
  }
});

// Appearance: follow the system unless the user picks one.
const THEME = "neardrop.theme";
const themeButtons = document.querySelectorAll("[data-theme-choice]");
function theme(choice) {
  if (choice === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  for (const button of themeButtons) {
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
for (const button of themeButtons) {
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
if (valid) {
  fact("PC address", address);
  fact("Certificate fingerprint", `${hash.slice(0, 8)}… (rest hidden)`);
  fact("Session code", "Hidden");
} else {
  run.disabled = true;
  status("waiting", "Open this page by scanning the code shown on your PC.");
}
