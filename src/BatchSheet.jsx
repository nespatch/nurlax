import { useEffect, useRef, useState } from "react";
import { MAX_CLIP_SECONDS, stamp } from "./TrimSheet.jsx";
import { tagsOf } from "./searchWords.js";
import { countText, t } from "./i18n.js";

export const MAX_FILES = 20;

// Text for the button and the bar while clips are on their way. progress: { stage: "prepare" | "upload", index, total }
export function progressText({ stage, index, total }) {
  const part = total > 1 ? ` ${index + 1} ${t("of", "из")} ${total}` : "";
  return (stage === "prepare" ? t("Preparing", "Готовим") : t("Uploading", "Загружаем")) + part + "…";
}

function ProgressBar({ stage, index, total }) {
  const share = (index + (stage === "upload" ? 1 : 0) * 0.5) / total;
  return <div className="batch-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}><span style={{ width: Math.max(4, share * 100) + "%" }} /></div>;
}

// Several videos at once: one title and one set of hashtags for all, no trimming (long ones keep their first seconds).
// items: [{ file, url, duration }]
export function BatchSheet({ items, initialHashtags = "", onRemove, onClose, onSend }) {
  const [name, setName] = useState("");
  const [hashtags, setHashtags] = useState(initialHashtags);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");
  const busy = progress !== null;
  const ready = name.trim() && tagsOf(hashtags).length > 0 && !busy;
  const long = items.some((item) => item.duration > MAX_CLIP_SECONDS);

  async function send() {
    if (!name.trim()) return setError(t("Name the clips.", "Назови клипы."));
    if (!tagsOf(hashtags).length) return setError(t("Add hashtags for the clips.", "Добавь хештеги."));
    setError("");
    setProgress({ stage: "prepare", index: 0, total: items.length });
    try {
      await onSend({
        parts: items.map(({ file, duration }) => ({ file, start: 0, end: Math.min(duration, MAX_CLIP_SECONDS) })),
        name: name.trim(),
        hashtags: hashtags.trim(),
        onProgress: setProgress,
      });
    } catch (err) {
      setError(err.message || t("The clips could not be uploaded.", "Не удалось загрузить клипы."));
    }
    setProgress(null);
  }

  return (
    <div className="trim-sheet" role="presentation">
      <div className="trim-card" role="dialog" aria-modal="true" aria-label={t("New clips", "Новые клипы")}>
        <header className="trim-top">
          <button className="trim-x" type="button" onClick={onClose} disabled={busy} aria-label={t("Cancel", "Отмена")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
          <h2>{countText(items.length, "clip")}</h2>
          <button className={"trim-send" + (ready ? " ready" : "")} type="button" onClick={send} disabled={busy}>{t("Upload", "Загрузить")}</button>
        </header>
        <div className="trim-body">
          {busy && <div className="batch-progress" role="status"><p>{progressText(progress)}</p><ProgressBar {...progress} /></div>}
          <div className="batch-grid">
            {items.map((item) => (
              <div className="batch-item" key={item.url}>
                <video src={item.url + "#t=0.001"} muted playsInline webkit-playsinline="true" preload="metadata" />
                <span>{stamp(Math.min(item.duration, MAX_CLIP_SECONDS))}</span>
                {!busy && (
                  <button type="button" onClick={() => onRemove(item)} aria-label={t("Remove", "Убрать")}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>
                  </button>
                )}
              </div>
            ))}
          </div>
          {long && <p className="trim-hint">{t(`Videos longer than ${MAX_CLIP_SECONDS} seconds keep their first ${MAX_CLIP_SECONDS}. To choose the moment, upload such a video on its own.`, `От видео длиннее ${MAX_CLIP_SECONDS} секунд останутся первые ${MAX_CLIP_SECONDS}. Чтобы выбрать момент, загрузи такое видео отдельно.`)}</p>}
          <label className="trim-field">
            <span>{t("Title for all", "Название для всех")}</span>
            <input value={name} placeholder="BMW M5 F90" onChange={(event) => setName(event.target.value)} maxLength={80} disabled={busy} enterKeyHint="next" />
          </label>
          <label className="trim-field">
            <span>{t("Hashtags for all", "Хештеги для всех")}</span>
            <input value={hashtags} placeholder="#bmw #m5 #f90" onChange={(event) => setHashtags(event.target.value)} maxLength={120} disabled={busy} enterKeyHint="done" autoCapitalize="none" />
          </label>
          {error && <p className="export-error" role="alert">{error}</p>}
          <p className="trim-rights">{t("By uploading, you confirm you own the rights to these clips and allow anyone on nurlax to use them in their videos.", "Загружая клипы, ты подтверждаешь, что у тебя есть права на них, и разрешаешь всем на nurlax использовать их в своих видео.")}</p>
        </div>
      </div>
    </div>
  );
}

// Back from Google: the clips prepared before sign-in go up by themselves.
// Not signed in after all (closed Google's page): the clips are still here, with a button to try again.
export function ResumeSheet({ pending, signedIn, onSend, onSignIn, onClose }) {
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");

  const sending = useRef(false);

  async function send() {
    if (sending.current) return;
    sending.current = true;
    setError("");
    setProgress({ stage: "upload", index: 0, total: pending.clips.length });
    try {
      await onSend(pending, setProgress);
    } catch (err) {
      setError(err.message || t("The clips could not be uploaded.", "Не удалось загрузить клипы."));
      setProgress(null);
    }
    sending.current = false;
  }

  useEffect(() => { if (signedIn) send(); }, [signedIn]);

  const count = countText(pending.clips.length, "clip");
  return (
    <div className="signin-shade" role="presentation">
      <div className="signin-card" role="dialog" aria-modal="true" aria-labelledby="resume-title">
        <h2 id="resume-title">{progress ? progressText(progress) : error ? t("Upload stopped", "Загрузка прервалась") : t("Your upload is waiting", "Загрузка ждёт тебя")}</h2>
        {progress
          ? <><p>{t("Do not close the page.", "Не закрывай страницу.")}</p><ProgressBar {...progress} /></>
          : <p>{error || t(`${count} ready. Sign in to finish.`, `Готово: ${count}. Осталось войти.`)}</p>}
        {!progress && (
          <>
            <button className="signin-google" type="button" onClick={signedIn ? send : onSignIn}>{signedIn ? t("Try again", "Попробовать ещё раз") : t("Sign in and upload", "Войти и загрузить")}</button>
            <button className="signin-later" type="button" onClick={onClose}>{t("Do not upload", "Не загружать")}</button>
          </>
        )}
      </div>
    </div>
  );
}
