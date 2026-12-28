import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The video editor is switched off for now: the site is the clip library (and the watch page for shared links).
// To bring the editor back, uncomment the App import and render <App /> instead.
// import App from "./App.jsx";
import { Library } from "./Library.jsx";
import { Watch } from "./Watch.jsx";
import { Author, MyPage } from "./Author.jsx";
import { authorFromUrl, takeFromMark, watchPathFromUrl } from "./share.jsx";
import "./index.css";
import { initAnalytics, isAdVisit, recordAdVisit, setCameFrom, track, trackTimeOnSite } from "./analytics.js";
import { LANG } from "./i18n.js";

document.documentElement.lang = LANG;
initAnalytics();
const fromAd = isAdVisit(); // before the mark is removed from the address
const cameFrom = takeFromMark() || (fromAd ? "tiktok_ad" : "");
if (cameFrom) setCameFrom(cameFrom);
recordAdVisit();
trackTimeOnSite();

const watchPath = watchPathFromUrl();
const authorId = authorFromUrl();
track("site_visited", { page: watchPath ? "watch" : authorId ? "author" : "library" });

createRoot(document.getElementById("root")).render(
  <StrictMode>
    {watchPath ? <Watch path={watchPath} /> : authorId === "me" ? <MyPage /> : authorId ? <Author id={authorId} /> : <Library />}
  </StrictMode>,
);
