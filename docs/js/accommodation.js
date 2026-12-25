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

export const FACILITIES = [
  { id: "wifi", label: "Wi-Fi" },
  { id: "parking", label: "Parking" },
  { id: "pets", label: "Pets allowed" },
  { id: "pool", label: "Pool" },
  { id: "restaurant", label: "Breakfast / restaurant" },
  { id: "ac", label: "Air conditioning" },
  { id: "wheelchair", label: "Wheelchair accessible" },
];

export const SORT_OPTIONS = [
  { id: "distance", label: "Distance from start" },
  { id: "edge", label: "Closest to the edge" },
  { id: "stars", label: "Stars" },
  { id: "name", label: "Name" },
];

export const MAX_DISPLAYED_STAYS = 120;
export const PERIPHERY_FRACTION = 0.25;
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

function tagValue(tags, key) {
  return String(tags[key] || "").trim().toLowerCase();
}

function tagIsPresent(tags, key) {
  const value = tagValue(tags, key);
  return Boolean(value) && !["no", "none", "false", "0"].includes(value);
}

export function facilitiesFromTags(tags) {
  const source = tags || {};
  const facilities = [];
  const internet = tagValue(source, "internet_access");
  if (["wlan", "yes", "wifi", "terminal", "wired"].includes(internet) || tagIsPresent(source, "wifi")) {
    facilities.push("wifi");
  }
  if (tagIsPresent(source, "parking") || tagIsPresent(source, "parking:lane") || tagValue(source, "amenity") === "parking") {
    facilities.push("parking");
  }
  const pets = tagValue(source, "pets");
  if (["yes", "allowed", "dogs"].includes(pets) || ["yes", "leashed", "outside"].includes(tagValue(source, "dog"))) {
    facilities.push("pets");
  }
  if (
    tagIsPresent(source, "swimming_pool") ||
    tagIsPresent(source, "pool") ||
    tagValue(source, "leisure") === "swimming_pool"
  ) {
    facilities.push("pool");
  }
  if (
    tagIsPresent(source, "restaurant") ||
    tagIsPresent(source, "breakfast") ||
    tagValue(source, "amenity") === "restaurant" ||
    tagIsPresent(source, "cuisine")
  ) {
    facilities.push("restaurant");
  }
  if (tagIsPresent(source, "air_conditioning")) {
    facilities.push("ac");
  }
  if (["yes", "limited", "designated"].includes(tagValue(source, "wheelchair"))) {
    facilities.push("wheelchair");
  }
  return facilities;
}

export function facilityLabel(id) {
  return FACILITIES.find((item) => item.id === id)?.label || id;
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
      description: String(tags.description || tags["description:en"] || "").trim(),
      image: String(tags.image || "").trim(),
      wikimediaCommons: String(tags.wikimedia_commons || "").trim(),
      wikidata: String(tags.wikidata || "").trim(),
      facilities: facilitiesFromTags(tags),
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

export function formatDistanceKm(km) {
  if (!Number.isFinite(km)) {
    return "";
  }
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}

export function describeStayFromStart(stay, start) {
  if (!start || !isValidCoordinate(start.lat, start.lng)) {
    return "";
  }
  const km = haversineKm(start, stay);
  return `${formatDistanceKm(km)} ${compassDirection(start, stay)} of the start`;
}

function projectKm(point, origin) {
  const latRad = (origin.lat * Math.PI) / 180;
  return {
    x: (point.lng - origin.lng) * Math.cos(latRad) * 111.32,
    y: (point.lat - origin.lat) * 110.574,
  };
}

function distancePointToSegmentKm(point, a, b, origin) {
  const p = projectKm(point, origin);
  const start = projectKm(a, origin);
  const end = projectKm(b, origin);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length2 = dx * dx + dy * dy;
  if (length2 === 0) {
    return Math.hypot(p.x - start.x, p.y - start.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.y - start.y) * dy) / length2));
  return Math.hypot(p.x - (start.x + t * dx), p.y - (start.y + t * dy));
}

export function distanceToBoundaryKm(stay, polygons) {
  let best = Infinity;
  const origin = { lat: stay.lat, lng: stay.lng };
  for (const polygon of polygons || []) {
    const rings = [polygon.outer || [], ...(polygon.holes || [])];
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        best = Math.min(best, distancePointToSegmentKm(stay, a, b, origin));
      }
    }
  }
  return Number.isFinite(best) ? best : null;
}

function rayHitDistanceKm(start, stay, polygons) {
  const dir = projectKm(stay, start);
  const dirLen = Math.hypot(dir.x, dir.y);
  if (dirLen < 0.001) {
    return null;
  }
  let bestT = Infinity;
  for (const polygon of polygons || []) {
    const ring = polygon.outer || [];
    for (let i = 0; i < ring.length; i += 1) {
      const a = projectKm(ring[i], start);
      const b = projectKm(ring[(i + 1) % ring.length], start);
      const sx = b.x - a.x;
      const sy = b.y - a.y;
      const denom = dir.x * sy - dir.y * sx;
      if (Math.abs(denom) < 1e-12) {
        continue;
      }
      const t = (a.x * sy - a.y * sx) / denom;
      const u = (a.x * dir.y - a.y * dir.x) / denom;
      if (t > 0.001 && u >= 0 && u <= 1 && t < bestT) {
        bestT = t;
      }
    }
  }
  if (!Number.isFinite(bestT)) {
    return null;
  }
  return bestT * dirLen;
}

export function isOnPeriphery(stay, start, polygons, fraction = PERIPHERY_FRACTION) {
  if (!start || !pointInPolygons(stay.lat, stay.lng, polygons)) {
    return false;
  }
  const fromStart = haversineKm(start, stay);
  const radius = rayHitDistanceKm(start, stay, polygons);
  if (radius && radius > 0) {
    return fromStart >= (1 - fraction) * radius;
  }
  const edge = distanceToBoundaryKm(stay, polygons);
  return edge != null && edge <= fraction * Math.max(fromStart, 0.2);
}

export function insetRingTowardStart(ring, start, fraction = PERIPHERY_FRACTION) {
  if (!start || !Array.isArray(ring) || ring.length < 3) {
    return [];
  }
  const scale = 1 - fraction;
  return ring.map((point) => ({
    lat: start.lat + (point.lat - start.lat) * scale,
    lng: start.lng + (point.lng - start.lng) * scale,
  }));
}

function queryText(stay) {
  return [stay.name, stay.area || stay.address].filter(Boolean).join(" ");
}

export function defaultStayDates(today = new Date()) {
  const checkin = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const checkout = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 3);
  const iso = (value) => {
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${value.getFullYear()}-${month}-${day}`;
  };
  return { checkin: iso(checkin), checkout: iso(checkout) };
}

export function validateStayDates(checkin, checkout) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkin || "") || !/^\d{4}-\d{2}-\d{2}$/.test(checkout || "")) {
    return "Choose check-in and check-out dates.";
  }
  if (checkout <= checkin) {
    return "Check-out must be after check-in.";
  }
  return "";
}

export function normalizeTrip(trip = {}) {
  const defaults = defaultStayDates();
  const adults = Math.max(1, Math.min(16, Number(trip.adults) || 2));
  const children = Math.max(0, Math.min(10, Number(trip.children) || 0));
  const rooms = Math.max(1, Math.min(8, Number(trip.rooms) || 1));
  const childAges = Array.isArray(trip.childAges) ? trip.childAges.map((age) => Math.max(0, Math.min(17, Number(age) || 8))) : [];
  while (childAges.length < children) {
    childAges.push(8);
  }
  return {
    checkin: trip.checkin || defaults.checkin,
    checkout: trip.checkout || defaults.checkout,
    adults,
    children,
    rooms,
    childAges: childAges.slice(0, children),
  };
}

function appendTripParams(params, trip) {
  const stayTrip = normalizeTrip(trip);
  params.set("checkin", stayTrip.checkin);
  params.set("checkout", stayTrip.checkout);
  params.set("group_adults", String(stayTrip.adults));
  params.set("group_children", String(stayTrip.children));
  params.set("no_rooms", String(stayTrip.rooms));
  for (const age of stayTrip.childAges) {
    params.append("age", String(age));
  }
  return stayTrip;
}

export function stayLinks(stay, trip) {
  const stayTrip = normalizeTrip(trip);
  const booking = new URLSearchParams({ ss: queryText(stay) });
  appendTripParams(booking, stayTrip);
  const airbnb = new URLSearchParams({
    query: queryText(stay),
    checkin: stayTrip.checkin,
    checkout: stayTrip.checkout,
    adults: String(stayTrip.adults),
    children: String(stayTrip.children),
    rooms: String(stayTrip.rooms),
  });
  const googleHotels = new URLSearchParams({
    q: queryText(stay),
    dates: `${stayTrip.checkin},${stayTrip.checkout}`,
    adults: String(stayTrip.adults),
    children: String(stayTrip.children),
    rooms: String(stayTrip.rooms),
  });
  return {
    website: stay.website || "",
    googleMaps: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${stay.lat},${stay.lng}`)}`,
    googleHotels: `https://www.google.com/travel/hotels?${googleHotels.toString()}`,
    booking: `https://www.booking.com/searchresults.html?${booking.toString()}`,
    airbnb: `https://www.airbnb.com/s/homes?${airbnb.toString()}`,
  };
}

export function areaLinks(bounds, start, trip) {
  if (!bounds) {
    return null;
  }
  const lat = start && isValidCoordinate(start.lat, start.lng) ? start.lat : (bounds.south + bounds.north) / 2;
  const lng = start && isValidCoordinate(start.lat, start.lng) ? start.lng : (bounds.west + bounds.east) / 2;
  const stayTrip = normalizeTrip(trip);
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
  appendTripParams(booking, stayTrip);
  const airbnb = new URLSearchParams({
    search_by_map: "true",
    ne_lat: String(bounds.north),
    ne_lng: String(bounds.east),
    sw_lat: String(bounds.south),
    sw_lng: String(bounds.west),
    checkin: stayTrip.checkin,
    checkout: stayTrip.checkout,
    adults: String(stayTrip.adults),
    children: String(stayTrip.children),
    rooms: String(stayTrip.rooms),
  });
  const googleHotels = new URLSearchParams({
    q: "hotels",
    dates: `${stayTrip.checkin},${stayTrip.checkout}`,
    adults: String(stayTrip.adults),
    children: String(stayTrip.children),
    rooms: String(stayTrip.rooms),
  });
  return {
    booking: `https://www.booking.com/searchresults.html?${booking.toString()}`,
    airbnb: `https://www.airbnb.com/s/homes?${airbnb.toString()}`,
    googleHotels: `https://www.google.com/travel/hotels?${googleHotels.toString()}`,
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

export function enrichStay(stay, start, polygons, trip) {
  const distanceKm = start ? haversineKm(start, stay) : null;
  const edgeKm = distanceToBoundaryKm(stay, polygons);
  return {
    ...stay,
    distanceKm,
    edgeKm,
    fromStart: describeStayFromStart(stay, start),
    toEdge: edgeKm == null ? "" : `${formatDistanceKm(edgeKm)} from the edge`,
    periphery: isOnPeriphery(stay, start, polygons),
    links: stayLinks(stay, trip),
  };
}

export function applyStayFilters(stays, options = {}) {
  const typeValues = tourismValuesForTypes(options.typeIds);
  const facilities = Array.isArray(options.facilities) ? options.facilities : [];
  const keyword = String(options.keyword || "").trim().toLowerCase();
  const peripheryOnly = options.areaMode === "periphery";
  const filtered = stays.filter((stay) => {
    if (typeValues.length && stay.tourism && !typeValues.includes(stay.tourism)) {
      return false;
    }
    if (peripheryOnly && !stay.periphery) {
      return false;
    }
    if (facilities.some((facility) => !(stay.facilities || []).includes(facility))) {
      return false;
    }
    if (!keyword) {
      return true;
    }
    const haystack = `${stay.name} ${stay.typeLabel} ${stay.address} ${stay.area}`.toLowerCase();
    return haystack.includes(keyword);
  });
  const sort = options.sort || "distance";
  filtered.sort((a, b) => {
    if (sort === "name") {
      return a.name.localeCompare(b.name);
    }
    if (sort === "edge") {
      return (a.edgeKm ?? Infinity) - (b.edgeKm ?? Infinity);
    }
    if (sort === "stars") {
      const starA = Number(a.stars);
      const starB = Number(b.stars);
      const safeA = Number.isFinite(starA) ? starA : -1;
      const safeB = Number.isFinite(starB) ? starB : -1;
      if (safeB !== safeA) {
        return safeB - safeA;
      }
      return a.name.localeCompare(b.name);
    }
    return (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity);
  });
  return filtered;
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

export async function fetchOverpassPayload({
  polygons,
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
  return { payload, bounds };
}

export async function searchAccommodations({
  polygons,
  start,
  typeIds,
  keyword = "",
  facilities = [],
  areaMode = "full",
  sort = "distance",
  trip,
  fetchImpl = fetch,
  signal,
  overpassUrls = OVERPASS_URLS,
} = {}) {
  const { payload, bounds } = await fetchOverpassPayload({
    polygons,
    typeIds,
    keyword: "",
    fetchImpl,
    signal,
    overpassUrls,
  });
  const inside = filterStaysInside(staysFromOverpass(payload), polygons, "").map((stay) =>
    enrichStay(stay, start, polygons, trip),
  );
  const matched = applyStayFilters(inside, { typeIds, keyword, facilities, areaMode, sort });
  const shown = matched.slice(0, MAX_DISPLAYED_STAYS);
  return {
    stays: shown,
    inside,
    totalInside: inside.length,
    totalMatched: matched.length,
    bounds,
    areaLinks: areaLinks(bounds, start, trip),
    source: "OpenStreetMap",
  };
}
