import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The video editor is switched off for now: the site is the clip library (and the watch page for shared links).
// To bring the editor back, uncomment the App import and render <App /> instead.
// import App from "./App.jsx";
import { Library } from "./Library.jsx";
import { Watch } from "./Watch.jsx";
import { Author, MyPage } from "./Author.jsx";
import { authorFromUrl, takeShareMark, watchPathFromUrl } from "./share.jsx";
import "./index.css";
import { initAnalytics, setCameFrom, track } from "./analytics.js";

initAnalytics();
if (takeShareMark()) setCameFrom("share");

const watchPath = watchPathFromUrl();
const authorId = authorFromUrl();
track("site_visited", { page: watchPath ? "watch" : authorId ? "author" : "library" });

createRoot(document.getElementById("root")).render(
  <StrictMode>
    {watchPath ? <Watch path={watchPath} /> : authorId === "me" ? <MyPage /> : authorId ? <Author id={authorId} /> : <Library />}
  </StrictMode>,
);
