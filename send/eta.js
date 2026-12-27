// How long a transfer still needs, from what has actually moved. Says nothing until there is enough
// to go on, and nothing when the answer would not be believable.
export function estimator(now = () => performance.now()) {
  let first = null;
  return (done, total) => {
    const at = now();
    first ??= { at, done };
    const seconds = (at - first.at) / 1000;
    const moved = done - first.done;
    if (seconds < 3 || moved <= 0 || done >= total) return "";
    const left = ((total - done) * seconds) / moved;
    if (left > 6 * 3600) return "";
    if (left < 10) return "A few seconds left";
    if (left < 55) return `About ${Math.ceil(left / 10) * 10} seconds left`;
    if (left < 90) return "About a minute left";
    return `About ${Math.round(left / 60)} minutes left`;
  };
}
