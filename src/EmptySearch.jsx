// Shown when a search finds nothing. It speaks to people who have such a clip: the free first place is theirs.
// Demand is not asked for here: every empty search is already logged as search_performed with results: 0.
export function EmptySearch({ search, onUpload }) {
  const name = search.replace(/#/g, " ").replace(/\s+/g, " ").trim() || search;

  return (
    <section className="empty-search">
      <h3>Клипов с «{name}» ещё нет</h3>
      <p>Пусть первым будет твой.</p>
      <button className="empty-search-upload" type="button" onClick={onUpload}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V6" /><path d="m6.5 11.5 5.5-5.5 5.5 5.5" /></svg>
        Добавить свой клип
      </button>
    </section>
  );
}
