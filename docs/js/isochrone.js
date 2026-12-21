/**
 * Drive-time perimeter helpers.
 * Shared by the browser app and the Node tests. No API keys live here.
 *
 * Up to 60 minutes: Valhalla isochrone, or OpenRouteService when a key is set.
 * Above 60 minutes: public isochrone services reject the request, so the
 * perimeter is built from sampled OSRM driving times on the road network.
 */

export const MIN_MINUTES = 5;
export const MAX_MINUTES = 600;
export const DEFAULT_MINUTES = 15;
export const ISOCHRONE_MAX_MINUTES = 60;
export const DEFAULT_VALHALLA_URL = "https://valhalla1.openstreetmap.de/isochrone";
export const ORS_ISOCHRONE_URL = "https://api.openrouteservice.org/v2/isochrones/driving-car";
export const OSRM_TABLE_URLS = [
  "https://routing.openstreetmap.de/routed-car/table/v1/driving/",
  "https://router.project-osrm.org/table/v1/driving/",
];
export const OSRM_BIKE_TABLE_URLS = [
  "https://routing.openstreetmap.de/routed-bike/table/v1/bike/",
  "https://router.project-osrm.org/table/v1/bike/",
];
export const TRANSIT_ONE_TO_ALL_URL = "https://api.transitous.org/api/v6/one-to-all";
export const TRANSIT_MAX_MINUTES = 60;
export const TRAVEL_MODES = ["drive", "bike", "transit"];

const SAMPLE_BATCH = 70;
const MAX_SEARCH_KM = 1200;
const SEARCH_KMH = 120;
const REQUEST_TIMEOUT_MS = 30000;
const LONG_DRIVE_TIMEOUT_MS = 120000;

export function normalizeMinutes(value) {
  const minutes = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(minutes)) {
    return { ok: false, error: "Enter a driving time in minutes." };
  }
  const rounded = Math.round(minutes);
  if (rounded < MIN_MINUTES || rounded > MAX_MINUTES) {
    return {
      ok: false,
      error: `Driving time must be between ${MIN_MINUTES} minutes and 10 hours.`,
    };
  }
  return { ok: true, minutes: rounded };
}

export function combineHoursAndMinutes(hoursValue, minutesValue) {
  const hours = Number(String(hoursValue).trim());
  const minutes = Number(String(minutesValue).trim());
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return { ok: false, error: "Enter the driving time in hours and minutes." };
  }
  if (hours < 0 || minutes < 0 || minutes > 59 || !Number.isInteger(hours) || !Number.isInteger(minutes)) {
    return { ok: false, error: "Hours must be a whole number and minutes must be from 0 to 59." };
  }
  return normalizeMinutes(hours * 60 + minutes);
}

export function splitMinutes(totalMinutes) {
  const normalized = normalizeMinutes(totalMinutes);
  const minutes = normalized.ok ? normalized.minutes : DEFAULT_MINUTES;
  return {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60,
    totalMinutes: minutes,
  };
}

export function formatDriveTime(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  if (minutes === 0) {
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  return `${hours} hour${hours === 1 ? "" : "s"} ${minutes} minute${minutes === 1 ? "" : "s"}`;
}

export function isValidCoordinate(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function normalizeMode(mode) {
  const value = String(mode || "drive").trim().toLowerCase();
  if (value === "bike" || value === "bicycle") {
    return "bike";
  }
  if (value === "transit" || value === "public" || value === "train") {
    return "transit";
  }
  return "drive";
}

export function modeLabel(mode) {
  const normalized = normalizeMode(mode);
  if (normalized === "bike") {
    return "bike";
  }
  if (normalized === "transit") {
    return "public transport";
  }
  return "car";
}

export function buildValhallaRequest(lat, lon, minutes, mode = "drive") {
  return {
    locations: [{ lat, lon }],
    costing: normalizeMode(mode) === "bike" ? "bicycle" : "auto",
    contours: [{ time: minutes }],
    polygons: true,
    denoise: 0.35,
    generalize: 40,
  };
}

export function buildOrsRequest(lat, lon, minutes) {
  return {
    locations: [[lon, lat]],
    range: [minutes * 60],
    range_type: "time",
    smoothing: 0.2,
  };
}

export function destinationPoint(lat, lon, bearingDeg, distanceKm) {
  const radiusKm = 6371;
  const bearing = (bearingDeg * Math.PI) / 180;
  const lat1 = (lat * Math.PI) / 180;
  const lon1 = (lon * Math.PI) / 180;
  const angular = distanceKm / radiusKm;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
    );
  return {
    lat: (lat2 * 180) / Math.PI,
    lng: ((((lon2 * 180) / Math.PI) + 540) % 360) - 180,
  };
}

export function searchRadiusKm(minutes, mode = "drive") {
  const speedKmh = normalizeMode(mode) === "bike" ? 28 : SEARCH_KMH;
  const maxKm = normalizeMode(mode) === "bike" ? 320 : MAX_SEARCH_KM;
  return Math.min(maxKm, (minutes / 60) * speedKmh);
}

export function buildSampleGrid(lat, lon, minutes, mode = "drive") {
  const bearings = minutes > 180 ? 40 : 48;
  const rings = minutes > 240 ? 10 : 8;
  const radiusKm = searchRadiusKm(minutes, mode);
  const samples = [];
  for (let ring = 1; ring <= rings; ring += 1) {
    const distanceKm = (radiusKm * ring) / rings;
    for (let bearingIndex = 0; bearingIndex < bearings; bearingIndex += 1) {
      const bearing = (bearingIndex * 360) / bearings;
      const point = destinationPoint(lat, lon, bearing, distanceKm);
      samples.push({
        bearingIndex,
        ring,
        distanceKm,
        lat: point.lat,
        lng: point.lng,
      });
    }
  }
  return { bearings, rings, radiusKm, samples };
}

function ringToLatLng(ring) {
  if (!Array.isArray(ring) || ring.length < 4) {
    return null;
  }
  const path = [];
  for (const point of ring) {
    if (!Array.isArray(point) || point.length < 2) {
      return null;
    }
    const lon = Number(point[0]);
    const lat = Number(point[1]);
    if (!isValidCoordinate(lat, lon)) {
      return null;
    }
    path.push({ lat, lng: lon });
  }
  return path;
}

function polygonFromCoordinates(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length === 0) {
    return null;
  }
  const outer = ringToLatLng(coordinates[0]);
  if (!outer) {
    return null;
  }
  const holes = [];
  for (let i = 1; i < coordinates.length; i += 1) {
    const hole = ringToLatLng(coordinates[i]);
    if (hole) {
      holes.push(hole);
    }
  }
  return { outer, holes };
}

/**
 * Convert a GeoJSON FeatureCollection, Feature, Polygon, or MultiPolygon
 * into Google Maps polygon paths: [{ outer, holes }].
 */
export function polygonsFromGeoJson(geojson) {
  if (!geojson || typeof geojson !== "object") {
    return [];
  }

  const geometries = [];
  if (geojson.type === "FeatureCollection" && Array.isArray(geojson.features)) {
    for (const feature of geojson.features) {
      if (feature && feature.geometry) {
        geometries.push(feature.geometry);
      }
    }
  } else if (geojson.type === "Feature" && geojson.geometry) {
    geometries.push(geojson.geometry);
  } else if (geojson.type === "Polygon" || geojson.type === "MultiPolygon") {
    geometries.push(geojson);
  }

  const polygons = [];
  for (const geometry of geometries) {
    if (!geometry || !geometry.coordinates) {
      continue;
    }
    if (geometry.type === "Polygon") {
      const polygon = polygonFromCoordinates(geometry.coordinates);
      if (polygon) {
        polygons.push(polygon);
      }
    } else if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
      for (const part of geometry.coordinates) {
        const polygon = polygonFromCoordinates(part);
        if (polygon) {
          polygons.push(polygon);
        }
      }
    }
  }
  return polygons;
}

export function boundaryFromSamples(samples, limitSeconds) {
  const byBearing = new Map();
  for (const sample of samples) {
    if (!byBearing.has(sample.bearingIndex)) {
      byBearing.set(sample.bearingIndex, []);
    }
    byBearing.get(sample.bearingIndex).push(sample);
  }

  const boundary = [];
  const bearingIndexes = [...byBearing.keys()].sort((a, b) => a - b);
  for (const bearingIndex of bearingIndexes) {
    const rows = byBearing.get(bearingIndex).slice().sort((a, b) => a.ring - b.ring || a.distanceKm - b.distanceKm);
    let chosen = null;
    for (const row of rows) {
      if (row.durationSeconds != null && row.durationSeconds <= limitSeconds && row.snapped) {
        chosen = row;
      } else if (chosen) {
        if (
          row.durationSeconds != null &&
          row.durationSeconds > limitSeconds &&
          row.snapped &&
          chosen.durationSeconds < row.durationSeconds
        ) {
          const span = row.durationSeconds - chosen.durationSeconds;
          const fraction = span > 0 ? (limitSeconds - chosen.durationSeconds) / span : 0;
          chosen = {
            ...chosen,
            snapped: {
              lat: chosen.snapped.lat + (row.snapped.lat - chosen.snapped.lat) * fraction,
              lng: chosen.snapped.lng + (row.snapped.lng - chosen.snapped.lng) * fraction,
            },
          };
        }
        break;
      }
    }
    if (chosen && chosen.snapped) {
      boundary.push({ lat: chosen.snapped.lat, lng: chosen.snapped.lng });
    }
  }

  if (boundary.length < 12) {
    return [];
  }
  const outer = boundary.concat([boundary[0]]);
  return [{ outer, holes: [] }];
}

function readErrorMessage(payload, fallback) {
  if (!payload || typeof payload !== "object") {
    return fallback;
  }
  if (typeof payload.error === "string" && payload.error.trim()) {
    return payload.error;
  }
  if (payload.error && typeof payload.error.message === "string") {
    return payload.error.message;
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
    return { error: text.slice(0, 240) };
  }
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const error = new Error("The drive-time request was cancelled.");
    error.name = "AbortError";
    throw error;
  }
}

function isAbortError(error) {
  return Boolean(error && (error.name === "AbortError" || error.name === "TimeoutError"));
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs, parentSignal) {
  throwIfAborted(parentSignal);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  if (parentSignal) {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (parentSignal && parentSignal.aborted) {
      const cancelled = new Error("The drive-time request was cancelled.");
      cancelled.name = "AbortError";
      throw cancelled;
    }
    if (isAbortError(error) || controller.signal.aborted) {
      throw new Error("The routing service took too long to answer. Try again, or choose a shorter travel time.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }
}

async function requestValhalla({ lat, lon, minutes, mode, url, fetchImpl, signal }) {
  const response = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Client-Id": "drivetimemap.michaelady.github.io",
      },
      body: JSON.stringify(buildValhallaRequest(lat, lon, minutes, mode)),
    },
    REQUEST_TIMEOUT_MS,
    signal,
  );
  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error(readErrorMessage(payload, `Drive-time service returned HTTP ${response.status}.`));
  }
  const polygons = polygonsFromGeoJson(payload);
  if (polygons.length === 0) {
    throw new Error("The drive-time service returned no reachable area for this point.");
  }
  return {
    polygons,
    source: "valhalla",
    method: "isochrone",
    attribution:
      normalizeMode(mode) === "bike"
        ? "Bike-time area © OpenStreetMap contributors, routed by Valhalla"
        : "Drive-time area © OpenStreetMap contributors, routed by Valhalla",
  };
}

async function requestOrs({ lat, lon, minutes, apiKey, fetchImpl, signal }) {
  const response = await fetchWithTimeout(
    fetchImpl,
    ORS_ISOCHRONE_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: apiKey,
        Accept: "application/json, application/geo+json",
      },
      body: JSON.stringify(buildOrsRequest(lat, lon, minutes)),
    },
    REQUEST_TIMEOUT_MS,
    signal,
  );
  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error(readErrorMessage(payload, `OpenRouteService returned HTTP ${response.status}.`));
  }
  const polygons = polygonsFromGeoJson(payload);
  if (polygons.length === 0) {
    throw new Error("OpenRouteService returned no reachable area for this point.");
  }
  return {
    polygons,
    source: "openrouteservice",
    method: "isochrone",
    attribution: "Drive-time area © OpenStreetMap contributors, © openrouteservice",
  };
}

function osrmTableUrl(baseUrl, origin, points) {
  const coords = [`${origin.lon.toFixed(5)},${origin.lat.toFixed(5)}`].concat(
    points.map((point) => `${point.lng.toFixed(5)},${point.lat.toFixed(5)}`),
  );
  return `${baseUrl}${coords.join(";")}?sources=0&annotations=duration`;
}

async function requestOsrmTable({ baseUrl, origin, points, fetchImpl, signal }) {
  const response = await fetchWithTimeout(
    fetchImpl,
    osrmTableUrl(baseUrl, origin, points),
    { method: "GET" },
    REQUEST_TIMEOUT_MS,
    signal,
  );
  const payload = await readJson(response);
  if (!response.ok || !payload || payload.code !== "Ok") {
    throw new Error(readErrorMessage(payload, `Road-time service returned HTTP ${response.status}.`));
  }
  const durations = payload.durations && payload.durations[0] ? payload.durations[0].slice(1) : [];
  const destinations = Array.isArray(payload.destinations) ? payload.destinations.slice(1) : [];
  if (durations.length !== points.length || destinations.length !== points.length) {
    throw new Error("The road-time service returned an incomplete set of drive times.");
  }
  return points.map((point, index) => {
    const destination = destinations[index] || {};
    const location = Array.isArray(destination.location) ? destination.location : null;
    const snapped =
      location && isValidCoordinate(Number(location[1]), Number(location[0]))
        ? { lat: Number(location[1]), lng: Number(location[0]) }
        : { lat: point.lat, lng: point.lng };
    const duration = durations[index];
    return {
      ...point,
      durationSeconds: typeof duration === "number" ? duration : null,
      snapped,
    };
  });
}

async function fillSampleDurations({ origin, samples, fetchImpl, signal, onProgress, deadlineMs, tableUrls }) {
  const filled = samples.map((sample) => ({ ...sample }));
  let baseUrl = null;
  let lastError = null;
  const urls = tableUrls || OSRM_TABLE_URLS;

  for (let offset = 0; offset < filled.length; offset += SAMPLE_BATCH) {
    throwIfAborted(signal);
    if (Date.now() > deadlineMs) {
      throw new Error(
        "The long-route request took too long. Try again, or choose a shorter travel time.",
      );
    }
    const chunk = filled.slice(offset, offset + SAMPLE_BATCH);
    let chunkResult = null;
    const bases = baseUrl ? [baseUrl] : urls;
    for (const candidate of bases) {
      try {
        chunkResult = await requestOsrmTable({
          baseUrl: candidate,
          origin,
          points: chunk,
          fetchImpl,
          signal,
        });
        baseUrl = candidate;
        break;
      } catch (error) {
        if (signal && signal.aborted) {
          throw error;
        }
        lastError = error;
      }
    }
    if (!chunkResult) {
      throw new Error(
        lastError && lastError.message
          ? `Could not compute route times above 60 minutes: ${lastError.message}`
          : "Could not compute route times above 60 minutes.",
      );
    }
    for (let i = 0; i < chunkResult.length; i += 1) {
      filled[offset + i] = chunkResult[i];
    }
    if (onProgress) {
      const done = Math.min(filled.length, offset + chunk.length);
      onProgress({
        message: `Checking road drive times (${done} of ${filled.length} sample points)…`,
      });
    }
  }
  return filled;
}

async function requestSampledPerimeter({ lat, lon, minutes, mode, fetchImpl, signal, onProgress }) {
  const bike = normalizeMode(mode) === "bike";
  const grid = buildSampleGrid(lat, lon, minutes, mode);
  if (onProgress) {
    onProgress({
      message: bike
        ? `Public isochrone services stop at 60 minutes. Sampling bike times for ${formatDriveTime(minutes)}…`
        : `Public isochrone services stop at 60 minutes. Sampling road drive times for ${formatDriveTime(minutes)}…`,
    });
  }
  const samples = await fillSampleDurations({
    origin: { lat, lon },
    samples: grid.samples,
    fetchImpl,
    signal,
    onProgress,
    deadlineMs: Date.now() + LONG_DRIVE_TIMEOUT_MS,
    tableUrls: bike ? OSRM_BIKE_TABLE_URLS : OSRM_TABLE_URLS,
  });
  const limitSeconds = minutes * 60;
  const reachedSearchEdge = samples.some(
    (sample) =>
      sample.ring === grid.rings &&
      sample.durationSeconds != null &&
      sample.durationSeconds <= limitSeconds,
  );
  if (reachedSearchEdge) {
    throw new Error(
        bike
          ? "The sampled bike search reached its distance limit before the travel time ran out, so the area would be incomplete."
          : "The sampled road search reached its distance limit before the driving time ran out, so the area would be incomplete.",
    );
  }
  const polygons = boundaryFromSamples(samples, limitSeconds);
  if (polygons.length === 0) {
    throw new Error(
      bike
        ? "The bike network around this start did not produce a usable perimeter for that travel time."
        : "The road network around this start did not produce a usable perimeter for that driving time.",
    );
  }
  return {
    polygons,
    source: "osrm-sampled",
    method: "sampled-road-network",
    attribution: bike
      ? "Bike-time area © OpenStreetMap contributors, routed by OSRM. Times over 60 minutes use sampled bike times."
      : "Drive-time area © OpenStreetMap contributors, routed by OSRM. Times over 60 minutes use sampled road drive times.",
    note: bike
      ? "Times over 60 minutes cannot use the public isochrone services. This perimeter follows sampled OpenStreetMap bike times, not a plain circle."
      : "Times over 60 minutes cannot use the public isochrone services. This perimeter follows sampled OpenStreetMap driving times, not a plain circle.",
  };
}

export function convexHull(points) {
  const unique = [];
  const seen = new Set();
  for (const point of points) {
    if (!point || !isValidCoordinate(point.lat, point.lng)) {
      continue;
    }
    const key = `${point.lat.toFixed(5)},${point.lng.toFixed(5)}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push({ lat: point.lat, lng: point.lng });
  }
  if (unique.length < 3) {
    return [];
  }
  unique.sort((a, b) => a.lng - b.lng || a.lat - b.lat);
  const cross = (origin, a, b) => (a.lng - origin.lng) * (b.lat - origin.lat) - (a.lat - origin.lat) * (b.lng - origin.lng);
  const lower = [];
  for (const point of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper = [];
  for (let index = unique.length - 1; index >= 0; index -= 1) {
    const point = unique[index];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  if (hull.length < 3) {
    return [];
  }
  hull.push({ ...hull[0] });
  return hull;
}

async function requestTransitPerimeter({ lat, lon, minutes, fetchImpl, signal, onProgress }) {
  if (minutes > TRANSIT_MAX_MINUTES) {
    throw new Error(
      "Public transport areas longer than 60 minutes cannot be computed with the free public transit service. Choose 60 minutes or less, or switch to driving or bike.",
    );
  }
  if (onProgress) {
    onProgress({
      message: `Finding places reachable by public transport within ${formatDriveTime(minutes)}…`,
    });
  }
  const url = `${TRANSIT_ONE_TO_ALL_URL}?one=${encodeURIComponent(`${lat},${lon}`)}&maxTravelTime=${minutes}`;
  const response = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        // Browsers ignore this forbidden header and send their own User-Agent plus Referer.
        // Node and other non-browser clients need an identifying User-Agent for Transitous.
        "User-Agent": "DriveTimeMap/1.0 (https://michaelady.github.io/DriveTimeMap/)",
      },
    },
    45000,
    signal,
  );
  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error(
      readErrorMessage(
        payload,
        `Public transport routing returned HTTP ${response.status}. No driving or bike area was drawn.`,
      ),
    );
  }
  const reachable = Array.isArray(payload && payload.all) ? payload.all : [];
  const connected = [];
  for (const item of reachable) {
    const place = item && item.place ? item.place : null;
    const placeLat = place ? Number(place.lat) : NaN;
    const placeLon = place ? Number(place.lon) : NaN;
    if ((item && item.k) >= 1 && isValidCoordinate(placeLat, placeLon)) {
      connected.push({ lat: placeLat, lng: placeLon });
    }
  }
  if (connected.length < 3) {
    throw new Error(
      "Public transport could not be computed for this start. The free transit service returned no usable train or public transport connections here. No driving or bike area was drawn.",
    );
  }
  const hull = convexHull([{ lat, lng: lon }, ...connected]);
  if (hull.length < 4) {
    throw new Error(
      "Public transport could not be computed for this start. The reachable stops did not form a usable perimeter. No driving or bike area was drawn.",
    );
  }
  return {
    polygons: [{ outer: hull, holes: [] }],
    source: "transitous",
    method: "reachable-stops",
    attribution:
      "Public transport area © OpenStreetMap contributors and Transitous. The outline is the outer edge of places reachable by public transport and walking connections",
    note:
      "This public transport perimeter is the outer edge of places the free Transitous service says are reachable, including walking connections. It is not a driving area.",
  };
}

/**
 * Compute the road-network drive-time perimeter.
 * Uses OpenRouteService when an optional key is configured and the time is at
 * most 60 minutes, otherwise Valhalla. Longer drives use sampled OSRM times.
 * Never falls back to a plain circle.
 */
export async function fetchDriveTimePerimeter({
  lat,
  lon,
  minutes,
  mode = "drive",
  openRouteServiceApiKey = "",
  valhallaUrl = DEFAULT_VALHALLA_URL,
  fetchImpl = fetch,
  signal,
  onProgress,
} = {}) {
  if (!isValidCoordinate(lat, lon)) {
    throw new Error("Choose a valid starting point on the map.");
  }
  const normalized = normalizeMinutes(minutes);
  if (!normalized.ok) {
    throw new Error(normalized.error);
  }
  const travelMode = normalizeMode(mode);

  if (travelMode === "transit") {
    return requestTransitPerimeter({
      lat,
      lon,
      minutes: normalized.minutes,
      fetchImpl,
      signal,
      onProgress,
    });
  }

  if (normalized.minutes > ISOCHRONE_MAX_MINUTES) {
    return requestSampledPerimeter({
      lat,
      lon,
      minutes: normalized.minutes,
      mode: travelMode,
      fetchImpl,
      signal,
      onProgress,
    });
  }

  const orsKey = String(openRouteServiceApiKey || "").trim();
  if (travelMode === "drive" && orsKey) {
    try {
      return await requestOrs({
        lat,
        lon,
        minutes: normalized.minutes,
        apiKey: orsKey,
        fetchImpl,
        signal,
      });
    } catch (error) {
      if (signal && signal.aborted) {
        throw error;
      }
      // Fall through to Valhalla so a bad optional key does not block the map.
    }
  }

  return requestValhalla({
    lat,
    lon,
    minutes: normalized.minutes,
    mode: travelMode,
    url: valhallaUrl || DEFAULT_VALHALLA_URL,
    fetchImpl,
    signal,
  });
}
