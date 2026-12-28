import { countText, t } from "./i18n.js";

// Shown when a search finds nothing, and after the last clip when it finds only a few (results). It speaks to people who have such a clip: the free first place is theirs.
// Demand is not asked for here: every empty search is already logged as search_performed with results: 0.
export function EmptySearch({ search, results = 0, onUpload }) {
  const name = search.replace(/#/g, " ").replace(/\s+/g, " ").trim() || search;

  return (
    <section className="empty-search">
      <h3 className="ph-mask">{results
        ? t(`Only ${countText(results, "clip")} with “${name}” so far`, `Пока всего ${countText(results, "clip")} с «${name}»`)
        : t(`No clips with “${name}” yet`, `Клипов с «${name}» ещё нет`)}</h3>
      <p>{results ? t("The next one could be yours.", "Следующим может быть твой.") : t("Let yours be the first.", "Пусть первым будет твой.")}</p>
      <button className="empty-search-upload" type="button" onClick={onUpload}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        {t("Add your clip", "Добавить свой клип")}
      </button>
    </section>
  );
}
