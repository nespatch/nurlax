// Shown when a search finds nothing, and after the last clip when it finds only a few (results). It speaks to people who have such a clip: the free first place is theirs.
// Demand is not asked for here: every empty search is already logged as search_performed with results: 0.
function clipsWord(count) {
  const form = new Intl.PluralRules("ru").select(count);
  return form === "one" ? "клип" : form === "few" ? "клипа" : "клипов";
}

export function EmptySearch({ search, results = 0, onUpload }) {
  const name = search.replace(/#/g, " ").replace(/\s+/g, " ").trim() || search;

  return (
    <section className="empty-search">
      <h3>{results ? `Пока всего ${results} ${clipsWord(results)} с «${name}»` : `Клипов с «${name}» ещё нет`}</h3>
      <p>{results ? "Следующим может быть твой." : "Пусть первым будет твой."}</p>
      <button className="empty-search-upload" type="button" onClick={onUpload}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V6" /><path d="m6.5 11.5 5.5-5.5 5.5 5.5" /></svg>
        Добавить свой клип
      </button>
    </section>
  );
}
