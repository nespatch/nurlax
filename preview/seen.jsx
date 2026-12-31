// How a search changes for someone who comes back (src/seen.js): two phones with the real library and the real clips.
// Left = this visit, right = the next one. Red = clips that go down. Nothing here touches the "seen" list of the site itself.
import { useRef, useState } from "react";

const KEY = "nurlax-seen";
const START = "m5 f90";
const storeOf = (visit) => "preview-seen-" + visit;
const empty = JSON.stringify({ at: 0, old: {}, now: {} });

// Inside a phone. Called before the library is loaded.
export function prepareVisit(visit) {
  const own = (key) => (key === KEY ? storeOf(visit) : key);
  const { getItem, setItem } = Storage.prototype;
  Storage.prototype.getItem = function get(key) { return getItem.call(this, own(key)); };
  Storage.prototype.setItem = function set(key, value) { return setItem.call(this, own(key), value); };

  const style = document.createElement("style");
  style.textContent = ".clip { transition: background .3s, box-shadow .3s } .clip[data-down] { background: #c4162a; box-shadow: 0 0 0 4px #c4162a; border-radius: 6px }";
  document.head.append(style);
  setInterval(() => {
    const { old, now } = JSON.parse(localStorage.getItem(KEY) || empty);
    const down = visit === "first" ? { ...old, ...now } : old;
    document.querySelectorAll(".clip video[data-clip]").forEach((video) => {
      video.closest(".clip").toggleAttribute("data-down", video.dataset.clip in down);
    });
  }, 300);
}

const button = { padding: "10px 16px", border: 0, borderRadius: 8, background: "#ff1f5a", color: "#fff", font: "600 15px system-ui", cursor: "pointer" };
const phone = { display: "block", width: 375, height: 720, border: 0, borderRadius: 24, background: "#0c0c0d" };

export function SeenPreview() {
  const first = useRef(null);
  const next = useRef(null);
  const [visit, setVisit] = useState(null); // { number, query, count }: the next visit that is shown
  const [run, setRun] = useState(() => { localStorage.setItem(storeOf("first"), empty); return 0; });

  function comeBack() {
    const { old, now } = JSON.parse(localStorage.getItem(storeOf("first")) || empty);
    const seen = { ...old, ...now };
    localStorage.setItem(storeOf("next"), JSON.stringify({ at: Date.now() - 3600000, old: seen, now: {} }));
    const query = first.current.contentDocument.querySelector(".lib-search input")?.value || START;
    setVisit({ number: (visit?.number || 0) + 1, query, count: Object.keys(seen).length });
  }

  function restart() {
    localStorage.setItem(storeOf("first"), empty);
    setVisit(null);
    setRun(run + 1);
  }

  // The seen clips are at the very end, so the pages before them have to load first.
  async function showSeen() {
    const page = next.current.contentDocument;
    for (let i = 0; i < 80 && page.defaultView; i += 1) {
      const clip = page.querySelector(".clip[data-down]");
      if (clip) return clip.scrollIntoView({ behavior: "smooth", block: "center" });
      const list = page.querySelector(".lib");
      list?.scrollTo(0, list.scrollHeight);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return undefined;
  }

  return (
    <div>
      <p style={{ maxWidth: 780, margin: "0 auto 20px", lineHeight: 1.5 }}>
        Полистай клипы слева. Те, что пробыли на экране около секунды, станут <b style={{ color: "#ff5468" }}>красными</b>: они уйдут вниз.
        Потом нажми «Вернуться через час» и посмотри справа, что человек увидит в следующий раз.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 28, justifyContent: "center" }}>
        <section>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: 44, marginBottom: 10 }}>
            <b>Сейчас</b>
            <span style={{ display: "flex", gap: 8 }}>
              <button type="button" style={{ ...button, background: "#44444b" }} onClick={restart}>Сначала</button>
              <button type="button" style={button} onClick={comeBack}>Вернуться через час</button>
            </span>
          </div>
          <iframe key={run} ref={first} title="Сейчас" src={"?case=seen-first&q=" + encodeURIComponent(START)} style={phone} />
        </section>
        <section>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: 44, marginBottom: 10 }}>
            <b>Следующий визит{visit ? `, вниз ушло: ${visit.count}` : ""}</b>
            {visit?.count > 0 && <button type="button" style={button} onClick={showSeen}>Показать их</button>}
          </div>
          {visit
            ? <iframe key={visit.number} ref={next} title="Следующий визит" src={"?case=seen-next&q=" + encodeURIComponent(visit.query)} style={phone} />
            : <div style={{ ...phone, display: "grid", placeItems: "center", color: "#888" }}>Нажми «Вернуться через час»</div>}
        </section>
      </div>
    </div>
  );
}
