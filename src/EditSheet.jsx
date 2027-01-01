import { useState } from "react";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";
import { removeMedia } from "./media.js";
import { failureKind } from "./LoadFailed.jsx";
import { tagsOf } from "./searchWords.js";
import { t } from "./i18n.js";

// Saves the title and hashtags of the person's own clip (supabase/edit_clips.sql) and returns what the database has kept.
export async function saveClip(path, { title, tags }) {
  const { data, error } = await supabase.from("videos").update({ title, tags }).eq("path", path).select("title, tags");
  if (error) throw error;
  if (!data.length) throw new Error("No clip was changed");
  if (data[0].title !== title || data[0].tags.join(" ") !== tags.join(" ")) throw new Error("The database kept something else");
  return data[0];
}

// Deletes the person's own clip for good (supabase/delete_clips.sql). The row goes first: without it the clip is nowhere on the site,
// while a row without its file would be a broken clip.
async function deleteClip(path) {
  const { data, error } = await supabase.from("videos").delete().eq("path", path).select("path");
  if (error) throw error;
  if (!data.length) throw new Error("No clip was deleted");
  try {
    await removeMedia(path).catch(() => removeMedia(path)); // one more try
  } catch (err) {
    console.warn("The clip is deleted, but its file stayed in the storage:", path, err.message);
    track("clip_file_left", { clip: path });
  }
}

// Title and hashtags of a clip that is already on the site, and deleting it. onSaved gets { name, tags }; onDeleted: the clip is gone.
export function EditSheet({ clip, onClose, onSaved, onDeleted }) {
  const [name, setName] = useState(clip.name || "");
  const [hashtags, setHashtags] = useState(clip.tags.map((tag) => "#" + tag).join(" "));
  const [busy, setBusy] = useState(""); // "save" | "delete"
  const [asking, setAsking] = useState(false); // "Delete for good?" is open
  const [error, setError] = useState("");
  const tags = tagsOf(hashtags);

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    if (!tags.length) return setError(t("Add at least one hashtag: clips are found by them.", "Добавь хотя бы один хештег: по ним находят клипы."));
    setBusy("save");
    setError("");
    try {
      const saved = await saveClip(clip.path, { title: name.trim(), tags });
      track("clip_edited", { clip: clip.path, tags: tags.length });
      onSaved({ name: saved.title, tags: saved.tags });
    } catch (err) {
      console.warn("Saving the clip failed (was supabase/edit_clips.sql run?):", err.message);
      setError(failureKind(err) === "network"
        ? t("The changes were not saved. Check your internet and try again.", "Изменения не сохранились. Проверь интернет и попробуй ещё раз.")
        : t("The changes were not saved: the problem is on our side.", "Изменения не сохранились: сбой на нашей стороне."));
      setBusy("");
    }
  }

  async function remove() {
    if (busy) return;
    setBusy("delete");
    setError("");
    try {
      await deleteClip(clip.path);
      track("clip_deleted", { clip: clip.path });
      onDeleted();
    } catch (err) {
      console.warn("Deleting the clip failed (was supabase/delete_clips.sql run?):", err.message);
      setError(failureKind(err) === "network"
        ? t("The clip was not deleted. Check your internet and try again.", "Клип не удалён. Проверь интернет и попробуй ещё раз.")
        : t("The clip was not deleted: the problem is on our side.", "Клип не удалён: сбой на нашей стороне."));
      setBusy("");
    }
  }

  return (
    <div className="trim-sheet" role="presentation">
      <form className="trim-card" role="dialog" aria-modal="true" aria-label={t("Edit clip", "Изменить клип")} onSubmit={save}>
        <header className="trim-top">
          <button className="trim-x" type="button" onClick={onClose} disabled={Boolean(busy)} aria-label={t("Cancel", "Отмена")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
          <h2>{t("Edit clip", "Изменить клип")}</h2>
          <button className={"trim-send" + (tags.length && !busy ? " ready" : "")} type="submit" disabled={Boolean(busy)}>{busy === "save" ? t("Saving…", "Сохраняем…") : t("Save", "Сохранить")}</button>
        </header>
        <div className="trim-body">
          <label className="trim-field">
            <span>{t("Title (optional)", "Название (не обязательно)")}</span>
            <input value={name} placeholder="BMW M5 F90" onChange={(event) => setName(event.target.value)} maxLength={80} disabled={Boolean(busy)} />
          </label>
          <label className="trim-field">
            <span>{t("Hashtags", "Хештеги")}</span>
            <input value={hashtags} placeholder="#bmw #m5 #f90" onChange={(event) => setHashtags(event.target.value)} maxLength={300} disabled={Boolean(busy)} autoCapitalize="none" />
          </label>
          {error && <p className="export-error" role="alert">{error}</p>}
          {asking ? (
            <div className="clip-delete-ask" role="group" aria-label={t("Delete clip", "Удалить клип")}>
              <p>{t("Delete this clip for good? It cannot be restored.", "Удалить клип навсегда? Вернуть его будет нельзя.")}</p>
              <button type="button" onClick={() => setAsking(false)} disabled={Boolean(busy)}>{t("Keep", "Оставить")}</button>
              <button className="danger" type="button" onClick={remove} disabled={Boolean(busy)}>{busy === "delete" ? t("Deleting…", "Удаляем…") : t("Delete", "Удалить")}</button>
            </div>
          ) : (
            <button className="clip-delete" type="button" onClick={() => setAsking(true)} disabled={Boolean(busy)}>{t("Delete clip", "Удалить клип")}</button>
          )}
        </div>
      </form>
    </div>
  );
}
