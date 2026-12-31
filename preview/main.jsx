import { createRoot } from "react-dom/client";
import { SeenPreview, prepareVisit } from "./seen.jsx";

const CASES = [
  ["search", "Поиск, нет сети", "?case=search&q=E60"],
  ["feed", "Главная, нет сети", "?case=feed"],
  ["server", "Сбой на сайте", "?case=server&q=E60"],
];
const current = new URLSearchParams(window.location.search).get("case");
const root = createRoot(document.getElementById("root"));

if (current) {
  // One screen: the real library, but every request fails (seen-…: everything works, see seen.jsx).
  if (current.startsWith("seen-")) {
    prepareVisit(current.slice(5));
  } else if (current === "server") {
    window.fetch = async () => new Response(JSON.stringify({ code: "XX000", message: "preview" }), { status: 500, headers: { "Content-Type": "application/json" } });
  } else {
    Object.defineProperty(navigator, "onLine", { get: () => false });
    window.fetch = async () => { throw new TypeError("Failed to fetch"); };
  }
  const { Library } = await import("../src/Library.jsx");
  await import("../src/index.css");
  root.render(<Library />);
} else {
  root.render(
    <div style={{ minHeight: "100vh", boxSizing: "border-box", padding: 24, background: "#26262a", color: "#eee", font: "15px system-ui" }}>
      <style>{"body { margin: 0 }"}</style>
      <h1 style={{ margin: "0 0 10px", textAlign: "center", fontSize: 22 }}>Поиск для вернувшегося человека</h1>
      <SeenPreview />
      <h1 style={{ margin: "48px 0 20px", textAlign: "center", fontSize: 22 }}>Клипы не загрузились</h1>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 28, justifyContent: "center" }}>
        {CASES.map(([id, name, href]) => (
          <figure key={id} style={{ margin: 0 }}>
            <figcaption style={{ marginBottom: 10, textAlign: "center" }}>{name}</figcaption>
            <iframe title={name} src={href} style={{ width: 375, height: 720, border: 0, borderRadius: 24, background: "#0c0c0d" }} />
          </figure>
        ))}
      </div>
    </div>,
  );
}
