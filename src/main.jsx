import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The video editor is switched off for now: the site is only the clip library.
// To bring the editor back, uncomment the App import and render <App /> instead of <Library />.
// import App from "./App.jsx";
import { Library } from "./Library.jsx";
import "./index.css";
import { initAnalytics } from "./analytics.js";

initAnalytics();

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <Library />
  </StrictMode>,
);
