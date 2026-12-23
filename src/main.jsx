import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The video editor is switched off for now: the site is the clip library (and the watch page for shared links).
// To bring the editor back, uncomment the App import and render <App /> instead.
// import App from "./App.jsx";
import { Library } from "./Library.jsx";
import { Watch } from "./Watch.jsx";
import { takeShareMark, watchPathFromUrl } from "./share.jsx";
import "./index.css";
import { initAnalytics, setCameFrom, track } from "./analytics.js";

initAnalytics();
if (takeShareMark()) setCameFrom("share");

const watchPath = watchPathFromUrl();
track("site_visited", { page: watchPath ? "watch" : "library" });

createRoot(document.getElementById("root")).render(
  <StrictMode>
    {watchPath ? <Watch path={watchPath} /> : <Library />}
  </StrictMode>,
);
