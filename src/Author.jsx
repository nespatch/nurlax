import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";
import { Avatar } from "./AccountMenu.jsx";
import { EditSheet } from "./EditSheet.jsx";
import { BottomBar } from "./BottomBar.jsx";
import { ClipCard, PAGE, SearchBox, TopBar, clipFrom, fetchByPaths, fetchClips } from "./Library.jsx";
import { SITE_URL, StatIcon, authorHref } from "./share.jsx";
import { SignInSheet, useGoogleSignIn } from "./SignInSheet.jsx";
import { authorStats, clipStats, popularPaths } from "./stats.js";
import { useAccount } from "./useAccount.js";
import { useUpload } from "./useUpload.jsx";
import { countText, formatNumber, t } from "./i18n.js";

// /?u=me: the Profile tab. Signed in: the person's own page (sign-in returns here too).
// Signed out: shows what a profile has, with the sign-in button.
export function MyPage() {
  const { account, ready } = useAccount();
  useEffect(() => {
    if (ready && account) window.history.replaceState(null, "", authorHref(account.id));
  }, [account, ready]);
  if (!ready) return <div className="lib" />;
  return account ? <Author id={account.id} /> : <GuestPage />;
}

function GuestPage() {
  const { busy, error, continueWithGoogle, browserHint } = useGoogleSignIn({ returnTo: window.location.origin + "/?u=me" });
  const [query, setQuery] = useState("");

  return (
    <div className="lib">
      <TopBar account={null} onSignIn={continueWithGoogle}>
        <SearchBox value={query} onChange={setQuery} onSubmit={searchLibrary} />
      </TopBar>
      <main className="lib-inner lib-main">
        <div className="author-head">
          <span className="guest-avatar">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8" /><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" /></svg>
          </span>
          <div className="author-text">
            <h1>{t("Your profile", "Твой профиль")}</h1>
            <span>{t("You are not signed in", "Ты не в аккаунте")}</span>
          </div>
        </div>
        <dl className="author-stats">
          <div><dt><StatIcon kind="view" />{t("Views", "Просмотры")}</dt><dd>0</dd></div>
          <div><dt><StatIcon kind="download" />{t("Downloads", "Скачивания")}</dt><dd>0</dd></div>
        </dl>
        <div className="guest-sign-in">
          <p>{t("Sign in to add clips and see how many views and downloads they get.", "Войди, чтобы добавлять клипы и видеть, сколько у них просмотров и скачиваний.")}</p>
          {error && <p className="export-error" role="alert">{error}</p>}
          <button type="button" onClick={continueWithGoogle} disabled={busy || !supabase}>{t("Continue with Google", "Войти через Google")}</button>
        </div>
      </main>
      <BottomBar account={null} active="profile" />
      {browserHint}
    </div>
  );
}

function searchLibrary(term) {
  const value = term.trim();
  window.location.href = value ? "/?q=" + encodeURIComponent(value) : "/";
}

const SORTS = [["new", t("New", "Новые")], ["views", t("Views", "Просмотры")], ["downloads", t("Downloads", "Скачивания")]];

// Author page (/?u=<user id>): who it is, total views and downloads, and all their clips.
export function Author({ id }) {
  const { account, ready } = useAccount();
  const [author, setAuthor] = useState(undefined); // undefined = loading, null = no such author
  const [totals, setTotals] = useState(null);
  const [clips, setClips] = useState([]);
  const [stats, setStats] = useState({});
  const [count, setCount] = useState(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [signIn, setSignIn] = useState(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(null); // the clip whose title and hashtags are open
  const [copied, setCopied] = useState(false);
  const [sort, setSort] = useState("new"); // the order of the clips on screen
  const [picked, setPicked] = useState("new"); // the pressed button: ahead of sort while clips load
  const [note, setNote] = useState(""); // where a failed load is reported: "sort" | "more"
  const place = useRef({ popular: null, at: 0, from: 0 }); // where the next page starts
  const latest = useRef(0);
  const timer = useRef(0);

  useEffect(() => {
    if (!supabase) return setFailed(true);
    supabase.from("profiles").select("nickname, avatar_url").eq("id", id).maybeSingle().then(({ data, error }) => {
      if (error) setFailed(true);
      else setAuthor(data);
    });
    authorStats(id).then(setTotals).catch((err) => console.warn("author_stats failed (was supabase/clip_stats.sql run?):", err.message));
    load(true);
    return () => clearTimeout(timer.current);
  }, [id]);

  useEffect(() => {
    if (author) document.title = author.nickname + " · nurlax";
  }, [author]);

  // One page in the chosen order. By views or downloads: first the clips that have any, then the rest, newest first.
  // The new order replaces the clips on screen only when it has arrived.
  async function load(first, order = sort) {
    const run = ++latest.current;
    if (first) place.current = { popular: null, at: 0, from: 0 };
    const next = { ...place.current };
    setLoading(true);
    setNote("");
    try {
      const seen = new Set(first ? [] : clips.map((clip) => clip.path));
      const fresh = [];
      const add = (found) => found.forEach((clip) => {
        if (seen.has(clip.path)) return;
        seen.add(clip.path);
        fresh.push(clip);
      });
      let left = true;
      if (!next.popular) next.popular = order === "new" ? [] : await popularPaths(id, order);
      while (left && fresh.length < PAGE) {
        if (next.at < next.popular.length) {
          add(await fetchByPaths(next.popular.slice(next.at, next.at + PAGE)));
          next.at += PAGE;
        } else {
          const page = await fetchClips([], next.from, undefined, id);
          add(page.clips);
          next.from += PAGE;
          left = page.more;
          if (page.count != null && run === latest.current) setCount(page.count);
        }
      }
      if (run !== latest.current) return; // another order was chosen meanwhile
      place.current = next;
      setSort(order);
      setClips((current) => (first ? fresh : [...current, ...fresh]));
      setMore(left);
      // The numbers under the clips are extra: without them the page still works.
      const paths = fresh.map((clip) => clip.path);
      for (let at = 0; at < paths.length; at += PAGE) {
        clipStats(paths.slice(at, at + PAGE))
          .then((found) => setStats((current) => ({ ...current, ...found })))
          .catch((err) => console.warn("Loading clip stats failed:", err.message));
      }
    } catch (err) {
      if (run !== latest.current) return;
      console.warn("Loading the author's clips failed:", err);
      if (first && !clips.length) setFailed(true);
      else setNote(first ? "sort" : "more");
      setPicked(sort);
    } finally {
      if (run === latest.current) setLoading(false);
    }
  }

  function changeSort(order) {
    if (order === picked) return;
    setPicked(order);
    track("author_sorted", { author: id, own: account?.id === id, sort: order });
    load(true, order);
  }

  async function copyLink() {
    const url = SITE_URL + authorHref(id);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt(t("Copy the link", "Скопируй ссылку"), url);
    }
    track("author_link_copied", { author: id, own: account?.id === id });
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }

  const { startUpload, uploadSheets } = useUpload({
    account,
    ready,
    onUploaded: ({ path, name, tags }) => {
      setCount((number) => (number == null ? number : number + 1));
      setClips((current) => [clipFrom(path, name, account.id, tags), ...current.filter((clip) => clip.path !== path)]);
    },
  });

  // Visitors see only numbers above zero; the author sees everything.
  const own = account?.id === id;
  const boxes = totals ? [["view", t("Views", "Просмотры"), totals.views], ["download", t("Downloads", "Скачивания"), totals.downloads]].filter(([, , number]) => own || number > 0) : [];
  const noteText = <p className="author-error" role="alert">{t("The clips did not load. Check your internet and try again.", "Клипы не загрузились. Проверь интернет и попробуй ещё раз.")}</p>;
  const message = failed ? t("This page could not be loaded. Try again.", "Страница не загрузилась. Попробуй ещё раз.") : author === null ? t("There is no such author.", "Такого автора нет.") : "";

  return (
    <div className={"lib" + (own ? " own-page" : "")}>
      <TopBar account={account} onSignIn={() => setSignIn("")} onNickname={(userId, nickname) => { if (userId === id) setAuthor((current) => ({ ...current, nickname })); }}>
        <SearchBox value={query} onChange={setQuery} onSubmit={searchLibrary} />
      </TopBar>
      <main className="lib-inner lib-main">
        {message ? <p className="lib-none">{message}</p> : author && (
          <>
            <div className="author-head">
              <Avatar picture={author.avatar_url} name={author.nickname} size={72} />
              <div className="author-text">
                <h1>{author.nickname}</h1>
                {count != null && <span>{countText(count, "clip")}</span>}
              </div>
              <button className="pill" type="button" onClick={copyLink}>{copied ? t("Copied", "Скопировано") : t("Copy link", "Ссылка")}</button>
            </div>
            {boxes.length > 0 && (
              <dl className="author-stats">
                {boxes.map(([kind, label, number]) => <div key={kind}><dt><StatIcon kind={kind} />{label}</dt><dd>{formatNumber(number)}</dd></div>)}
              </dl>
            )}
            {own && (
              <button className="author-upload" type="button" onClick={() => startUpload("profile")}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                {t("Upload your own", "Загрузить своё")}
              </button>
            )}
            {!loading && clips.length === 0 && <p className="lib-none">{t("No clips yet.", "Клипов пока нет.")}</p>}
            {count > 1 && (
              <div className="author-sort" role="group" aria-label={t("Order of clips", "Порядок клипов")}>
                {SORTS.map(([order, label]) => <button key={order} type="button" aria-pressed={picked === order} onClick={() => changeSort(order)}>{label}</button>)}
              </div>
            )}
            {note === "sort" && noteText}
            <div className="lib-grid">
              {clips.map((clip) => (
                <ClipCard key={clip.path} clip={clip} stats={stats[clip.path]} zeros={own} showAuthor={false} context="author" onEdit={own ? () => setEditing(clip) : undefined} onTag={(tag) => searchLibrary("#" + tag)} />
              ))}
            </div>
            {note === "more" && noteText}
            {more && <button className="author-more" type="button" disabled={loading} onClick={() => load(false)}>{loading ? t("Loading…", "Загрузка…") : t("More clips", "Ещё клипы")}</button>}
          </>
        )}
      </main>
      <BottomBar account={account} active={own ? "profile" : ""} />
      {uploadSheets}
      {editing && (
        <EditSheet
          clip={editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setClips((current) => current.map((clip) => (clip.path === editing.path ? { ...clip, ...saved } : clip)));
            setEditing(null);
          }}
          onDeleted={() => {
            setClips((current) => current.filter((clip) => clip.path !== editing.path));
            setCount((number) => (number == null ? number : Math.max(0, number - 1)));
            place.current.from = Math.max(0, place.current.from - 1); // the list got shorter: the next page must not skip a clip
            setEditing(null);
          }}
        />
      )}
      {signIn !== null && <SignInSheet message={signIn} onClose={() => setSignIn(null)} />}
    </div>
  );
}
