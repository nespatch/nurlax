import { useEffect, useState } from "react";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";

const SHOW_COUNT_FROM = 10; // smaller numbers make the site look empty
const VOTER_KEY = "nurlax-voter";
const WANTED_KEY = "nurlax-wanted";

// Shown when a search finds nothing. It speaks to people who have such a clip: the free first place is theirs.
// Those who came to download get a quiet vote link under the button.
// Votes are counted in clip_wants (supabase/clip_wants.sql), one per browser.
export function EmptySearch({ search, onUpload }) {
  const name = search.replace(/#/g, " ").replace(/\s+/g, " ").trim() || search;
  const id = name.toLowerCase();
  const [count, setCount] = useState(0);
  const [state, setState] = useState("idle"); // idle | sending | wanted | error

  useEffect(() => {
    let cancel = false;
    setCount(0);
    setState(wantedList().includes(id) ? "wanted" : "idle");
    // The short wait skips the searches that only flash by while the person is typing.
    const timer = setTimeout(async () => {
      if (!supabase) return;
      const { data, error } = await supabase.rpc("clip_wants_count", { search: name });
      if (!cancel && !error) setCount((current) => Math.max(current, data || 0));
    }, 150);
    return () => {
      cancel = true;
      clearTimeout(timer);
    };
  }, [id]);

  async function want() {
    if (!supabase || state === "sending" || state === "wanted") return;
    setState("sending");
    const { data, error } = await supabase.rpc("want_clip", { search: name, voter: voterId() });
    if (error) {
      console.warn("Vote failed:", error);
      setState("error");
      return;
    }
    remember(id);
    setCount(data || 0);
    setState("wanted");
    track("clip_wanted", { query: name, count: data || 0 });
  }

  const showCount = count >= SHOW_COUNT_FROM;
  const wanted = state === "wanted";

  return (
    <section className="empty-search">
      <h3>Клипов с «{name}» ещё нет</h3>
      <p>Пусть первым будет твой.{showCount && <><br /><b>Пригодился бы уже {people(count)}.</b></>}</p>
      <button className="empty-search-upload" type="button" onClick={onUpload}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V6" /><path d="m6.5 11.5 5.5-5.5 5.5 5.5" /></svg>
        Добавить свой клип
      </button>
      <button className="empty-search-want" type="button" onClick={want} disabled={state === "sending" || wanted}>
        {wanted ? "✓ Мне бы пригодился" : <u>Мне бы пригодился</u>}
      </button>
      {state === "error" && <span className="empty-search-error" role="alert">Не получилось. Попробуй ещё раз.</span>}
    </section>
  );
}

// 11 людям, 21 человеку, 22 людям
function people(count) {
  return count + (count % 10 === 1 && count % 100 !== 11 ? " человеку" : " людям");
}

let sessionVoter = ""; // used when the browser blocks storage

function voterId() {
  try {
    const saved = localStorage.getItem(VOTER_KEY);
    if (saved) return saved;
  } catch { /* storage is blocked */ }
  if (!sessionVoter) sessionVoter = crypto.randomUUID();
  try { localStorage.setItem(VOTER_KEY, sessionVoter); } catch { /* storage is blocked */ }
  return sessionVoter;
}

function wantedList() {
  try {
    const list = JSON.parse(localStorage.getItem(WANTED_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function remember(id) {
  try { localStorage.setItem(WANTED_KEY, JSON.stringify([...new Set([...wantedList(), id])].slice(-200))); } catch { /* storage is blocked */ }
}
