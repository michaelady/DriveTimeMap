/**
 * Resolve real listing photos from OpenStreetMap, Wikidata, Wikipedia, and Wikimedia Commons.
 * A photo is used only when the source is tied to that listing by tag, or by both name and location.
 * Listings with no real photo get an OpenStreetMap tile thumbnail instead of a blank placeholder.
 */

import { haversineKm } from "./accommodation.js";

const WIKIDATA_API = "https://www.wikidata.org/w/api.php";
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const WIKI_APIS = ["https://en.wikipedia.org/w/api.php", "https://fr.wikipedia.org/w/api.php"];
const BATCH = 40;
const MATCH_KM = 1.2;

function isDirectImageUrl(value) {
  const raw = String(value || "").trim();
  if (!/^https:\/\//i.test(raw)) {
    return false;
  }
  if (/photos\.app\.goo\.gl|google\.[^/]+\/maps|booking\.com|airbnb\./i.test(raw)) {
    return false;
  }
  return /\.(jpe?g|png|webp|gif)(\?|$)/i.test(raw) || /upload\.wikimedia\.org|commons\.wikimedia\.org|thumb\.wikimedia\.org/i.test(raw);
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

export function normalizePlaceName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\b(hotel|hostel|camping|campsite|camp|the|and|le|la|les|de|du|des|et|au|aux)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function distinctiveTokens(value) {
  return normalizePlaceName(value).split(" ").filter((token) => token.length > 3);
}

export function namesMatch(stayName, candidate) {
  const left = normalizePlaceName(stayName);
  const right = normalizePlaceName(candidate);
  if (left.length < 4 || right.length < 4) {
    return false;
  }
  if (/^unnamed\b/.test(String(stayName || "").trim().toLowerCase())) {
    return false;
  }
  if (left === right) {
    return true;
  }
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  const shorterTokens = shorter.split(" ").filter((token) => token.length > 2);
  if ((left.includes(right) || right.includes(left)) && shorterTokens.length >= 2 && shorter.length / longer.length >= 0.5) {
    return true;
  }
  const leftTokens = distinctiveTokens(stayName);
  const rightTokens = new Set(distinctiveTokens(candidate));
  return leftTokens.length >= 2 && leftTokens.every((token) => rightTokens.has(token));
}

function hasLodgingWord(value) {
  return /\b(hotel|hôtel|hostel|motel|camping|campsite|campground|guesthouse|guest house|auberge|pension|inn)\b/i.test(String(value || ""));
}

export function unrelatedPhotoDescription(description) {
  const text = String(description || "");
  if (!text) {
    return false;
  }
  if (hasLodgingWord(text)) {
    return false;
  }
  return /archaeolog|neolithic|bronze age|settlement|museum|restaurant|theat(?:er|re)|church|cathedral|mountain pass|castle|château|monument|thoroughfare|concert hall|heritage site/i.test(text);
}

export function photoCandidateOk(stayName, candidate, description = "") {
  if (!namesMatch(stayName, candidate)) {
    return false;
  }
  if (unrelatedPhotoDescription(description)) {
    return false;
  }
  if (hasLodgingWord(stayName) && !hasLodgingWord(candidate) && !hasLodgingWord(description)) {
    return false;
  }
  return true;
}

export function namesClose(stayName, candidate) {
  if (namesMatch(stayName, candidate)) {
    return true;
  }
  if (/^unnamed\b/.test(String(stayName || "").trim().toLowerCase())) {
    return false;
  }
  const leftTokens = distinctiveTokens(stayName);
  const rightTokens = new Set(distinctiveTokens(candidate));
  return leftTokens.length >= 1 && leftTokens.every((token) => rightTokens.has(token));
}

export function osmTile(lat, lng, zoom = 15) {
  const scale = 2 ** zoom;
  const x = ((Number(lng) + 180) / 360) * scale;
  const latRad = (Number(lat) * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale;
  const tileX = Math.floor(x);
  const tileY = Math.floor(y);
  return {
    url: `https://tile.openstreetmap.org/${zoom}/${tileX}/${tileY}.png`,
    pinX: (x - tileX) * 100,
    pinY: (y - tileY) * 100,
    zoom,
  };
}

const photoCache = new Map();

function cacheId(stay) {
  return `${stay.id}|${stay.name}|${Number(stay.lat).toFixed(4)}|${Number(stay.lng).toFixed(4)}`;
}

async function getJson(url, fetchImpl, signal) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetchImpl(url, { signal, headers: { Accept: "application/json" } });
    if (response.status === 429 && attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      continue;
    }
    if (!response.ok) {
      throw new Error(`Photo lookup returned HTTP ${response.status}.`);
    }
    return response.json();
  }
  throw new Error("Photo lookup returned HTTP 429.");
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
        file: filename ? commonsFileTitle(filename) || `File:${filename}` : "",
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

function closeEnough(stay, lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && haversineKm(stay, { lat, lng }) <= MATCH_KM;
}

async function wikidataNamePhoto(stay, fetchImpl, signal) {
  if (!stay.name || /^unnamed\b/i.test(stay.name)) {
    return null;
  }
  const searchParams = new URLSearchParams({
    action: "wbsearchentities",
    search: stay.name,
    language: "en",
    limit: "4",
    format: "json",
    origin: "*",
  });
  const search = await getJson(`${WIKIDATA_API}?${searchParams}`, fetchImpl, signal);
  const ids = (search.search || []).map((item) => item.id).filter(Boolean);
  if (!ids.length) {
    return null;
  }
  const entityParams = new URLSearchParams({
    action: "wbgetentities",
    ids: ids.join("|"),
    props: "claims|labels|descriptions",
    languages: "en|fr|de",
    format: "json",
    origin: "*",
  });
  const entities = await getJson(`${WIKIDATA_API}?${entityParams}`, fetchImpl, signal);
  const files = [];
  for (const entity of Object.values(entities.entities || {})) {
    const labels = Object.values(entity.labels || {}).map((item) => item.value);
    const descriptions = Object.values(entity.descriptions || {}).map((item) => item.value);
    if (!labels.some((label) => photoCandidateOk(stay.name, label, `${label} ${descriptions.join(" ")}`))) {
      continue;
    }
    const coord = entity.claims && entity.claims.P625 && entity.claims.P625[0] && entity.claims.P625[0].mainsnak && entity.claims.P625[0].mainsnak.datavalue
      ? entity.claims.P625[0].mainsnak.datavalue.value
      : null;
    if (!coord || !closeEnough(stay, Number(coord.latitude), Number(coord.longitude))) {
      continue;
    }
    const filename = entity.claims && entity.claims.P18 && entity.claims.P18[0] && entity.claims.P18[0].mainsnak && entity.claims.P18[0].mainsnak.datavalue
      ? entity.claims.P18[0].mainsnak.datavalue.value
      : "";
    if (filename) {
      files.push(commonsFileTitle(filename) || `File:${filename}`);
    }
  }
  if (!files.length) {
    return null;
  }
  const thumbs = await commonsThumbs(files, fetchImpl, signal);
  const url = thumbs.get(files[0]);
  return url ? { url, source: "Wikidata" } : null;
}

async function wikipediaNearbyPhoto(stay, fetchImpl, signal) {
  for (const api of WIKI_APIS) {
    const params = new URLSearchParams({
      action: "query",
      generator: "geosearch",
      ggscoord: `${stay.lat}|${stay.lng}`,
      ggsradius: "500",
      ggslimit: "6",
      prop: "pageimages|coordinates|description",
      piprop: "thumbnail",
      pithumbsize: "640",
      format: "json",
      origin: "*",
    });
    const payload = await getJson(`${api}?${params}`, fetchImpl, signal);
    const pages = payload.query && payload.query.pages ? Object.values(payload.query.pages) : [];
    for (const page of pages) {
      const thumb = page.thumbnail && page.thumbnail.source;
      const coord = page.coordinates && page.coordinates[0];
      const located = !coord || closeEnough(stay, Number(coord.lat), Number(coord.lon));
      if (thumb && located && photoCandidateOk(stay.name, page.title, page.description || "")) {
        return { url: thumb, source: "Wikipedia" };
      }
    }
  }
  return null;
}

async function commonsNearbyPhoto(stay, fetchImpl, signal) {
  const params = new URLSearchParams({
    action: "query",
    list: "geosearch",
    gscoord: `${stay.lat}|${stay.lng}`,
    gsradius: "350",
    gslimit: "8",
    format: "json",
    origin: "*",
  });
  const payload = await getJson(`${COMMONS_API}?${params}`, fetchImpl, signal);
  const hits = (payload.query && payload.query.geosearch) || [];
  const titles = hits.map((item) => item.title).filter((title) => namesMatch(stay.name, String(title || "").replace(/^File:/, "")));
  if (!titles.length) {
    return null;
  }
  const thumbs = await commonsThumbs(titles.slice(0, 2), fetchImpl, signal);
  const url = thumbs.get(titles[0]);
  return url ? { url, source: "Wikimedia Commons" } : null;
}

async function resolvePublicPhoto(stay, fetchImpl, signal) {
  if (!stay.name || /^unnamed\b/i.test(stay.name) || normalizePlaceName(stay.name).length < 4) {
    return null;
  }
  try {
    const wiki = await wikidataNamePhoto(stay, fetchImpl, signal);
    if (wiki) {
      return wiki;
    }
  } catch {
    // Try the next free source.
  }
  try {
    const nearby = await wikipediaNearbyPhoto(stay, fetchImpl, signal);
    if (nearby) {
      return nearby;
    }
  } catch {
    // Try the next free source.
  }
  try {
    return await commonsNearbyPhoto(stay, fetchImpl, signal);
  } catch {
    return null;
  }
}

export async function resolveStayPhotos(stays, { fetchImpl = fetch, signal, includePublicSearch = true } = {}) {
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

  const missingCategory = stays.filter((stay) => !photos.has(stay.id));
  for (const stay of missingCategory) {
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
      // Keep looking with the public name and location search.
    }
  }

  if (includePublicSearch) {
    const missingPublic = stays.filter((stay) => !photos.has(stay.id));
    for (let i = 0; i < missingPublic.length; i += 3) {
      if (signal && signal.aborted) {
        break;
      }
      const group = missingPublic.slice(i, i + 3);
      const found = await Promise.all(group.map(async (stay) => {
        const cached = photoCache.get(cacheId(stay));
        if (cached !== undefined) {
          return cached;
        }
        const photo = await resolvePublicPhoto(stay, fetchImpl, signal);
        photoCache.set(cacheId(stay), photo);
        return photo;
      }));
      group.forEach((stay, index) => {
        if (found[index]) {
          photos.set(stay.id, found[index]);
        }
      });
    }
  }

  return photos;
}
