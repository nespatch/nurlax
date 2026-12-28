import { useEffect, useState } from "react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import { supabase } from "./supabase.js";
import { mediaUrl } from "./media.js";
import { track } from "./analytics.js";
import { BottomBar } from "./BottomBar.jsx";
import { SearchBox, TopBar } from "./Library.jsx";
import { Player } from "./Player.jsx";
import { DownloadButton, LIBRARY_ACCOUNT, ShareButton, authorHref } from "./share.jsx";
import { countClip } from "./stats.js";
import { useAccount } from "./useAccount.js";
import { SignInSheet } from "./SignInSheet.jsx";
import { t } from "./i18n.js";

// Watch page for a shared link (/?v=<path>): one player, open to everyone, no sign-in needed.
export function Watch({ path }) {
  const { account } = useAccount();
  const [info, setInfo] = useState(null); // { title, nickname } once loaded
  const [tags, setTags] = useState([]); // hashtags, only for analytics
  const [missing, setMissing] = useState(false);
  const [signIn, setSignIn] = useState(null);
  const [query, setQuery] = useState("");
  const url = mediaUrl(path);
  const authorId = path.split("/")[0];

  useEffect(() => {
    track("clip_viewed", { clip: path, source: "watch" });
    countClip(path, "view");
    if (!supabase) return;
    supabase.rpc("clip_by_path", { clip_path: path }).then(({ data, error }) => {
      if (error) console.warn("clip_by_path failed (was supabase/watch.sql run?):", error.message);
      const row = Array.isArray(data) ? data[0] : null;
      setInfo({ title: row?.title || t("Untitled clip", "Клип без названия"), nickname: row?.nickname || "" });
    });
    supabase.from("videos").select("tags").eq("path", path).maybeSingle().then(({ data, error }) => {
      if (error) console.warn("loading clip tags failed:", error.message);
      setTags(data?.tags || []);
    });
  }, [path]);

  useEffect(() => {
    if (info) document.title = info.title + " · nurlax";
  }, [info]);

  function search(term) {
    const value = term.trim();
    window.location.href = value ? "/?q=" + encodeURIComponent(value) : "/";
  }

  return (
    <div className="lib">
      <TopBar account={account} onSignIn={() => setSignIn("")} onNickname={() => {}}>
        <SearchBox value={query} onChange={setQuery} onSubmit={search} />
      </TopBar>
      <main className="lib-inner watch">
        {missing
          ? <div className="watch-missing">{t("This clip is no longer available.", "Этого клипа больше нет.")}</div>
          : <Player src={url} onMissing={() => setMissing(true)} />}
        <div className="watch-meta">
          <div className="watch-text">
            {info ? (
              <>
                <h1 className="watch-title">{info.title}</h1>
                {info.nickname && (authorId === LIBRARY_ACCOUNT
                  ? <span className="clip-author">{info.nickname}</span>
                  : <a className="clip-author" href={authorHref(authorId)}>{info.nickname}</a>)}
              </>
            ) : (
              <>
                <span className="skeleton-line" style={{ width: "70%", height: 18 }} />
                <span className="skeleton-line short" style={{ width: "30%" }} />
              </>
            )}
          </div>
          {!missing && (
            <div className="watch-actions">
              <ShareButton path={path} title={info?.title || t("Clip", "Клип")} label />
              <DownloadButton path={path} title={info?.title || "clip"} tags={tags} label context={{ source: "watch" }} />
            </div>
          )}
        </div>
        <a className="watch-more" href="/">{t("More clips", "Больше клипов")}</a>
      </main>
      <BottomBar account={account} />
      {signIn !== null && <SignInSheet message={signIn} onClose={() => setSignIn(null)} />}
    </div>
  );
}
