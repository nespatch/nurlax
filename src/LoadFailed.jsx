import { t } from "./i18n.js";

// "network": the request never got an answer (no signal, a dropped connection). "server": the database answered with an error.
export function failureKind(err) {
  if (navigator.onLine === false) return "network";
  const text = String(err?.message || err);
  return !err?.code && /fetch|load failed|network|connection|timed? ?out|abort/i.test(text) ? "network" : "server";
}

// Shown instead of the clips when they could not be loaded. It must never read as "there are no such clips":
// the person should see that the connection is the problem and that the clips may well be here.
export function LoadFailed({ kind, search = "", onRetry }) {
  const network = kind === "network";
  return (
    <section className="empty-search load-failed" role="alert">
      <svg className="load-failed-icon" viewBox="0 0 24 24" aria-hidden="true">
        {network
          ? <path d="M3 3l18 18M8.5 15.5a5 5 0 0 1 7 0M5 12a10 10 0 0 1 5.2-2.8M19 12a10 10 0 0 0-3.6-2.3M2 8.5a15 15 0 0 1 4.3-2.8M22 8.5A15 15 0 0 0 10.5 4.6M12 19h.01" />
          : <path d="M12 4 2.8 20h18.4zM12 10v4.5M12 17.2h.01" />}
      </svg>
      <h3>{network
        ? t("Problem with your internet", "Проблема с твоим интернетом")
        : t("Something broke on our side", "Сбой на нашей стороне")}</h3>
      {network ? (
        <p>
          {search
            ? <>{t("We could not check whether there are clips for ", "Мы не смогли проверить, есть ли клипы по запросу ")}<b className="ph-mask">{t(`“${search}”`, `«${search}»`)}</b>{t(". They may well be here.", ". Возможно, они есть.")}</>
            : t("The clips are here, they just could not load.", "Клипы на месте, просто они не смогли загрузиться.")}
          <br />
          {t("Check your Wi-Fi or mobile data and try again.", "Проверь Wi-Fi или мобильную сеть и попробуй ещё раз.")}
        </p>
      ) : (
        <p>{t("Your internet is fine. Try again in a minute.", "С твоим интернетом всё в порядке. Попробуй ещё раз через минуту.")}</p>
      )}
      <button className="empty-search-upload" type="button" onClick={onRetry}>{t("Try again", "Попробовать снова")}</button>
    </section>
  );
}
