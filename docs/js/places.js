/**
 * Place search helpers for the website.
 * Uses Geocoding API v4 and Places API (New). No API keys live here.
 */

export const GEOCODE_ADDRESS_URL = "https://geocode.googleapis.com/v4/geocode/address/";
export const GEOCODE_PLACE_URL = "https://geocode.googleapis.com/v4/geocode/places/";
export const PLACES_AUTOCOMPLETE_URL = "https://places.googleapis.com/v1/places:autocomplete";
export const PLACES_DETAILS_URL = "https://places.googleapis.com/v1/places/";

const GEOCODE_FIELD_MASK = "results.location,results.formattedAddress,results.placeId";
const GEOCODE_PLACE_FIELD_MASK = "location,formattedAddress,placeId";
const AUTOCOMPLETE_FIELD_MASK =
  "suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat";
const DETAILS_FIELD_MASK = "id,displayName,formattedAddress,location";

function isValidCoordinate(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function readGoogleError(payload, fallback) {
  if (!payload || typeof payload !== "object") {
    return fallback;
  }
  if (payload.error && typeof payload.error.message === "string" && payload.error.message.trim()) {
    return payload.error.message;
  }
  if (typeof payload.error_message === "string" && payload.error_message.trim()) {
    return payload.error_message;
  }
  if (typeof payload.message === "string" && payload.message.trim()) {
    return payload.message;
  }
  return fallback;
}

async function readJson(response) {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { error: { message: text.slice(0, 240) } };
  }
}

export function locationFromLatLng(latitude, longitude, label) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!isValidCoordinate(lat, lng)) {
    return null;
  }
  return { lat, lng, label: label || "" };
}

export function parseGeocodeResponse(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const results = Array.isArray(payload.results) ? payload.results : [payload];
  for (const result of results) {
    const location = result && result.location ? result.location : null;
    const parsed = locationFromLatLng(
      location && location.latitude,
      location && location.longitude,
      (result && result.formattedAddress) || "",
    );
    if (parsed) {
      return parsed;
    }
  }
  return null;
}

export function parseAutocompleteResponse(payload) {
  const suggestions = payload && Array.isArray(payload.suggestions) ? payload.suggestions : [];
  const places = [];
  for (const suggestion of suggestions) {
    const prediction = suggestion && suggestion.placePrediction ? suggestion.placePrediction : null;
    if (!prediction || !prediction.placeId) {
      continue;
    }
    const text =
      (prediction.text && prediction.text.text) ||
      (prediction.structuredFormat &&
        prediction.structuredFormat.mainText &&
        prediction.structuredFormat.mainText.text) ||
      "";
    if (!text) {
      continue;
    }
    places.push({
      placeId: prediction.placeId,
      label: text,
    });
  }
  return places;
}

export function parsePlaceDetailsResponse(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const location = payload.location || {};
  const label =
    payload.formattedAddress ||
    (payload.displayName && payload.displayName.text) ||
    "";
  return locationFromLatLng(location.latitude, location.longitude, label);
}

async function googleRequest(url, { apiKey, method = "GET", fieldMask, body, fetchImpl = fetch, signal }) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw new Error("Add a Google Maps API key before searching for a place.");
  }
  const headers = {
    "X-Goog-Api-Key": key,
    "X-Goog-FieldMask": fieldMask,
  };
  if (body) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetchImpl(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error(readGoogleError(payload, `Place search returned HTTP ${response.status}.`));
  }
  return payload;
}

export async function geocodeAddress(query, { apiKey, fetchImpl = fetch, signal } = {}) {
  const address = String(query || "").trim();
  if (!address) {
    throw new Error("Enter a place or address to search.");
  }
  const payload = await googleRequest(`${GEOCODE_ADDRESS_URL}${encodeURIComponent(address)}`, {
    apiKey,
    fieldMask: GEOCODE_FIELD_MASK,
    fetchImpl,
    signal,
  });
  const place = parseGeocodeResponse(payload);
  if (!place) {
    throw new Error("No place matched that search.");
  }
  return place;
}

export async function geocodePlaceId(placeId, { apiKey, fetchImpl = fetch, signal } = {}) {
  const id = String(placeId || "").trim();
  if (!id) {
    throw new Error("That place has no map location. Try a fuller address.");
  }
  const payload = await googleRequest(`${GEOCODE_PLACE_URL}${encodeURIComponent(id)}`, {
    apiKey,
    fieldMask: GEOCODE_PLACE_FIELD_MASK,
    fetchImpl,
    signal,
  });
  const place = parseGeocodeResponse(payload);
  if (!place) {
    throw new Error("That place has no map location. Try a fuller address.");
  }
  return place;
}

export async function autocompletePlaces(input, { apiKey, bias, fetchImpl = fetch, signal } = {}) {
  const query = String(input || "").trim();
  if (query.length < 2) {
    return [];
  }
  const body = { input: query };
  if (bias && isValidCoordinate(Number(bias.lat), Number(bias.lng))) {
    body.locationBias = {
      circle: {
        center: { latitude: Number(bias.lat), longitude: Number(bias.lng) },
        radius: 50000,
      },
    };
  }
  const payload = await googleRequest(PLACES_AUTOCOMPLETE_URL, {
    apiKey,
    method: "POST",
    fieldMask: AUTOCOMPLETE_FIELD_MASK,
    body,
    fetchImpl,
    signal,
  });
  return parseAutocompleteResponse(payload);
}

export async function fetchPlaceDetails(placeId, { apiKey, fetchImpl = fetch, signal } = {}) {
  const id = String(placeId || "").trim();
  if (!id) {
    throw new Error("That place has no map location. Try a fuller address.");
  }
  try {
    const payload = await googleRequest(`${PLACES_DETAILS_URL}${encodeURIComponent(id)}`, {
      apiKey,
      fieldMask: DETAILS_FIELD_MASK,
      fetchImpl,
      signal,
    });
    const place = parsePlaceDetailsResponse(payload);
    if (place) {
      return place;
    }
  } catch (error) {
    if (signal && signal.aborted) {
      throw error;
    }
    // Place Details can fail for a suggestion; Geocoding API v4 can still resolve the place ID.
  }
  return geocodePlaceId(id, { apiKey, fetchImpl, signal });
}
