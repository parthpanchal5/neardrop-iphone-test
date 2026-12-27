// NearDrop's sounds and vibration, shared by the Windows app and the phone page.
// Every sound is original and synthesised from the notes below; this file is the source.
// tools/sounds/export.mjs writes the same sounds as WAV files for native apps.

/** note: [start s, length s, frequency Hz, end frequency Hz, loudness 0..1] */
export const SOUNDS = {
  select: [[0, 0.055, 788, 760, 0.35]],
  remove: [[0, 0.08, 540, 310, 0.4]],
  connected: [
    [0, 0.12, 466, 466, 0.45],
    [0.07, 0.15, 698, 698, 0.45],
  ],
  // More tunes to choose from for a device connecting; "connected" above is the first.
  sparkle: [
    [0, 0.14, 784, 784, 0.36],
    [0.07, 0.14, 988, 988, 0.36],
    [0.14, 0.14, 1175, 1175, 0.34],
    [0.21, 0.28, 1568, 1568, 0.32],
  ],
  marimba: [
    [0, 0.16, 523, 523, 0.5],
    [0.1, 0.16, 659, 659, 0.45],
    [0.2, 0.3, 1047, 1047, 0.38],
  ],
  bell: [
    [0, 0.5, 880, 880, 0.38],
    [0, 0.5, 1760, 1760, 0.08],
    [0.14, 0.42, 1319, 1319, 0.32],
  ],
  send: [[0, 0.13, 330, 620, 0.35]],
  incoming: [
    [0, 0.16, 622, 622, 0.45],
    [0.11, 0.22, 523, 523, 0.45],
    [0.22, 0.2, 831, 831, 0.35],
  ],
  // Signature chime: three rising notes, the last one brighter, about half a second.
  success: [
    [0, 0.24, 554, 554, 0.4],
    [0.09, 0.27, 740, 740, 0.42],
    [0.19, 0.3, 1109, 1109, 0.36],
    [0.19, 0.3, 2218, 2218, 0.05],
  ],
  error: [
    [0, 0.13, 233, 220, 0.5],
    [0.16, 0.18, 208, 196, 0.5],
  ],
  cancel: [[0, 0.09, 294, 247, 0.35]],
};

/** The tunes on offer for a device connecting: [sound, name]. */
export const TUNES = [
  ["connected", "Chime"],
  ["sparkle", "Sparkle"],
  ["marimba", "Marimba"],
  ["bell", "Bell"],
];

/** Renders a sound to samples: a soft mallet-like tone with a rounded attack and decay. */
export function render(name, rate = 44100) {
  const notes = SOUNDS[name];
  const length = Math.max(...notes.map(([start, time]) => start + time));
  const out = new Float32Array(Math.ceil(length * rate));
  for (const [start, time, from, to, loud] of notes) {
    const first = Math.round(start * rate);
    const count = Math.round(time * rate);
    let phase = 0;
    for (let i = 0; i < count && first + i < out.length; i++) {
      const at = i / count;
      phase += (2 * Math.PI * (from + (to - from) * at)) / rate;
      const attack = Math.min(1, i / (0.008 * rate));
      const decay = Math.exp(-4 * at) * (1 - at);
      out[first + i] += loud * attack * decay * (Math.sin(phase) + 0.12 * Math.sin(2 * phase));
    }
  }
  return out;
}

/** What each event sounds and feels like. `group` is the setting that silences it. */
export const EVENTS = {
  selection: { sound: "select", group: "interaction", vibrate: 10 },
  removal: { sound: "remove", group: "interaction", vibrate: 10 },
  lightImpact: { vibrate: 10 },
  mediumImpact: { vibrate: 25 },
  connectionSuccess: { sound: "connected", group: "connection", vibrate: [25, 40, 25] },
  transferStarted: { sound: "send", group: "connection", vibrate: 20 },
  transferCompleted: { sound: "success", group: "completion", vibrate: [30, 50, 70] },
  incomingTransfer: { sound: "incoming", group: "notifications", vibrate: [40, 60, 40] },
  warning: { sound: "error", group: "notifications", vibrate: [60, 40, 60] },
  error: { sound: "error", group: "notifications", vibrate: [80, 50, 80] },
  cancelled: { sound: "cancel", group: "notifications", vibrate: 15 },
};

export const DEFAULTS = {
  haptics: true,
  interaction: false,
  connection: true,
  notifications: true,
  completion: true,
  calm: false,
  volume: 0.5,
  tune: "connected",
};

const KEY = "neardrop.feedback";

export function loadPreferences() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePreferences(preferences) {
  try {
    localStorage.setItem(KEY, JSON.stringify(preferences));
  } catch {
    // Not remembered; the choice still applies until the page closes.
  }
  apply(preferences);
}

/** "calm" switches animations off in addition to the system's reduced-motion setting. */
export function apply(preferences = loadPreferences()) {
  globalThis.document?.documentElement.toggleAttribute("data-calm", preferences.calm);
}

let audio = null;
const played = new Set();

/** Browsers only allow sound after a tap or key press, so call this from one. */
export function unlock() {
  try {
    audio ??= new (globalThis.AudioContext ?? globalThis.webkitAudioContext)();
    // Safari also reports "interrupted" after a call or a spell in the background.
    if (audio.state !== "running") audio.resume().catch(() => {});
  } catch {
    audio = null;
  }
}

/**
 * Plays and vibrates for an event. With a `key`, the same event for the same thing happens once.
 * Never throws: feedback must not get in the way of a transfer.
 */
export function feedback(name, key) {
  const event = EVENTS[name];
  if (!event) return;
  if (key !== undefined) {
    const id = `${name}:${key}`;
    if (played.has(id)) return;
    played.add(id);
  }
  const preferences = loadPreferences();
  try {
    if (preferences.haptics && event.vibrate) globalThis.navigator?.vibrate?.(event.vibrate);
  } catch {
    // Vibration is optional.
  }
  try {
    if (!audio || !event.sound || !preferences[event.group] || preferences.volume <= 0) return;
    const chosen = TUNES.some(([tune]) => tune === preferences.tune);
    const sound = name === "connectionSuccess" && chosen ? preferences.tune : event.sound;
    const samples = render(sound, audio.sampleRate);
    const buffer = audio.createBuffer(1, samples.length, audio.sampleRate);
    buffer.copyToChannel(samples, 0);
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    gain.gain.value = preferences.volume * 0.6;
    source.buffer = buffer;
    source.connect(gain).connect(audio.destination);
    source.start();
  } catch {
    // Sound is optional.
  }
}
