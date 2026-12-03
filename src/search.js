function usable(meta) {
  const code = ((meta.License && meta.License.value) || "").toLowerCase();
  const name = ((meta.LicenseShortName && meta.LicenseShortName.value) || "").toLowerCase();
  const blob = code + " " + name;
  if (!blob.trim()) return false;
  if (/noncommercial|non-commercial|-nc\b|noderivatives|no derivatives|-nd\b|fair use|fairuse|all rights reserved/.test(blob)) return false;
  return /cc-zero|cc0|cc-by-sa|cc-by\b|public domain|\bpd\b|pd-|no restrictions/.test(blob);
}

function strip(html) {
  const node = document.createElement("div");
  node.innerHTML = html || "";
  return (node.textContent || "").trim();
}

export async function searchCommons(query) {
  const url = "https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*"
    + "&generator=search&gsrnamespace=6&gsrlimit=24&gsrsearch=" + encodeURIComponent(query)
    + "&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=400";
  const response = await fetch(url);
  const data = await response.json();
  const pages = (data.query && data.query.pages) || {};
  return Object.values(pages).map((page) => {
    const info = page.imageinfo && page.imageinfo[0];
    if (!info || !/^image\/(jpeg|png|webp|gif)$/.test(info.mime || "") || !usable(info.extmetadata || {})) return null;
    const meta = info.extmetadata || {};
    const artist = strip(meta.Artist && meta.Artist.value) || page.title || "Commons";
    const license = (meta.LicenseShortName && meta.LicenseShortName.value) || "";
    return { thumb: info.thumburl || info.url, url: info.url, name: artist, license };
  }).filter(Boolean);
}

export async function searchOpenverse(query) {
  const url = "https://api.openverse.org/v1/images/?page_size=20&category=photograph&license=cc0,pdm,by&q="
    + encodeURIComponent(query);
  const response = await fetch(url);
  const data = await response.json();
  const names = { cc0: "CC0", pdm: "Public domain", by: "CC BY" };
  return (data.results || []).filter((item) => item.thumbnail && item.url && names[item.license]).map((item) => ({
    thumb: item.thumbnail,
    url: item.url,
    name: item.creator || item.title || "Openverse",
    license: names[item.license],
  }));
}
