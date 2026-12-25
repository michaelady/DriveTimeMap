import {
  DEFAULT_MINUTES,
  combineHoursAndMinutes,
  fetchDriveTimePerimeter,
  formatDriveTime,
  modeLabel,
  splitMinutes,
} from "./isochrone.js";
import { autocompletePlaces, fetchPlaceDetails, geocodeAddress } from "./places.js";

const STORAGE_MAPS = "drivetimemap.googleMapsApiKey";
const STORAGE_ORS = "drivetimemap.openRouteServiceApiKey";
const STORAGE_INTRO = "drivetimemap.introDismissed";
// Wide view used only when the current location is unavailable.
// This is not treated as the user's location, and no start is placed here.
const FALLBACK_VIEW = { center: { lat: 20, lng: 0 }, zoom: 2 };
const LOCATION_ZOOM = 12;
const LOCATION_FALLBACK_STATUS =
  "Location permission was denied or the device location is unavailable. The map is showing a wide view, not your location. Search for a place, click the map, or try Use my location.";
const LOCATION_UNSUPPORTED_STATUS =
  "This browser cannot share a device location. The map is showing a wide view, not your location. Search for a place or click the map.";
const LOCATION_READY_STATUS =
  "Starting point is your current location. Show the reachable area when ready.";

const state = {
  map: null,
  marker: null,
  polygons: [],
  perimeter: [],
  start: null,
  mode: "drive",
  mapsKey: "",
  orsKey: "",
  valhallaUrl: "",
  requestId: 0,
  abort: null,
  suggestionTimer: 0,
  suggestionAbort: null,
  suggestionIndex: -1,
  suggestions: [],
};

const els = {
  status: document.getElementById("status"),
  searchForm: document.getElementById("search-form"),
  search: document.getElementById("search"),
  suggestions: document.getElementById("search-suggestions"),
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
  app: document.getElementById("app"),
  hideSettings: document.getElementById("hide-settings"),
  showSettings: document.getElementById("show-settings"),
  locationBanner: document.getElementById("location-banner"),
  modeButtons: [...document.querySelectorAll(".mode-button")],
  legendText: document.getElementById("legend-text"),
  openHelp: document.getElementById("open-help"),
  intro: document.getElementById("intro-dialog"),
  introAbout: document.getElementById("intro-step-about"),
  introWalk: document.getElementById("intro-step-walk"),
  introSkip: document.getElementById("intro-skip"),
  introBack: document.getElementById("intro-back"),
  introNext: document.getElementById("intro-next"),
  findStays: document.getElementById("find-stays"),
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
  state.perimeter = [];
}

function saveStayTrip() {
  try {
    sessionStorage.setItem(
      "drivetimemap.stayTrip",
      JSON.stringify({
        start: state.start,
        mode: state.mode,
        minutes: currentMinutes().ok ? currentMinutes().minutes : 15,
        polygons: state.perimeter,
      }),
    );
  } catch {
    // The stays page can still read the start from the URL.
  }
}

function openStaySearch() {
  saveStayTrip();
  const params = new URLSearchParams();
  if (state.start) {
    params.set("lat", String(state.start.lat));
    params.set("lng", String(state.start.lng));
    if (state.start.label) {
      params.set("label", state.start.label);
    }
  }
  params.set("mode", state.mode);
  const minutes = currentMinutes();
  if (minutes.ok) {
    params.set("minutes", String(minutes.minutes));
  }
  window.location.href = `./stays.html?${params.toString()}`;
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

function hideLocationBanner() {
  els.locationBanner.hidden = true;
  els.locationBanner.textContent = "";
}

function setStart(lat, lng, label, zoom) {
  hideLocationBanner();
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
  if (typeof zoom === "number") {
    state.map.setZoom(zoom);
  }
  if (label) {
    els.search.value = label;
  }
}

function showWideFallback(message) {
  if (state.start || !state.map) {
    return;
  }
  state.map.setCenter(FALLBACK_VIEW.center);
  state.map.setZoom(FALLBACK_VIEW.zoom);
  els.locationBanner.hidden = false;
  els.locationBanner.textContent = message;
  setStatus("empty", message);
}

function applyCurrentLocation(lat, lng, announceReady) {
  if (state.start) {
    return false;
  }
  setStart(lat, lng, "Current location", LOCATION_ZOOM);
  if (announceReady) {
    setStatus("empty", LOCATION_READY_STATUS);
  }
  return true;
}

function readCurrentLocation(onSuccess, onFailure) {
  if (!navigator.geolocation) {
    onFailure("unsupported");
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (position) => {
      onSuccess(position.coords.latitude, position.coords.longitude);
    },
    () => {
      onFailure("unavailable");
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
  );
}

function locateOnOpen() {
  if (!state.map) {
    return;
  }
  setStatus("loading", "Finding your current location…");
  readCurrentLocation(
    (lat, lng) => {
      applyCurrentLocation(lat, lng, true);
    },
    (reason) => {
      showWideFallback(reason === "unsupported" ? LOCATION_UNSUPPORTED_STATUS : LOCATION_FALLBACK_STATUS);
    },
  );
}

function perimeterBounds() {
  const bounds = new google.maps.LatLngBounds();
  if (state.start) {
    bounds.extend(state.start);
  }
  for (const shape of state.perimeter) {
    for (const point of shape.outer || []) {
      bounds.extend(point);
    }
  }
  return bounds;
}

function fitPerimeter() {
  if (!state.map || !state.perimeter.length) {
    return;
  }
  const bounds = perimeterBounds();
  if (!bounds.isEmpty()) {
    state.map.fitBounds(bounds, 36);
  }
}

function drawPolygons(polygons) {
  clearPolygons();
  state.perimeter = polygons;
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
  }
  fitPerimeter();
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
    setStatus("empty", "Choose a starting point to see how far you can travel.");
    return;
  }

  if (state.abort) {
    state.abort.abort();
  }
  const abort = new AbortController();
  state.abort = abort;
  const requestId = ++state.requestId;
  els.compute.disabled = true;
  setStatus(
    "loading",
    `Finding everywhere reachable by ${modeLabel(state.mode)} within ${formatDriveTime(minutes.minutes)}…`,
  );

  try {
    const result = await fetchDriveTimePerimeter({
      lat: state.start.lat,
      lon: state.start.lng,
      minutes: minutes.minutes,
      mode: state.mode,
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
    els.attribution.replaceChildren();
    els.attribution.append(`Map data © Google. ${result.attribution}. `);
    if (result.source === "transitous") {
      const sources = document.createElement("a");
      sources.href = "https://transitous.org/sources/";
      sources.textContent = "Transitous sources";
      els.attribution.append(sources, ". ");
    }
    const contact = document.createElement("a");
    contact.href = "https://github.com/michaelady/DriveTimeMap";
    contact.textContent = "Contact: github.com/michaelady/DriveTimeMap";
    els.attribution.append(contact, ".");
    const startLabel = state.start.label ? ` from ${state.start.label}` : "";
    const reachable = `Highlighted area is reachable by ${modeLabel(state.mode)} within ${formatDriveTime(minutes.minutes)}${startLabel}.`;
    saveStayTrip();
    setStatus("ok", `${result.note ? `${result.note} ` : ""}${reachable} Search accommodation to open stays for this area.`);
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

function hideSuggestions() {
  state.suggestions = [];
  state.suggestionIndex = -1;
  els.suggestions.hidden = true;
  els.suggestions.innerHTML = "";
  els.search.setAttribute("aria-expanded", "false");
}

function renderSuggestions(places) {
  state.suggestions = places;
  state.suggestionIndex = -1;
  els.suggestions.innerHTML = "";
  if (!places.length) {
    hideSuggestions();
    return;
  }
  places.forEach((place, index) => {
    const item = document.createElement("li");
    item.setAttribute("role", "option");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = place.label;
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      chooseSuggestion(index);
    });
    item.appendChild(button);
    els.suggestions.appendChild(item);
  });
  els.suggestions.hidden = false;
  els.search.setAttribute("aria-expanded", "true");
}

function highlightSuggestion(index) {
  const buttons = [...els.suggestions.querySelectorAll("button")];
  buttons.forEach((button, buttonIndex) => {
    button.setAttribute("aria-selected", buttonIndex === index ? "true" : "false");
  });
  state.suggestionIndex = index;
}

async function chooseSuggestion(index) {
  const suggestion = state.suggestions[index];
  if (!suggestion) {
    return;
  }
  hideSuggestions();
  els.search.value = suggestion.label;
  setStatus("loading", "Looking up that place…");
  try {
    const place = await fetchPlaceDetails(suggestion.placeId, { apiKey: state.mapsKey });
    setStart(place.lat, place.lng, place.label || suggestion.label);
    await computePerimeter();
  } catch (error) {
    setStatus("error", error.message || "Place search failed.");
  }
}

function scheduleAutocomplete() {
  window.clearTimeout(state.suggestionTimer);
  if (state.suggestionAbort) {
    state.suggestionAbort.abort();
  }
  const query = els.search.value.trim();
  if (query.length < 2 || !state.mapsKey) {
    hideSuggestions();
    return;
  }
  state.suggestionTimer = window.setTimeout(async () => {
    const abort = new AbortController();
    state.suggestionAbort = abort;
    try {
      const center = state.map ? state.map.getCenter() : null;
      const places = await autocompletePlaces(query, {
        apiKey: state.mapsKey,
        bias: center ? { lat: center.lat(), lng: center.lng() } : null,
        signal: abort.signal,
      });
      if (els.search.value.trim() === query) {
        renderSuggestions(places);
      }
    } catch (error) {
      if (abort.signal.aborted) {
        return;
      }
      hideSuggestions();
    }
  }, 250);
}

async function geocodeSearch(query) {
  return geocodeAddress(query, { apiKey: state.mapsKey });
}

function resizeMap() {
  if (!state.map || !window.google || !google.maps || !google.maps.event) {
    return;
  }
  const center = state.map.getCenter();
  const zoom = state.map.getZoom();
  google.maps.event.trigger(state.map, "resize");
  if (state.perimeter.length) {
    fitPerimeter();
    return;
  }
  if (center) {
    state.map.setCenter(center);
  }
  if (typeof zoom === "number") {
    state.map.setZoom(zoom);
  }
}

function setSettingsCollapsed(collapsed) {
  els.app.classList.toggle("settings-collapsed", collapsed);
  els.hideSettings.setAttribute("aria-expanded", collapsed ? "false" : "true");
  els.showSettings.hidden = !collapsed;
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      resizeMap();
    });
  });
  if (collapsed) {
    els.showSettings.focus();
  } else {
    els.hideSettings.focus();
  }
}

function initMap() {
  state.map = new google.maps.Map(document.getElementById("map"), {
    center: FALLBACK_VIEW.center,
    zoom: FALLBACK_VIEW.zoom,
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
  hideFallback();
  locateOnOpen();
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

function setMode(mode) {
  state.mode = mode === "bike" || mode === "transit" ? mode : "drive";
  for (const button of els.modeButtons) {
    button.setAttribute("aria-checked", button.dataset.mode === state.mode ? "true" : "false");
  }
  els.legendText.textContent = `Area reachable by ${modeLabel(state.mode)} within the chosen time`;
  if (state.abort) {
    state.abort.abort();
    state.abort = null;
  }
  state.requestId += 1;
  els.compute.disabled = false;
  clearPolygons();
}

function showIntroStep(step) {
  const walkthrough = step === "walk";
  els.introAbout.hidden = walkthrough;
  els.introWalk.hidden = !walkthrough;
  els.introBack.hidden = !walkthrough;
  els.introNext.textContent = walkthrough ? "Done" : "Next";
}

function openIntro() {
  showIntroStep("about");
  els.intro.hidden = false;
  els.intro.classList.add("open");
  els.introNext.focus();
}

function closeIntro() {
  els.intro.classList.remove("open");
  els.intro.hidden = true;
  writeStored(STORAGE_INTRO, "1");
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
  els.findStays.addEventListener("click", () => {
    openStaySearch();
  });
  for (const button of els.modeButtons) {
    button.addEventListener("click", () => {
      setMode(button.dataset.mode);
    });
  }
  els.openHelp.addEventListener("click", openIntro);
  els.introSkip.addEventListener("click", closeIntro);
  els.intro.addEventListener("click", (event) => {
    if (event.target === els.intro) {
      closeIntro();
    }
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !els.intro.hidden) {
      closeIntro();
    }
  });
  els.introBack.addEventListener("click", () => {
    showIntroStep("about");
  });
  els.introNext.addEventListener("click", () => {
    if (els.introWalk.hidden) {
      showIntroStep("walk");
    } else {
      closeIntro();
    }
  });
  els.clear.addEventListener("click", () => {
    clearStart();
  });
  els.search.addEventListener("input", () => {
    scheduleAutocomplete();
  });
  els.search.addEventListener("keydown", (event) => {
    if (els.suggestions.hidden || !state.suggestions.length) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      highlightSuggestion(Math.min(state.suggestions.length - 1, state.suggestionIndex + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      highlightSuggestion(Math.max(0, state.suggestionIndex - 1));
    } else if (event.key === "Enter" && state.suggestionIndex >= 0) {
      event.preventDefault();
      chooseSuggestion(state.suggestionIndex);
    } else if (event.key === "Escape") {
      hideSuggestions();
    }
  });
  els.search.addEventListener("blur", () => {
    window.setTimeout(hideSuggestions, 120);
  });
  els.searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    hideSuggestions();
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
      const place = await geocodeSearch(query);
      setStart(place.lat, place.lng, place.label || query);
      await computePerimeter();
    } catch (error) {
      setStatus("error", error.message || "Place search failed.");
    }
  });
  els.locate.addEventListener("click", () => {
    if (!navigator.geolocation) {
      if (!state.start) {
        showWideFallback(LOCATION_UNSUPPORTED_STATUS);
      } else {
        setStatus("error", "This browser cannot share a device location.");
      }
      return;
    }
    setStatus("loading", "Reading the device location…");
    readCurrentLocation(
      (lat, lng) => {
        setStart(lat, lng, "Current location", LOCATION_ZOOM);
        computePerimeter();
      },
      () => {
        if (!state.start) {
          showWideFallback(LOCATION_FALLBACK_STATUS);
        } else {
          setStatus("error", "Location permission was denied or the device location is unavailable.");
        }
      },
    );
  });
  els.hideSettings.addEventListener("click", () => {
    setSettingsCollapsed(true);
  });
  els.showSettings.addEventListener("click", () => {
    setSettingsCollapsed(false);
  });
  window.addEventListener("resize", () => {
    resizeMap();
  });
  if (window.ResizeObserver) {
    const mapBox = document.getElementById("map");
    new ResizeObserver(() => {
      resizeMap();
    }).observe(mapBox);
  }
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
  setMode("drive");
  syncMinutes(DEFAULT_MINUTES);
  if (readStored(STORAGE_INTRO) !== "1") {
    openIntro();
  }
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
