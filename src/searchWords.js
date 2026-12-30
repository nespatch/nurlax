// What was typed → the words to search for. People type car names in Russian letters and without spaces:
// "М5ф90" → "m5", "f90"; "бмв" → "bmw". Only BMW, models and body codes are changed, any other word stays as it was typed.
const MAX_WORDS = 8;
const LATIN = { м: "m", ф: "f", е: "e", г: "g", х: "x", и: "i", у: "u", з: "z", д: "d" };
const CYRILLIC = Object.fromEntries(Object.entries(LATIN).map(([ru, en]) => [en, ru]));

// "bmw" | a body code (f90) | a model (m5, x5m, m340i) | a model of three digits (540i)
const CAR = /bmw|[efgu]\d{1,2}(?!\d)|[mxzi]\d{1,3}[imd]?|\d{3}[id]?/g;

// The names a word is made of, or null when anything in it is not a car name.
function carNames(word) {
  const latin = word.replace(/[-_]/g, "").replace(/бмв/g, "bmw").replace(/[а-я]/g, (letter) => LATIN[letter] || letter);
  const names = latin.match(CAR);
  return names && names.join("") === latin ? names : null;
}

// Letters/digits only, so they are safe inside the PostgREST filter. "#bmw" = hashtag only.
export function wordsOf(query) {
  const typed = query.toLowerCase().replace(/[%_]/g, "").match(/#?[\p{L}\p{N}_-]+/gu) || [];
  const words = typed.flatMap((word) => {
    const mark = word.startsWith("#") ? "#" : "";
    return carNames(word.slice(mark.length))?.map((name) => mark + name) || [word];
  });
  return [...new Set(words)].slice(0, MAX_WORDS);
}

// How a word (without "#") may be written in hashtags: a clip can have only "м5" or only "m5".
export function spellings(word) {
  if (!carNames(word)) return [word];
  const russian = word.replace("bmw", "бмв").replace(/[a-z]/g, (letter) => CYRILLIC[letter] || letter);
  return russian === word ? [word] : [word, russian];
}

// The hashtags of a new clip: "#bmw, #M5 #" → ["bmw", "m5"]. The same rule as parseTags in worker/src/index.js.
export function tagsOf(text) {
  return [...new Set(String(text || "").split(/[\s,]+/).map((tag) => tag.replace(/^#+/, "").toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 15);
}
