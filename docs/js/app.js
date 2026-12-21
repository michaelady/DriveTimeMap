import {
  DEFAULT_MINUTES,
  combineHoursAndMinutes,
  fetchDriveTimePerimeter,
  formatDriveTime,
  splitMinutes,
} from "./isochrone.js";

const STORAGE_MAPS = "drivetimemap.googleMapsApiKey";
const STORAGE_ORS = "drivetimemap.openRouteServiceApiKey";
const DEFAULT_CENTER = { lat: 44.4268, lng: 26.1025 };

const state = {
  map: null,
  marker: null,
  polygons: [],
  start: null,
  mapsKey: "",
  orsKey: "",
  valhallaUrl: "",
  requestId: 0,
  abort: null,
};

const els = {
  status: document.getElementById("status"),
  searchForm: document.getElementById("search-form"),
  search: document.getElementById("search"),
  locate: document.getElementById("locate"),
  clear: document.getElementById("clear"),
  hours: document.getElementById("hours"),
  minutes: document.getElementById("minutes"),
  minutesRange: document.getElementById("minutes-range"),
  compute: document.getElementById("compute"),
  attribution: document.getElementById("attribution"),
  mapFallback: document.getElementById("map-fallback"),
  fallbackMessage: document.getElementById("fallback-message"),
  openKeys: document.getElementById("open-keys"),
  fallbackKeys: document.getElementById("fallback-keys"),
  dialog: document.getElementById("key-dialog"),
  mapsKey: document.getElementById("maps-key"),
  orsKey: document.getElementById("ors-key"),
  saveKeys: document.getElementById("save-keys"),
  closeKeys: document.getElementById("close-keys"),
};

function setStatus(kind, message) {
  els.status.dataset.kind = kind;
  els.status.textContent = message;
}

function showFallback(message) {
  els.fallbackMessage.textContent = message;
  els.mapFallback.classList.add("visible");
}

function hideFallback() {
  els.mapFallback.classList.remove("visible");
}

function readStored(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStored(key, value) {
  try {
    if (value) {
      localStorage.setItem(key, value);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Private browsing can block storage; the in-memory key still works for this visit.
  }
}

function configuredValue(field, storageKey) {
  const stored = readStored(storageKey).trim();
  if (stored) {
    return stored;
  }
  const published = window.DRIVE_TIME_CONFIG || {};
  return String(published[field] || "").trim();
}

function currentMinutes() {
  return combineHoursAndMinutes(els.hours.value, els.minutes.value);
}

function syncMinutes(value) {
  const parts = splitMinutes(value);
  els.hours.value = String(parts.hours);
  els.minutes.value = String(parts.minutes);
  els.minutesRange.value = String(parts.totalMinutes);
}

function clearPolygons() {
  for (const polygon of state.polygons) {
    polygon.setMap(null);
  }
  state.polygons = [];
}

function clearStart() {
  state.start = null;
  if (state.marker) {
    state.marker.setMap(null);
    state.marker = null;
  }
  clearPolygons();
  setStatus("empty", "Choose a starting point to see how far you can drive.");
}

function setStart(lat, lng, label) {
  state.start = { lat, lng, label: label || "" };
  if (!state.map) {
    return;
  }
  if (!state.marker) {
    state.marker = new google.maps.Marker({
      map: state.map,
      position: { lat, lng },
      title: "Starting point",
    });
  } else {
    state.marker.setPosition({ lat, lng });
  }
  state.map.panTo({ lat, lng });
  if (label) {
    els.search.value = label;
  }
}

function drawPolygons(polygons) {
  clearPolygons();
  const bounds = new google.maps.LatLngBounds();
  if (state.start) {
    bounds.extend(state.start);
  }
  for (const shape of polygons) {
    const paths = [shape.outer, ...shape.holes];
    const polygon = new google.maps.Polygon({
      map: state.map,
      paths,
      strokeColor: "#0f766e",
      strokeOpacity: 0.95,
      strokeWeight: 2,
      fillColor: "#0f766e",
      fillOpacity: 0.28,
      clickable: false,
    });
    state.polygons.push(polygon);
    for (const point of shape.outer) {
      bounds.extend(point);
    }
  }
  if (!bounds.isEmpty()) {
    state.map.fitBounds(bounds, 48);
  }
}

async function computePerimeter() {
  const minutes = currentMinutes();
  if (!minutes.ok) {
    setStatus("error", minutes.error);
    return;
  }
  syncMinutes(minutes.minutes);
  if (!state.map) {
    setStatus("error", "The map is not ready yet. Add a Google Maps API key first.");
    return;
  }
  if (!state.start) {
    setStatus("empty", "Choose a starting point to see how far you can drive.");
    return;
  }

  if (state.abort) {
    state.abort.abort();
  }
  const abort = new AbortController();
  state.abort = abort;
  const requestId = ++state.requestId;
  els.compute.disabled = true;
  setStatus("loading", `Finding everywhere reachable by car within ${formatDriveTime(minutes.minutes)}…`);

  try {
    const result = await fetchDriveTimePerimeter({
      lat: state.start.lat,
      lon: state.start.lng,
      minutes: minutes.minutes,
      openRouteServiceApiKey: state.orsKey,
      valhallaUrl: state.valhallaUrl,
      signal: abort.signal,
      onProgress: (progress) => {
        if (requestId === state.requestId && progress && progress.message) {
          setStatus("loading", progress.message);
        }
      },
    });
    if (requestId !== state.requestId) {
      return;
    }
    drawPolygons(result.polygons);
    els.attribution.textContent = `Map data © Google. ${result.attribution}.`;
    const startLabel = state.start.label ? ` from ${state.start.label}` : "";
    setStatus(
      "ok",
      result.note
        ? `${result.note} Highlighted area is reachable by car within ${formatDriveTime(minutes.minutes)}${startLabel}.`
        : `Highlighted area is reachable by car within ${formatDriveTime(minutes.minutes)}${startLabel}.`,
    );
  } catch (error) {
    if (abort.signal.aborted || requestId !== state.requestId) {
      return;
    }
    clearPolygons();
    const message = error && error.message ? error.message : "Could not compute the drive-time area.";
    setStatus("error", message);
  } finally {
    if (requestId === state.requestId) {
      els.compute.disabled = false;
    }
  }
}

function geocodeSearch(query) {
  return new Promise((resolve, reject) => {
    const geocoder = new google.maps.Geocoder();
    geocoder.geocode({ address: query }, (results, status) => {
      if (status === "OK" && results && results[0]) {
        resolve(results[0]);
        return;
      }
      if (status === "ZERO_RESULTS") {
        reject(new Error("No place matched that search."));
        return;
      }
      reject(new Error("Place search failed. Check that Geocoding API is enabled for this key."));
    });
  });
}

function bindSearchAutocomplete() {
  if (!google.maps.places || !google.maps.places.Autocomplete) {
    return;
  }
  const autocomplete = new google.maps.places.Autocomplete(els.search, {
    fields: ["geometry", "formatted_address", "name"],
  });
  autocomplete.bindTo("bounds", state.map);
  autocomplete.addListener("place_changed", () => {
    const place = autocomplete.getPlace();
    if (!place.geometry || !place.geometry.location) {
      setStatus("error", "That place has no map location. Try a fuller address.");
      return;
    }
    const location = place.geometry.location;
    setStart(location.lat(), location.lng(), place.formatted_address || place.name || els.search.value);
    computePerimeter();
  });
}

function initMap() {
  state.map = new google.maps.Map(document.getElementById("map"), {
    center: DEFAULT_CENTER,
    zoom: 12,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: true,
    clickableIcons: false,
  });
  state.map.addListener("click", (event) => {
    if (!event.latLng) {
      return;
    }
    setStart(event.latLng.lat(), event.latLng.lng(), "");
    computePerimeter();
  });
  bindSearchAutocomplete();
  hideFallback();
  setStatus("empty", "Choose a starting point to see how far you can drive.");
}

function loadGoogleMaps(apiKey) {
  return new Promise((resolve, reject) => {
    if (window.google && window.google.maps) {
      resolve();
      return;
    }
    const callbackName = "__driveTimeMapReady";
    window[callbackName] = () => resolve();
    window.gm_authFailure = () => {
      reject(new Error("Google rejected this Maps API key. Check the key and its website restrictions."));
    };
    const script = document.createElement("script");
    const params = new URLSearchParams({
      key: apiKey,
      callback: callbackName,
      libraries: "places",
      v: "weekly",
    });
    script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
    script.async = true;
    script.onerror = () => reject(new Error("Could not load the Google Maps script."));
    document.head.appendChild(script);
  });
}

function openDialog() {
  els.mapsKey.value = state.mapsKey;
  els.orsKey.value = state.orsKey;
  els.dialog.hidden = false;
  els.dialog.classList.add("open");
  els.mapsKey.focus();
}

function closeDialog() {
  els.dialog.classList.remove("open");
  els.dialog.hidden = true;
}

function bindUi() {
  els.minutesRange.addEventListener("input", () => {
    syncMinutes(els.minutesRange.value);
  });
  const syncTypedTime = () => {
    const minutes = currentMinutes();
    if (minutes.ok) {
      syncMinutes(minutes.minutes);
      if (els.status.dataset.kind === "error") {
        setStatus(
          "empty",
          state.start
            ? "Starting point selected. Show the reachable area when ready."
            : "Choose a starting point to see how far you can drive.",
        );
      }
    } else {
      setStatus("error", minutes.error);
    }
  };
  els.hours.addEventListener("change", syncTypedTime);
  els.minutes.addEventListener("change", syncTypedTime);
  els.compute.addEventListener("click", () => {
    computePerimeter();
  });
  els.clear.addEventListener("click", () => {
    clearStart();
  });
  els.searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const query = els.search.value.trim();
    if (!query) {
      setStatus("error", "Enter a place or address to search.");
      return;
    }
    if (!state.map) {
      setStatus("error", "The map is not ready yet.");
      return;
    }
    setStatus("loading", "Searching for that place…");
    try {
      const result = await geocodeSearch(query);
      const location = result.geometry.location;
      setStart(location.lat(), location.lng(), result.formatted_address || query);
      await computePerimeter();
    } catch (error) {
      setStatus("error", error.message || "Place search failed.");
    }
  });
  els.locate.addEventListener("click", () => {
    if (!navigator.geolocation) {
      setStatus("error", "This browser cannot share a device location.");
      return;
    }
    setStatus("loading", "Reading the device location…");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setStart(position.coords.latitude, position.coords.longitude, "Current location");
        computePerimeter();
      },
      () => {
        setStatus("error", "Location permission was denied or the device location is unavailable.");
      },
      { enableHighAccuracy: true, timeout: 12000 },
    );
  });
  els.openKeys.addEventListener("click", openDialog);
  els.fallbackKeys.addEventListener("click", openDialog);
  els.closeKeys.addEventListener("click", closeDialog);
  els.dialog.addEventListener("click", (event) => {
    if (event.target === els.dialog) {
      closeDialog();
    }
  });
  els.saveKeys.addEventListener("click", () => {
    const mapsKey = els.mapsKey.value.trim();
    const orsKey = els.orsKey.value.trim();
    writeStored(STORAGE_MAPS, mapsKey);
    writeStored(STORAGE_ORS, orsKey);
    window.location.reload();
  });
}

async function boot() {
  bindUi();
  syncMinutes(DEFAULT_MINUTES);
  const published = window.DRIVE_TIME_CONFIG || {};
  state.mapsKey = configuredValue("googleMapsApiKey", STORAGE_MAPS);
  state.orsKey = configuredValue("openRouteServiceApiKey", STORAGE_ORS);
  state.valhallaUrl = String(published.valhallaIsochroneUrl || "").trim();

  if (!state.mapsKey) {
    showFallback("This page needs a Google Maps JavaScript API key before the map can load.");
    setStatus("error", "Add a Google Maps API key to load the map.");
    return;
  }

  setStatus("loading", "Loading Google Maps…");
  try {
    await loadGoogleMaps(state.mapsKey);
    initMap();
  } catch (error) {
    showFallback(error.message || "Google Maps could not be loaded.");
    setStatus("error", error.message || "Google Maps could not be loaded.");
  }
}

boot();
