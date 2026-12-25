/**
 * Lean Google Places lookups for lodging ratings.
 * Results are cached for the browser session. Photo references are used only when the key returns them.
 */

import { haversineKm } from "./accommodation.js";
import { namesClose } from "./stay-photos.js";

const NEARBY_URL = "https://places.googleapis.com/v1/places:searchNearby";
const FIELD_MASK = "places.id,places.displayName,places.location,places.rating,places.userRatingCount,places.photos";
const CACHE_PREFIX = "drivetimemap.places.";

let quotaBlocked = false;

export function placesQuotaBlocked() {
  return quotaBlocked;
}

function cacheKey(lat, lng, radius, type) {
  return `${CACHE_PREFIX}${type}:${lat.toFixed(3)},${lng.toFixed(3)},${Math.round(radius)}`;
}

function readCache(key) {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeCache(key, value) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A blocked store still leaves the in-memory result for this visit.
  }
}

export function searchRadiusMeters(start, bounds) {
  if (!start || !bounds) {
    return 5000;
  }
  const corners = [
    { lat: bounds.south, lng: bounds.west },
    { lat: bounds.south, lng: bounds.east },
    { lat: bounds.north, lng: bounds.west },
    { lat: bounds.north, lng: bounds.east },
  ];
  const km = Math.max(...corners.map((corner) => haversineKm(start, corner)));
  return Math.max(1500, Math.min(50000, Math.round(km * 1000)));
}

async function searchNearby({ lat, lng, radius, type, apiKey, fetchImpl, signal }) {
  const key = cacheKey(lat, lng, radius, type);
  const cached = readCache(key);
  if (cached) {
    return cached;
  }
  if (quotaBlocked || !apiKey) {
    return [];
  }
  const response = await fetchImpl(NEARBY_URL, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": FIELD_MASK,
    },
    body: JSON.stringify({
      includedTypes: [type],
      maxResultCount: 20,
      locationRestriction: {
        circle: {
          center: { latitude: lat, longitude: lng },
          radius,
        },
      },
    }),
  });
  const payload = await response.json().catch(() => null);
  if (response.status === 429 || (payload && payload.error && /quota|resource_exhausted/i.test(JSON.stringify(payload.error)))) {
    quotaBlocked = true;
    return [];
  }
  if (!response.ok) {
    return [];
  }
  const places = Array.isArray(payload && payload.places) ? payload.places : [];
  const simplified = places.map((place) => ({
    id: place.id || "",
    name: place.displayName && place.displayName.text ? place.displayName.text : "",
    lat: place.location ? Number(place.location.latitude) : NaN,
    lng: place.location ? Number(place.location.longitude) : NaN,
    rating: Number(place.rating),
    reviewCount: Number(place.userRatingCount),
    photoName: place.photos && place.photos[0] && place.photos[0].name ? place.photos[0].name : "",
  }));
  writeCache(key, simplified);
  return simplified;
}

export function matchPlace(stay, places) {
  let best = null;
  let bestKm = Infinity;
  for (const place of places || []) {
    if (!Number.isFinite(place.lat) || !Number.isFinite(place.lng)) {
      continue;
    }
    const km = haversineKm(stay, place);
    if (km > 0.18 || km >= bestKm) {
      continue;
    }
    const unnamed = /^unnamed\b/i.test(stay.name || "");
    if (!unnamed && !namesClose(stay.name, place.name)) {
      continue;
    }
    if (unnamed && km > 0.05) {
      continue;
    }
    best = place;
    bestKm = km;
  }
  return best;
}

export async function lookupAreaPlaces({ start, bounds, apiKey, includeCamping = true, fetchImpl = fetch, signal } = {}) {
  if (!start || !apiKey) {
    return [];
  }
  const radius = searchRadiusMeters(start, bounds);
  const lodging = await searchNearby({
    lat: start.lat,
    lng: start.lng,
    radius,
    type: "lodging",
    apiKey,
    fetchImpl,
    signal,
  });
  let camping = [];
  if (includeCamping && !quotaBlocked) {
    camping = await searchNearby({
      lat: start.lat,
      lng: start.lng,
      radius,
      type: "campground",
      apiKey,
      fetchImpl,
      signal,
    });
  }
  return [...lodging, ...camping];
}

export async function placePhotoUrl(photoName, apiKey, fetchImpl = fetch, signal) {
  if (!photoName || !apiKey || quotaBlocked) {
    return "";
  }
  const url = `https://places.googleapis.com/v1/${photoName}/media?maxWidthPx=640&skipHttpRedirect=true&key=${encodeURIComponent(apiKey)}`;
  const response = await fetchImpl(url, { signal });
  if (response.status === 429) {
    quotaBlocked = true;
    return "";
  }
  if (!response.ok) {
    return "";
  }
  const payload = await response.json().catch(() => null);
  return payload && payload.photoUri ? payload.photoUri : "";
}
