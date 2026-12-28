// The site speaks Russian or English: whichever comes first in the browser's list of languages, English when neither is there.
// (A Kazakh or Ukrainian browser with Russian second in the list gets Russian.)
const preferred = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language || ""];

export const LANG = preferred.map((tag) => String(tag).toLowerCase().split("-")[0]).find((code) => code === "ru" || code === "en") || "en";

// Both texts stand next to each other in the code: t("Sign in", "Войти").
export function t(en, ru) {
  return LANG === "ru" ? ru : en;
}

const WORDS = {
  clip: { en: ["clip", "clips"], ru: ["клип", "клипа", "клипов"] },
  view: { en: ["view", "views"], ru: ["просмотр", "просмотра", "просмотров"] },
  download: { en: ["download", "downloads"], ru: ["скачивание", "скачивания", "скачиваний"] },
};
const rules = new Intl.PluralRules(LANG);

export function formatNumber(number) {
  return Number(number).toLocaleString(LANG === "ru" ? "ru-RU" : "en-US");
}

// "1 clip", "5 clips"; "1 клип", "2 клипа", "5 клипов". word: "clip" | "view" | "download".
export function countText(number, word) {
  const form = rules.select(Number(number));
  const forms = WORDS[word][LANG];
  const index = LANG === "en" ? (form === "one" ? 0 : 1) : form === "one" ? 0 : form === "few" ? 1 : 2;
  return formatNumber(number) + " " + forms[index];
}
