// What the phone page's walkthrough says, and when. Only things the page really does: there is no
// resuming from a phone, so nothing here mentions it.
import { markSeen, seen, startTour } from "./tour.js";

const first = (ios) => [
  {
    title: "Send files. Anywhere.",
    text: "NearDrop moves files between this phone and your computer over your own Wi-Fi. No account, and nothing to install here.",
  },
  {
    title: "You connect by scanning",
    text: "This is the computer your files go to. Next time, scan the code it shows with your camera.",
    target: ".head",
  },
  {
    title: "Choose your files",
    text: "Photos & videos opens your library. Browse files finds documents. Camera takes a new picture.",
    target: "#choose",
  },
  {
    title: "Send or receive",
    text: "Use Send, then accept on your computer. When the computer sends to you, tap Accept here.",
    target: ".surface",
  },
  {
    title: "You're ready",
    text: "You can replay this from Settings, at the top of the screen.",
    target: "#more",
  },
];

const tips = (ios) => ({
  send: [
    {
      title: "Send your files",
      text: "Use Send at the bottom, then accept on your computer. Keep this page open until it finishes.",
      target: ".dock",
    },
  ],
  interrupted: [
    {
      title: "If a transfer stops",
      text: "Your files stay chosen. Tap Try again, then send: it starts again from the beginning.",
      target: "#retry",
    },
  ],
  save: [
    {
      title: "Keep your files",
      text: "They are not stored on this phone yet. Save them here before you leave the page.",
      target: "#download",
    },
  ],
});

const trouble = (ios) => [
  {
    title: "Same Wi-Fi",
    text: "Your phone and computer must be on the same Wi-Fi. Turn off any VPN.",
    target: "#help",
  },
  {
    title: "Get a new code",
    text: "On your computer choose Connect device, then scan the new code with your camera.",
  },
  {
    title: "Allow access",
    text: ios
      ? "If your iPhone asks to use the local network, choose Allow. On the computer, allow NearDrop on private networks."
      : "If your browser asks to find devices nearby, choose Allow. On the computer, allow NearDrop on private networks.",
    target: "#retry",
  },
];

export function walkthrough(ios) {
  let shown = null; // { id, screen, handle }
  let resume = 0; // where the first walkthrough was interrupted

  const stop = () => {
    if (!shown) return;
    if (shown.id === "first") resume = shown.handle.index;
    shown.handle.close();
    shown = null;
  };
  const start = (id, screen, steps, from = 0) => {
    stop();
    const handle = startTour({
      steps,
      start: from,
      onEnd: (reason) => {
        markSeen(id);
        // Someone who skips the introduction is not to be interrupted by tips either.
        if (id === "first" && reason === "skipped")
          Object.keys(tips(ios)).forEach(markSeen);
        shown = null;
      },
    });
    shown = { id, screen, handle };
  };

  return {
    /** Call whenever the page shows a screen. A walkthrough never covers a different one. */
    update(screen, chosen) {
      if (shown && shown.screen !== screen) stop();
      if (shown) return;
      if (screen === "home" && !seen("first"))
        return start("first", screen, first(ios), resume);
      // Nothing opens over an offer: the computer is waiting for an answer.
      const id =
        screen === "home" && chosen
          ? "send"
          : screen === "save"
            ? "save"
            : null;
      if (id && !seen(id)) start(id, screen, tips(ios)[id]);
    },
    /** Call before moving to another screen, so that focus is free to follow. */
    leave(screen) {
      if (shown && shown.screen !== screen) stop();
    },
    replay: (screen) => start("first", screen, first(ios)),
    /** A transfer stopped. Trying again starts it over: the page cannot resume one. */
    interrupted(screen) {
      if (!seen("interrupted"))
        start("interrupted", screen, tips(ios).interrupted);
    },
    help: (screen) => start("help", screen, trouble(ios)),
  };
}
