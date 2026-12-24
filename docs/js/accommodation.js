/**
 * Accommodation search helpers.
 * Pins come from OpenStreetMap through the public Overpass API.
 * Live prices and booking stay on the accommodation sites. No API keys live here.
 */

export const OVERPASS_URLS = [
  "https://overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

export const STAY_TYPES = [
  { id: "hotel", label: "Hotel", tourism: ["hotel", "motel"] },
  { id: "guesthouse", label: "Guesthouse", tourism: ["guest_house"] },
  { id: "apartment", label: "Apartment", tourism: ["apartment"] },
  { id: "hostel", label: "Hostel", tourism: ["hostel"] },
  { id: "chalet", label: "Chalet / camping", tourism: ["chalet", "camp_site", "alpine_hut", "caravan_site"] },
];

export const MAX_DISPLAYED_STAYS = 120;
const REQUEST_TIMEOUT_MS = 45000;

const TYPE_LABELS = {
  hotel: "Hotel",
  motel: "Motel",
  guest_house: "Guesthouse",
  apartment: "Apartment",
  hostel: "Hostel",
  chalet: "Chalet",
  camp_site: "Campsite",
  alpine_hut: "Alpine hut",
  caravan_site: "Caravan site",
};

export function tourismValuesForTypes(typeIds) {
  const selected = Array.isArray(typeIds) && typeIds.length ? typeIds : STAY_TYPES.map((type) => type.id);
  const values = [];
  for (const type of STAY_TYPES) {
    if (selected.includes(type.id)) {
      values.push(...type.tourism);
    }
  }
  return values;
}

export function typeLabel(tourism) {
  return TYPE_LABELS[tourism] || "Accommodation";
}

function isValidCoordinate(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

export function pointInRing(lat, lng, ring) {
  if (!Array.isArray(ring) || ring.length < 3) {
    return false;
  }
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const yi = Number(ring[i].lat);
    const xi = Number(ring[i].lng);
    const yj = Number(ring[j].lat);
    const xj = Number(ring[j].lng);
    const crosses = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (crosses) {
      inside = !inside;
    }
  }
  return inside;
}

export function pointInPolygons(lat, lng, polygons) {
  if (!isValidCoordinate(lat, lng) || !Array.isArray(polygons)) {
    return false;
  }
  for (const polygon of polygons) {
    if (!polygon || !pointInRing(lat, lng, polygon.outer)) {
      continue;
    }
    const holes = Array.isArray(polygon.holes) ? polygon.holes : [];
    if (!holes.some((hole) => pointInRing(lat, lng, hole))) {
      return true;
    }
  }
  return false;
}

export function boundsOfPolygons(polygons) {
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;
  for (const polygon of polygons || []) {
    for (const point of polygon.outer || []) {
      south = Math.min(south, point.lat);
      north = Math.max(north, point.lat);
      west = Math.min(west, point.lng);
      east = Math.max(east, point.lng);
    }
  }
  if (!Number.isFinite(south) || !Number.isFinite(west)) {
    return null;
  }
  const pad = 0.002;
  return {
    south: Math.max(-90, south - pad),
    west: Math.max(-180, west - pad),
    north: Math.min(90, north + pad),
    east: Math.min(180, east + pad),
  };
}

export function escapeOverpassRegex(value) {
  return String(value || "").replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

export function buildOverpassQuery({ bounds, typeIds, keyword }) {
  const tourism = tourismValuesForTypes(typeIds);
  if (!bounds || tourism.length === 0) {
    throw new Error("Choose at least one accommodation type.");
  }
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`;
  const tourismFilter = `["tourism"~"^(${tourism.join("|")})$"]`;
  const nameFilter = keyword && keyword.trim() ? `["name"~"${escapeOverpassRegex(keyword.trim())}",i]` : "";
  return `[out:json][timeout:40];
(
  nwr${tourismFilter}${nameFilter}(${bbox});
);
out center tags;`;
}

function addressFromTags(tags) {
  const parts = [
    [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" "),
    tags["addr:city"] || tags["addr:place"] || tags["is_in:city"] || "",
  ].filter(Boolean);
  return parts.join(", ");
}

function websiteFromTags(tags) {
  const raw = String(tags.website || tags["contact:website"] || tags.url || "").trim();
  if (!raw) {
    return "";
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw;
  }
  return `https://${raw}`;
}

export function staysFromOverpass(payload) {
  const elements = payload && Array.isArray(payload.elements) ? payload.elements : [];
  const stays = [];
  const seen = new Set();
  for (const element of elements) {
    const tags = element && element.tags ? element.tags : {};
    const lat = Number(element.lat ?? element.center?.lat);
    const lng = Number(element.lon ?? element.center?.lon);
    if (!isValidCoordinate(lat, lng)) {
      continue;
    }
    const id = `${element.type || "node"}/${element.id}`;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const tourism = String(tags.tourism || "");
    stays.push({
      id,
      name: String(tags.name || "").trim() || `Unnamed ${typeLabel(tourism).toLowerCase()}`,
      tourism,
      typeLabel: typeLabel(tourism),
      lat,
      lng,
      address: addressFromTags(tags),
      area: String(tags["addr:city"] || tags["addr:place"] || tags["is_in:city"] || "").trim(),
      stars: String(tags.stars || "").trim(),
      website: websiteFromTags(tags),
      phone: String(tags.phone || tags["contact:phone"] || "").trim(),
      source: "OpenStreetMap",
    });
  }
  return stays;
}

export function haversineKm(a, b) {
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

export function compassDirection(from, to) {
  const toRad = (value) => (value * Math.PI) / 180;
  const y = Math.sin(toRad(to.lng - from.lng)) * Math.cos(toRad(to.lat));
  const x =
    Math.cos(toRad(from.lat)) * Math.sin(toRad(to.lat)) -
    Math.sin(toRad(from.lat)) * Math.cos(toRad(to.lat)) * Math.cos(toRad(to.lng - from.lng));
  const bearing = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const labels = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
  return labels[Math.round(bearing / 45) % 8];
}

export function describeStayFromStart(stay, start) {
  if (!start || !isValidCoordinate(start.lat, start.lng)) {
    return "";
  }
  const km = haversineKm(start, stay);
  const distance = km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
  return `${distance} ${compassDirection(start, stay)} of the start`;
}

function queryText(stay) {
  return [stay.name, stay.area || stay.address].filter(Boolean).join(" ");
}

export function stayLinks(stay) {
  const query = encodeURIComponent(queryText(stay));
  return {
    website: stay.website || "",
    googleMaps: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${stay.lat},${stay.lng}`)}`,
    googleHotels: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`hotels ${queryText(stay)}`)}`,
    booking: `https://www.booking.com/searchresults.html?ss=${query}`,
    airbnb: `https://www.airbnb.com/s/homes?query=${query}`,
  };
}

export function areaLinks(bounds, start) {
  if (!bounds) {
    return null;
  }
  const lat = start && isValidCoordinate(start.lat, start.lng) ? start.lat : (bounds.south + bounds.north) / 2;
  const lng = start && isValidCoordinate(start.lat, start.lng) ? start.lng : (bounds.west + bounds.east) / 2;
  const booking = new URLSearchParams({
    ss: "Accommodation in the reachable area",
    latitude: String(lat),
    longitude: String(lng),
    bounding_box_north: String(bounds.north),
    bounding_box_south: String(bounds.south),
    bounding_box_east: String(bounds.east),
    bounding_box_west: String(bounds.west),
    map: "1",
  });
  const airbnb = new URLSearchParams({
    search_by_map: "true",
    ne_lat: String(bounds.north),
    ne_lng: String(bounds.east),
    sw_lat: String(bounds.south),
    sw_lng: String(bounds.west),
  });
  return {
    booking: `https://www.booking.com/searchresults.html?${booking.toString()}`,
    airbnb: `https://www.airbnb.com/s/homes?${airbnb.toString()}`,
    googleHotels: `https://www.google.com/maps/search/hotels/@${lat},${lng},13z`,
    googleMaps: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`,
  };
}

export function filterStaysInside(stays, polygons, keyword) {
  const needle = String(keyword || "").trim().toLowerCase();
  return stays.filter((stay) => {
    if (!pointInPolygons(stay.lat, stay.lng, polygons)) {
      return false;
    }
    if (!needle) {
      return true;
    }
    const haystack = `${stay.name} ${stay.typeLabel} ${stay.address} ${stay.area}`.toLowerCase();
    return haystack.includes(needle);
  });
}

async function postOverpass(url, query, fetchImpl, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        Accept: "application/json",
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok || !payload) {
      throw new Error(`Accommodation search returned HTTP ${response.status}.`);
    }
    if (payload.remark && /error|timeout|runtime/i.test(payload.remark) && !(payload.elements || []).length) {
      throw new Error(payload.remark);
    }
    return payload;
  } catch (error) {
    if (signal && signal.aborted) {
      const cancelled = new Error("The accommodation search was cancelled.");
      cancelled.name = "AbortError";
      throw cancelled;
    }
    if (error && (error.name === "AbortError" || controller.signal.aborted)) {
      throw new Error("The accommodation search took too long. Try a smaller area or fewer types.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export async function searchAccommodations({
  polygons,
  start,
  typeIds,
  keyword = "",
  fetchImpl = fetch,
  signal,
  overpassUrls = OVERPASS_URLS,
} = {}) {
  if (!Array.isArray(polygons) || polygons.length === 0) {
    throw new Error("Draw a reachable area before searching for accommodation.");
  }
  const bounds = boundsOfPolygons(polygons);
  if (!bounds) {
    throw new Error("The reachable area has no usable boundary.");
  }
  const query = buildOverpassQuery({ bounds, typeIds, keyword });
  let lastError = null;
  let payload = null;
  for (let attempt = 0; attempt < 2 && !payload; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    for (const url of overpassUrls) {
      try {
        payload = await postOverpass(url, query, fetchImpl, signal);
        break;
      } catch (error) {
        if (signal && signal.aborted) {
          throw error;
        }
        lastError = error;
      }
    }
  }
  if (!payload) {
    throw new Error(
      lastError && lastError.message
        ? `Could not search accommodations: ${lastError.message}`
        : "Could not search accommodations.",
    );
  }
  const inside = filterStaysInside(staysFromOverpass(payload), polygons, keyword);
  inside.sort((a, b) => {
    if (!start) {
      return a.name.localeCompare(b.name);
    }
    return haversineKm(start, a) - haversineKm(start, b);
  });
  const shown = inside.slice(0, MAX_DISPLAYED_STAYS).map((stay) => ({
    ...stay,
    fromStart: describeStayFromStart(stay, start),
    links: stayLinks(stay),
  }));
  return {
    stays: shown,
    totalInside: inside.length,
    bounds,
    areaLinks: areaLinks(bounds, start),
    source: "OpenStreetMap",
  };
}
