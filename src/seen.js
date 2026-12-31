// Clips this browser has already shown, so a search on the next visit starts with the ones that are new to the person.
// "now" = seen during this visit, "old" = during earlier ones. Only "old" changes the order: reloading the page must not shuffle it.
const KEY = "nurlax-seen";
const VISIT_GAP = 30 * 60000; // this long without a new clip on screen = the next one belongs to another visit
const MAX_CLIPS = 4000; // the clips seen longest ago are forgotten first

let memory = { at: 0, old: {}, now: {} }; // used when storage is blocked
const waiting = new Map(); // path -> when it was seen, not saved yet
let timer = 0;

function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved?.old && saved.now) return saved;
  } catch { /* storage is blocked or damaged */ }
  return memory;
}

// Saves what is waiting and, after a long pause, turns the last visit into an earlier one.
// Storage is read every time: another tab may have written to it.
function update() {
  clearTimeout(timer);
  timer = 0;
  let { at, old, now } = read();
  const ended = Date.now() - at > VISIT_GAP && Object.keys(now).length > 0;
  if (!ended && !waiting.size) return old;
  if (ended) {
    old = Object.fromEntries(Object.entries({ ...old, ...now }).sort((a, b) => b[1] - a[1]).slice(0, MAX_CLIPS));
    now = {};
  }
  if (waiting.size) {
    now = { ...now, ...Object.fromEntries(waiting) };
    at = Date.now();
    waiting.clear();
  }
  memory = { at, old, now };
  try { localStorage.setItem(KEY, JSON.stringify(memory)); } catch { /* storage is blocked or full */ }
  return old;
}

export function markSeen(path) {
  waiting.set(path, Date.now());
  if (!timer) timer = setTimeout(update, 1500);
}

// Clips seen on earlier visits: Map path -> when.
export function seenBefore() {
  return new Map(Object.entries(update()));
}

// New to the person first, in the order given; then the seen ones, those seen longest ago first.
export function unseenFirst(paths, seen) {
  return [
    ...paths.filter((path) => !seen.has(path)),
    ...paths.filter((path) => seen.has(path)).sort((a, b) => seen.get(a) - seen.get(b)),
  ];
}

if (typeof window !== "undefined") window.addEventListener("pagehide", () => { if (waiting.size) update(); });
