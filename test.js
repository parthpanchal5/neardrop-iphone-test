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
const say = (text) => log.appendChild(document.createElement("li")).append(text);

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
  verdict.textContent = "";
  say(navigator.userAgent);
  try {
    if (!("WebTransport" in window)) throw new Error("This browser has no WebTransport.");
    say("Connecting with the PC's fingerprint…");
    await exchange();
    say("Connected, and the PC answered.");
    say("Trying a wrong fingerprint…");
    if (!(await refusesWrongFingerprint())) {
      verdict.textContent = "FAIL: a wrong fingerprint was accepted. This is not safe.";
      return;
    }
    say("The wrong fingerprint was refused.");
    verdict.textContent = "PASS: this phone can connect to your PC securely.";
  } catch (error) {
    say(`${error.name}: ${error.message}`);
    verdict.textContent = "FAIL: could not connect.";
  } finally {
    run.disabled = false;
  }
});

if (!valid) {
  run.disabled = true;
  verdict.textContent = "Open this page by scanning the code shown on your PC.";
}
