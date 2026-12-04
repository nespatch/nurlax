// Time formatting helpers: 4000 -> "1:06:40", 75 -> "1:15", 5 -> "0:05".

const pad = (value) => String(value).padStart(2, "0");

// h:mm:ss when the value reaches an hour, otherwise m:ss.
// `long` forces the hour part (useful to keep a ruler visually consistent).
export function timecode(seconds, { long = false, tenths = false } = {}) {
  const value = Math.max(0, Number(seconds) || 0);
  const whole = Math.floor(value + 1e-6);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  let text = h > 0 || long ? h + ":" + pad(m) + ":" + pad(s) : m + ":" + pad(s);
  if (tenths) text += "." + Math.floor((value - whole) * 10 + 1e-6);
  return text;
}

// Ruler steps (seconds) between labelled ticks, plus how many minor ticks sit inside each.
const STEPS = [
  [0.5, 5], [1, 4], [2, 4], [5, 5], [10, 5], [15, 3], [30, 6],
  [60, 4], [120, 4], [300, 5], [600, 5], [900, 3], [1800, 6], [3600, 4], [7200, 4],
];

// Picks the smallest step whose labels are at least `minGap` pixels apart.
export function rulerStep(pxPerSecond, minGap = 84) {
  for (const [major, minor] of STEPS) {
    if (major * pxPerSecond >= minGap) return { major, minor };
  }
  const [major, minor] = STEPS[STEPS.length - 1];
  return { major, minor };
}
