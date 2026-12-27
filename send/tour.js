// The walkthrough, shared by the phone page and the Windows app. Each passes its own steps; this
// file holds the state, the spotlight and the card. Styles are in tour.css.
// A modal <dialog> gives the focus trap, Escape and the screen reader behaviour.

const KEY = "neardrop.walkthrough";

function read() {
  try {
    return (localStorage.getItem(KEY) ?? "").split(",").filter(Boolean);
  } catch {
    return [];
  }
}

/** Whether this walkthrough was already finished or skipped on this device. */
export const seen = (id) => read().includes(id);

export function markSeen(id) {
  try {
    if (!seen(id)) localStorage.setItem(KEY, [...read(), id].join(","));
  } catch {
    // Storage can be blocked; the walkthrough then shows again next time.
  }
}

/**
 * Where the card goes beside its target: below, above, right or left, whichever has room. With no
 * target it sits in the middle. On a narrow screen it is a sheet at the edge away from the target.
 */
export function place(target, card, view, gap = 16) {
  const clamp = (value, size, space) =>
    Math.max(gap, Math.min(value, space - size - gap));
  if (view.width < 640) {
    const covered = target && target.bottom > view.height - card.height - gap;
    return {
      sheet:
        covered && target.top > view.height - target.bottom ? "top" : "bottom",
    };
  }
  if (!target)
    return {
      left: (view.width - card.width) / 2,
      top: (view.height - card.height) / 2,
    };
  const middle = clamp(
    target.left + (target.width - card.width) / 2,
    card.width,
    view.width,
  );
  const level = clamp(
    target.top + (target.height - card.height) / 2,
    card.height,
    view.height,
  );
  if (view.height - target.bottom >= card.height + 2 * gap)
    return { left: middle, top: target.bottom + gap };
  if (target.top >= card.height + 2 * gap)
    return { left: middle, top: target.top - card.height - gap };
  if (view.width - target.right >= card.width + 2 * gap)
    return { left: target.right + gap, top: level };
  if (target.left >= card.width + 2 * gap)
    return { left: target.left - card.width - gap, top: level };
  return {
    left: view.width - card.width - gap,
    top: view.height - card.height - gap,
  };
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

let open = null;

/**
 * Shows the steps one at a time. A step is { title, text, target?, actions? } where target is a
 * selector and actions are extra buttons, each { label, run }.
 * onEnd receives "finished" or "skipped"; close() takes it down silently, keeping the step, for
 * when something more important needs the screen. It never touches a transfer.
 */
export function startTour({ steps, start = 0, onEnd = () => {} }) {
  open?.close();
  let index = Math.min(start, steps.length - 1);

  const dialog = element("dialog", "tour");
  const spot = element("div", "tour-spot");
  spot.setAttribute("aria-hidden", "true");
  const card = element("div", "tour-card");
  const words = element("div");
  words.setAttribute("aria-live", "polite");
  const count = element("p", "tour-count");
  const title = element("h2");
  const text = element("p", "tour-text");
  title.id = "tour-title";
  text.id = "tour-text";
  words.append(count, title, text);
  const actions = element("div", "tour-actions");
  const dots = element("div", "tour-dots");
  dots.setAttribute("aria-hidden", "true");
  dots.append(...steps.map(() => element("i")));
  const button = (className, label, action) => {
    const node = element("button", className, label);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  };
  const skip = button("tour-skip", "Skip", () => end("skipped"));
  const back = button("tour-back", "Back", () => show(index - 1));
  const next = button("tour-next", "Next", () =>
    index === steps.length - 1 ? end("finished") : show(index + 1),
  );
  const row = element("div", "tour-buttons");
  row.append(skip, back, next);
  card.append(words, actions, dots, row);
  dialog.append(spot, card);
  dialog.setAttribute("aria-labelledby", "tour-title");
  dialog.setAttribute("aria-describedby", "tour-text");

  const target = () => {
    const found =
      steps[index].target && document.querySelector(steps[index].target);
    return found && found.getClientRects().length ? found : null;
  };

  function layout() {
    const rect = target()?.getBoundingClientRect() ?? null;
    spot.toggleAttribute("data-none", !rect);
    const pad = 8;
    Object.assign(spot.style, {
      left: `${rect ? rect.left - pad : innerWidth / 2}px`,
      top: `${rect ? rect.top - pad : innerHeight / 2}px`,
      width: `${rect ? rect.width + 2 * pad : 0}px`,
      height: `${rect ? rect.height + 2 * pad : 0}px`,
    });
    // Beside a tall target there may only be room for a narrower card; better that than covering it.
    card.style.width = "";
    if (rect && innerWidth >= 640) {
      const tall =
        Math.max(rect.top, innerHeight - rect.bottom) < card.offsetHeight + 32;
      const side = Math.max(rect.left, innerWidth - rect.right) - 32;
      if (tall && side >= 240 && side < card.offsetWidth)
        card.style.width = `${side}px`;
    }
    const at = place(
      rect,
      { width: card.offsetWidth, height: card.offsetHeight },
      { width: innerWidth, height: innerHeight },
    );
    if (at.sheet) card.dataset.sheet = at.sheet;
    else delete card.dataset.sheet;
    card.style.left = at.sheet ? "" : `${at.left}px`;
    card.style.top = at.sheet ? "" : `${at.top}px`;
  }

  function show(to) {
    index = to;
    const step = steps[index];
    const single = steps.length === 1;
    count.textContent = single ? "Tip" : `Step ${index + 1} of ${steps.length}`;
    title.textContent = step.title;
    text.textContent = step.text;
    actions.replaceChildren(
      ...(step.actions ?? []).map(({ label, run }) => button("", label, run)),
    );
    actions.hidden = !step.actions;
    [...dots.children].forEach((dot, i) =>
      dot.toggleAttribute("data-on", i === index),
    );
    dots.hidden = single;
    skip.hidden = single || index === steps.length - 1;
    back.hidden = index === 0;
    next.textContent = single
      ? "Got it"
      : index === steps.length - 1
        ? "Finish"
        : "Next";
    target()?.scrollIntoView({ block: "nearest" });
    layout();
    next.focus();
  }

  function remove() {
    removeEventListener("resize", layout);
    removeEventListener("scroll", layout, true);
    dialog.close?.();
    dialog.remove();
    if (open === handle) open = null;
  }

  function end(reason) {
    remove();
    onEnd(reason);
  }

  const handle = {
    close: remove,
    get index() {
      return index;
    },
  };

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    end("skipped");
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight" && index < steps.length - 1) show(index + 1);
    if (event.key === "ArrowLeft" && index > 0) show(index - 1);
    // The app's own shortcuts wait while the walkthrough is up.
    event.stopPropagation();
  });
  addEventListener("resize", layout);
  addEventListener("scroll", layout, true);

  document.body.append(dialog);
  // jsdom, used by the tests, has no modal dialogs.
  if (dialog.showModal) dialog.showModal();
  else dialog.setAttribute("open", "");
  open = handle;
  show(index);
  return handle;
}
