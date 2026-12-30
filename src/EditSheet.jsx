import { useState } from "react";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";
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

// Title and hashtags of a clip that is already on the site. onSaved gets { name, tags }.
export function EditSheet({ clip, onClose, onSaved }) {
  const [name, setName] = useState(clip.name || "");
  const [hashtags, setHashtags] = useState(clip.tags.map((tag) => "#" + tag).join(" "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const tags = tagsOf(hashtags);

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    if (!tags.length) return setError(t("Add at least one hashtag: clips are found by them.", "Добавь хотя бы один хештег: по ним находят клипы."));
    setBusy(true);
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
      setBusy(false);
    }
  }

  return (
    <div className="trim-sheet" role="presentation">
      <form className="trim-card" role="dialog" aria-modal="true" aria-label={t("Edit clip", "Изменить клип")} onSubmit={save}>
        <header className="trim-top">
          <button className="trim-x" type="button" onClick={onClose} disabled={busy} aria-label={t("Cancel", "Отмена")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
          <h2>{t("Edit clip", "Изменить клип")}</h2>
          <button className={"trim-send" + (tags.length && !busy ? " ready" : "")} type="submit" disabled={busy}>{busy ? t("Saving…", "Сохраняем…") : t("Save", "Сохранить")}</button>
        </header>
        <div className="trim-body">
          <label className="trim-field">
            <span>{t("Title (optional)", "Название (не обязательно)")}</span>
            <input value={name} placeholder="BMW M5 F90" onChange={(event) => setName(event.target.value)} maxLength={80} disabled={busy} />
          </label>
          <label className="trim-field">
            <span>{t("Hashtags", "Хештеги")}</span>
            <input value={hashtags} placeholder="#bmw #m5 #f90" onChange={(event) => setHashtags(event.target.value)} maxLength={300} disabled={busy} autoCapitalize="none" />
          </label>
          {error && <p className="export-error" role="alert">{error}</p>}
        </div>
      </form>
    </div>
  );
}
