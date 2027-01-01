import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase.js";
import { removeMedia, uploadMedia } from "./media.js";
import { track } from "./analytics.js";
import { MAX_CLIP_SECONDS, TrimSheet, measureVideo } from "./TrimSheet.jsx";
import { /* extractAudio, */ ingestClip, searchApiEnabled } from "./searchApi.js";
import { BatchSheet, MAX_FILES, ResumeSheet } from "./BatchSheet.jsx";
import { dropPending, savePending, takePending } from "./pendingUpload.js";
import { tagsOf } from "./searchWords.js";
import { SignInSheet } from "./SignInSheet.jsx";
import { saveClip } from "./EditSheet.jsx";
import { IN_APP, useMoveToBrowser } from "./share.jsx";
import { countText, t } from "./i18n.js";

let resumeChecked = false; // waiting clips are looked for once per page load

// The video cutter is half of the site's code and only uploads need it, so it is loaded when "Add clip" is pressed.
const loadTrimmer = () => import("./trim.js");

async function trimmer() {
  try {
    return await loadTrimmer();
  } catch {
    throw new Error(t("The video cutter did not load. Check your internet, reload the page and try again.", "Обрезка видео не загрузилась. Проверь интернет, обнови страницу и попробуй ещё раз."));
  }
}

// Adding clips, for the library and the person's own page: startUpload() opens the file picker,
// uploadSheets (all the windows of an upload) has to be on the page.
// resume: this page picks up the clips that waited for sign-in. onUploaded({ path, name, tags }): called for every clip.
export function useUpload({ account, ready, resume = false, onUploaded }) {
  const [draft, setDraft] = useState(null); // { items: [{ file, url, duration }], batch, hashtags }
  const [askSignIn, setAskSignIn] = useState(false);
  const pickRef = useRef(null);
  const preparedRef = useRef(new Map()); // file -> { start, end, clip }: already cut in this window
  const [pending, setPending] = useState(null); // clips that waited for sign-in
  const [notice, setNotice] = useState("");
  const draftTagsRef = useRef(""); // hashtags to start the next upload with
  const { moveToBrowser, browserHint } = useMoveToBrowser("upload");

  function startUpload(source = "button", hashtags = "") {
    track("upload_clicked", { signed_in: Boolean(account), source });
    // Google does not let people in there, and Safari or Chrome would not see clips prepared in this browser: move first.
    if (IN_APP && ready && !account) return moveToBrowser();
    draftTagsRef.current = hashtags;
    loadTrimmer().catch(() => {}); // ready by the time a video is picked
    pickRef.current?.click();
  }

  // One video opens the trimming window, several open the common one. Signing in comes later, when the clips are ready.
  async function onPick(event) {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!files.length) return;
    const items = [];
    let problem = "";
    for (const file of files.slice(0, MAX_FILES)) {
      try {
        items.push({ file, ...(await measureVideo(file)) });
      } catch (err) {
        problem = err.message;
      }
    }
    const lost = Math.min(files.length, MAX_FILES) - items.length;
    if (!items.length) return setNotice(problem);
    if (files.length > MAX_FILES) setNotice(t(`Up to ${MAX_FILES} videos at a time: the first ${MAX_FILES} were taken.`, `За раз можно до ${MAX_FILES} видео: взяли первые ${MAX_FILES}.`));
    else if (lost) setNotice(t(`Videos that could not be opened: ${lost}.`, `Не удалось открыть видео: ${lost}.`));
    preparedRef.current = new Map();
    setDraft({ items, batch: items.length > 1, hashtags: draftTagsRef.current });
    track("upload_started", {
      files: items.length,
      seconds: Math.round(items.reduce((sum, item) => sum + item.duration, 0)),
      mb: Math.round(items.reduce((sum, item) => sum + item.file.size, 0) / 1e5) / 10,
      signed_in: Boolean(account),
    });
  }

  function closeDraft() {
    draft?.items.forEach((item) => URL.revokeObjectURL(item.url));
    preparedRef.current = new Map();
    setDraft(null);
  }

  function removeFromDraft(item) {
    if (draft.items.length === 1) return closeDraft();
    URL.revokeObjectURL(item.url);
    setDraft({ ...draft, items: draft.items.filter((other) => other !== item) });
  }

  // Cuts the clips, then uploads them; signed out: keeps them in the browser and asks to sign in.
  // parts: [{ file, start, end }]
  async function submit({ parts, name, hashtags, onProgress }) {
    const clips = [];
    for (const [index, { file, start, end }] of parts.entries()) {
      onProgress?.({ stage: "prepare", index, total: parts.length });
      // A second try does not cut again, and does not send again what has already gone up.
      const ready = preparedRef.current.get(file);
      const same = ready && ready.start === start && ready.end === end;
      const last = Math.min(end, start + MAX_CLIP_SECONDS);
      const clip = same ? ready.clip : { blob: await (await trimmer()).trimVideo(file, start, last), seconds: last - start };
      preparedRef.current.set(file, { start, end, clip });
      clips.push(clip);
    }
    if (account) {
      await sendClips({ clips, name, hashtags }, onProgress);
      closeDraft();
      return;
    }
    try {
      await savePending({ clips, name, hashtags });
    } catch (err) {
      console.warn("Keeping the clips for after sign-in failed:", err);
      throw new Error(t("This browser cannot keep the clips while you sign in. Sign in first, then add them again.", "Браузер не смог сохранить клипы на время входа. Сначала войди, потом добавь их снова."));
    }
    track("upload_sign_in_asked", { clips: clips.length });
    setAskSignIn(true);
  }

  function closeSignIn() {
    dropPending();
    setAskSignIn(false);
  }

  async function sendClips({ clips, name, hashtags }, onProgress) {
    if (!supabase || !account) throw new Error(t("Sign in before uploading.", "Войди, чтобы загрузить клип."));
    for (const [index, clip] of clips.entries()) {
      if (clip.sent) continue;
      onProgress?.({ stage: "upload", index, total: clips.length });
      await sendClip(clip, name, hashtags);
      clip.sent = true;
    }
  }

  async function sendClip({ blob, seconds }, name, hashtags) {
    const safe = name.replace(/[^\w\-]+/g, " ").trim().slice(0, 60) || "clip";
    const path = account.id + "/" + Date.now() + "-" + safe + ".mp4";
    const tagList = tagsOf(hashtags);
    await uploadMedia(path, blob);
    if (searchApiEnabled) {
      // The Worker transcribes, embeds and inserts the row.
      // Transcription of uploads is switched off for now (see worker /ingest).
      // const audio = await extractAudio(blob);
      const audio = null;
      let kept;
      try {
        // The Worker wants a title; a clip without one gets it removed right after.
        kept = await ingestClip({ path, title: name || "clip", tags: hashtags, audio });
      } catch (err) {
        await removeMedia(path).catch(() => {});
        throw err;
      }
      const sameTags = (kept.tags || []).join(" ") === tagList.join(" ");
      if (!sameTags || kept.title !== name) {
        try {
          await saveClip(path, { title: name, tags: tagList });
        } catch (err) {
          console.warn("Correcting the clip failed (was supabase/edit_clips.sql run?):", err.message);
          if (!sameTags) setNotice(t("The clip is uploaded, but its hashtags were not saved. Add them in your profile.", "Клип загружен, но хештеги не сохранились. Добавь их в профиле."));
        }
      }
    } else {
      const { error: rowError } = await supabase.from("videos").insert({ user_id: account.id, title: name, path, tags: tagList });
      if (rowError) throw new Error(rowError.message);
    }
    track("clip_uploaded", { clip: path, seconds: Math.round(seconds * 10) / 10, tags: tagList.length });
    onUploaded({ path, name, tags: tagList });
  }

  // Back from Google sign-in: pick up the clips that were waiting for it.
  useEffect(() => {
    if (!resume || !ready || !supabase || resumeChecked) return;
    resumeChecked = true;
    takePending().then((found) => {
      if (!found) return;
      track("upload_resumed", { clips: found.clips.length, signed_in: Boolean(account) });
      setPending(found);
    }).catch((err) => console.warn("Reading the waiting clips failed:", err));
  }, [ready, account]);

  async function resumeSignIn() {
    try {
      await savePending(pending);
      const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin + "/" } });
      if (error) throw error;
    } catch (err) {
      setNotice(err.message);
    }
  }

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const uploadSheets = (
    <>
      <input ref={pickRef} type="file" accept="video/*" multiple hidden onChange={onPick} />
      {draft && !draft.batch && (
        <TrimSheet file={draft.items[0].file} url={draft.items[0].url} duration={draft.items[0].duration} initialHashtags={draft.hashtags} onClose={closeDraft} onSend={submit} />
      )}
      {draft?.batch && <BatchSheet items={draft.items} initialHashtags={draft.hashtags} onRemove={removeFromDraft} onClose={closeDraft} onSend={submit} />}
      {pending && (
        <ResumeSheet
          pending={pending}
          signedIn={Boolean(account)}
          onSend={async (waiting, onProgress) => {
            await sendClips(waiting, onProgress);
            setPending(null);
            setNotice(t("Uploaded: ", "Загружено: ") + countText(waiting.clips.length, "clip"));
          }}
          onSignIn={resumeSignIn}
          onClose={() => setPending(null)}
        />
      )}
      {notice && <p className="lib-notice" role="status">{notice}</p>}
      {askSignIn && <SignInSheet upload returnTo={window.location.origin + "/"} onClose={closeSignIn} />}
      {browserHint}
    </>
  );

  return { startUpload, uploadSheets };
}
