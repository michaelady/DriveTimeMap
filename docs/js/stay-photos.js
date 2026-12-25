/**
 * Resolve real listing photos from OpenStreetMap, Wikidata, and Wikimedia Commons.
 * No paid photo API is called. A listing without a real photo stays unlabeled as a photo.
 */

const WIKIDATA_API = "https://www.wikidata.org/w/api.php";
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const BATCH = 40;

function isDirectImageUrl(value) {
  const raw = String(value || "").trim();
  if (!/^https:\/\//i.test(raw)) {
    return false;
  }
  if (/photos\.app\.goo\.gl|google\.[^/]+\/maps|booking\.com|airbnb\./i.test(raw)) {
    return false;
  }
  return /\.(jpe?g|png|webp|gif)(\?|$)/i.test(raw) || /upload\.wikimedia\.org|commons\.wikimedia\.org/i.test(raw);
}

export function commonsFileTitle(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }
  if (/^file:/i.test(raw)) {
    return `File:${raw.slice(5).trim()}`;
  }
  if (/\.(jpe?g|png|webp|gif|svg)$/i.test(raw) && !/^https?:/i.test(raw) && !/^category:/i.test(raw)) {
    return `File:${raw}`;
  }
  return "";
}

export function commonsCategoryTitle(value) {
  const raw = String(value || "").trim();
  if (/^category:/i.test(raw)) {
    return `Category:${raw.slice(9).trim()}`;
  }
  return "";
}

async function getJson(url, fetchImpl, signal) {
  const response = await fetchImpl(url, { signal, headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`Photo lookup returned HTTP ${response.status}.`);
  }
  return response.json();
}

function chunk(items, size) {
  const groups = [];
  for (let i = 0; i < items.length; i += size) {
    groups.push(items.slice(i, i + size));
  }
  return groups;
}

async function wikidataPhotos(ids, fetchImpl, signal) {
  const found = new Map();
  for (const group of chunk(ids, BATCH)) {
    const params = new URLSearchParams({
      action: "wbgetentities",
      ids: group.join("|"),
      props: "claims|sitelinks",
      sitefilter: "commonswiki",
      format: "json",
      origin: "*",
    });
    const payload = await getJson(`${WIKIDATA_API}?${params}`, fetchImpl, signal);
    for (const [id, entity] of Object.entries(payload.entities || {})) {
      const claim = entity && entity.claims && entity.claims.P18 && entity.claims.P18[0];
      const filename = claim && claim.mainsnak && claim.mainsnak.datavalue ? claim.mainsnak.datavalue.value : "";
      const commons = entity && entity.sitelinks && entity.sitelinks.commonswiki ? entity.sitelinks.commonswiki.title : "";
      found.set(id, {
        file: filename ? commonsFileTitle(filename) : "",
        category: commonsCategoryTitle(commons),
      });
    }
  }
  return found;
}

async function commonsThumbs(titles, fetchImpl, signal) {
  const found = new Map();
  const unique = [...new Set(titles.filter(Boolean))];
  for (const group of chunk(unique, BATCH)) {
    const params = new URLSearchParams({
      action: "query",
      titles: group.join("|"),
      prop: "imageinfo",
      iiprop: "url",
      iiurlwidth: "640",
      format: "json",
      origin: "*",
    });
    const payload = await getJson(`${COMMONS_API}?${params}`, fetchImpl, signal);
    const pages = payload.query && payload.query.pages ? payload.query.pages : {};
    for (const page of Object.values(pages)) {
      const info = page.imageinfo && page.imageinfo[0];
      const thumb = info && (info.thumburl || info.url);
      if (page.title && thumb) {
        found.set(page.title, thumb);
      }
    }
  }
  return found;
}

async function categoryThumb(category, fetchImpl, signal) {
  const params = new URLSearchParams({
    action: "query",
    generator: "categorymembers",
    gcmtitle: category,
    gcmtype: "file",
    gcmlimit: "4",
    prop: "imageinfo",
    iiprop: "url|mime",
    iiurlwidth: "640",
    format: "json",
    origin: "*",
  });
  const payload = await getJson(`${COMMONS_API}?${params}`, fetchImpl, signal);
  const pages = payload.query && payload.query.pages ? Object.values(payload.query.pages) : [];
  for (const page of pages) {
    const info = page.imageinfo && page.imageinfo[0];
    const mime = info && info.mime ? info.mime : "";
    const thumb = info && (info.thumburl || info.url);
    if (thumb && (!mime || mime.startsWith("image/")) && !/svg/i.test(mime)) {
      return thumb;
    }
  }
  return "";
}

export async function resolveStayPhotos(stays, { fetchImpl = fetch, signal } = {}) {
  const photos = new Map();
  const needWiki = [];
  const fileTitles = [];

  for (const stay of stays) {
    if (isDirectImageUrl(stay.image)) {
      photos.set(stay.id, { url: stay.image, source: "OpenStreetMap image" });
      continue;
    }
    const file = commonsFileTitle(stay.wikimediaCommons) || commonsFileTitle(stay.image);
    if (file) {
      fileTitles.push(file);
    }
    if (stay.wikidata) {
      needWiki.push(stay.wikidata);
    }
  }

  let wiki = new Map();
  try {
    wiki = needWiki.length ? await wikidataPhotos([...new Set(needWiki)], fetchImpl, signal) : new Map();
  } catch {
    wiki = new Map();
  }
  for (const info of wiki.values()) {
    if (info.file) {
      fileTitles.push(info.file);
    }
  }

  let thumbs = new Map();
  try {
    thumbs = fileTitles.length ? await commonsThumbs(fileTitles, fetchImpl, signal) : new Map();
  } catch {
    thumbs = new Map();
  }

  for (const stay of stays) {
    if (photos.has(stay.id)) {
      continue;
    }
    const file = commonsFileTitle(stay.wikimediaCommons) || commonsFileTitle(stay.image);
    const wikiInfo = stay.wikidata ? wiki.get(stay.wikidata) : null;
    const title = (wikiInfo && wikiInfo.file) || file;
    if (title && thumbs.get(title)) {
      photos.set(stay.id, { url: thumbs.get(title), source: "Wikimedia Commons" });
    }
  }

  const missing = stays.filter((stay) => !photos.has(stay.id));
  for (const stay of missing) {
    if (signal && signal.aborted) {
      break;
    }
    const wikiInfo = stay.wikidata ? wiki.get(stay.wikidata) : null;
    const category = commonsCategoryTitle(stay.wikimediaCommons) || (wikiInfo && wikiInfo.category) || "";
    if (!category) {
      continue;
    }
    try {
      const thumb = await categoryThumb(category, fetchImpl, signal);
      if (thumb) {
        photos.set(stay.id, { url: thumb, source: "Wikimedia Commons" });
      }
    } catch {
      // Leave the honest no-photo preview in place.
    }
  }

  return photos;
}
