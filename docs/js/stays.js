import {
  applyStayFilters,
  areaLinks,
  boundsOfPolygons,
  defaultStayDates,
  enrichStay,
  facilityLabel,
  insetRingTowardStart,
  normalizeTrip,
  searchAccommodations,
  validateStayDates,
} from "./accommodation.js";
import { fetchDriveTimePerimeter, formatDriveTime, modeLabel, normalizeMode } from "./isochrone.js";
import { geocodeAddress } from "./places.js";
import { lookupAreaPlaces, matchPlace, placePhotoUrl } from "./stay-places.js";
import { osmTile, resolveStayPhotos } from "./stay-photos.js";

const STORAGE_MAPS = "drivetimemap.googleMapsApiKey";
const STORAGE_TRIP = "drivetimemap.stayTrip";
const FALLBACK_VIEW = { center: { lat: 20, lng: 0 }, zoom: 2 };

const state = {
  map: null,
  mapsKey: "",
  start: null,
  mode: "drive",
  minutes: 15,
  polygons: [],
  mapPolygons: [],
  bandPolygons: [],
  markers: [],
  startMarker: null,
  inside: [],
  shown: [],
  selectedId: "",
  areaMode: "full",
  trip: normalizeTrip({ adults: 2, children: 0, rooms: 1, ...defaultStayDates() }),
  info: null,
  searchAbort: null,
  photoAbort: null,
};

const els = {
  summary: document.getElementById("trip-summary"),
  form: document.getElementById("stay-search"),
  checkin: document.getElementById("checkin"),
  checkout: document.getElementById("checkout"),
  adults: document.getElementById("adults-value"),
  children: document.getElementById("children-value"),
  rooms: document.getElementById("rooms-value"),
  childAges: document.getElementById("child-ages"),
  start: document.getElementById("stay-start"),
  mode: document.getElementById("stay-mode"),
  minutes: document.getElementById("stay-minutes"),
  updateArea: document.getElementById("update-area"),
  full: document.getElementById("mode-full"),
  periphery: document.getElementById("mode-periphery"),
  types: document.getElementById("stay-types"),
  keyword: document.getElementById("stay-keyword"),
  sort: document.getElementById("stay-sort"),
  facilities: document.getElementById("facility-filters"),
  status: document.getElementById("stay-status"),
  cards: document.getElementById("stay-cards"),
  areaLinks: document.getElementById("area-links"),
  areaNote: document.getElementById("area-note"),
  mapFallback: document.getElementById("map-fallback"),
  filters: document.getElementById("filters"),
  toggleFilters: document.getElementById("toggle-filters"),
};

function setStatus(kind, message) {
  els.status.dataset.kind = kind;
  els.status.textContent = message;
}

function readStored(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function configuredMapsKey() {
  const stored = readStored(STORAGE_MAPS).trim();
  if (stored) {
    return stored;
  }
  const published = window.DRIVE_TIME_CONFIG || {};
  return String(published.googleMapsApiKey || "").trim();
}

function readTripContext() {
  try {
    const raw = sessionStorage.getItem(STORAGE_TRIP);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeTripContext() {
  try {
    sessionStorage.setItem(
      STORAGE_TRIP,
      JSON.stringify({
        start: state.start,
        mode: state.mode,
        minutes: state.minutes,
        polygons: state.polygons,
      }),
    );
  } catch {
    // The stays page can still recompute the area from the URL.
  }
}

function readUrlContext() {
  const params = new URLSearchParams(window.location.search);
  const lat = Number(params.get("lat"));
  const lng = Number(params.get("lng"));
  const minutes = Number(params.get("minutes"));
  return {
    start: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, label: params.get("label") || "" } : null,
    mode: params.get("mode") ? normalizeMode(params.get("mode")) : "",
    minutes: Number.isFinite(minutes) ? minutes : 0,
  };
}

function selectedValues(container) {
  return [...container.querySelectorAll("input:checked")].map((input) => input.value);
}

function renderGuestValues() {
  els.adults.textContent = String(state.trip.adults);
  els.children.textContent = String(state.trip.children);
  els.rooms.textContent = String(state.trip.rooms);
  els.childAges.replaceChildren();
  if (!state.trip.children) {
    els.childAges.hidden = true;
    return;
  }
  els.childAges.hidden = false;
  state.trip.childAges.forEach((age, index) => {
    const label = document.createElement("label");
    label.textContent = `Child ${index + 1} age`;
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.max = "17";
    input.value = String(age);
    input.addEventListener("change", () => {
      state.trip.childAges[index] = Math.max(0, Math.min(17, Number(input.value) || 0));
      refreshLinks();
    });
    label.appendChild(input);
    els.childAges.appendChild(label);
  });
}

function readDates() {
  state.trip = normalizeTrip({
    ...state.trip,
    checkin: els.checkin.value,
    checkout: els.checkout.value,
  });
}

function updateSummary() {
  const place = state.start && state.start.label ? state.start.label : "the chosen start";
  if (!state.start) {
    els.summary.textContent = "Choose a start on the map page, or enter one here.";
    return;
  }
  els.summary.textContent = `${place} · ${modeLabel(state.mode)} · ${formatDriveTime(state.minutes)}`;
  els.areaNote.textContent = state.polygons.length
    ? "Listings are kept only when their coordinates fall inside this reachable perimeter."
    : "Draw or update the reachable area before searching.";
}

function clearMapShapes() {
  for (const polygon of state.mapPolygons) {
    polygon.setMap(null);
  }
  for (const polygon of state.bandPolygons) {
    polygon.setMap(null);
  }
  for (const marker of state.markers) {
    marker.setMap(null);
  }
  if (state.startMarker) {
    state.startMarker.setMap(null);
    state.startMarker = null;
  }
  state.mapPolygons = [];
  state.bandPolygons = [];
  state.markers = [];
  if (state.info) {
    state.info.close();
  }
}

function drawArea() {
  if (!state.map) {
    return;
  }
  clearMapShapes();
  const bounds = new google.maps.LatLngBounds();
  if (state.start) {
    bounds.extend(state.start);
    state.startMarker = new google.maps.Marker({
      map: state.map,
      position: state.start,
      title: state.start.label || "Start",
    });
  }
  for (const shape of state.polygons) {
    const polygon = new google.maps.Polygon({
      map: state.map,
      paths: [shape.outer, ...(shape.holes || [])],
      strokeColor: "#0f766e",
      strokeOpacity: 0.95,
      strokeWeight: 2,
      fillColor: "#0f766e",
      fillOpacity: state.areaMode === "periphery" ? 0.08 : 0.22,
      clickable: false,
    });
    state.mapPolygons.push(polygon);
    for (const point of shape.outer || []) {
      bounds.extend(point);
    }
    if (state.areaMode === "periphery" && state.start) {
      const inset = insetRingTowardStart(shape.outer, state.start);
      if (inset.length >= 3) {
        const band = new google.maps.Polygon({
          map: state.map,
          paths: [shape.outer, inset],
          strokeColor: "#c9840a",
          strokeOpacity: 0.9,
          strokeWeight: 1,
          fillColor: "#c9840a",
          fillOpacity: 0.28,
          clickable: false,
        });
        state.bandPolygons.push(band);
      }
    }
  }
  if (!bounds.isEmpty()) {
    state.map.fitBounds(bounds, 36);
  }
}

function addLink(container, href, label) {
  if (!href) {
    return;
  }
  const link = document.createElement("a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label;
  link.addEventListener("click", (event) => event.stopPropagation());
  container.appendChild(link);
}

function renderAreaLinks(links) {
  els.areaLinks.replaceChildren();
  if (!links) {
    els.areaLinks.hidden = true;
    return;
  }
  addLink(els.areaLinks, links.booking, "Booking.com area");
  addLink(els.areaLinks, links.airbnb, "Airbnb area");
  addLink(els.areaLinks, links.googleHotels, "Google Hotels area");
  els.areaLinks.hidden = false;
}

function photoBlock(stay) {
  const wrap = document.createElement("div");
  wrap.className = "stay-photo";
  if (stay.photoUrl) {
    const image = document.createElement("img");
    image.src = stay.photoUrl;
    image.alt = `${stay.name} photo from ${stay.photoSource || "a public source"}`;
    image.loading = "lazy";
    wrap.appendChild(image);
    return wrap;
  }
  const tile = osmTile(stay.lat, stay.lng);
  const thumb = document.createElement("div");
  thumb.className = "stay-map-thumb";
  const image = document.createElement("img");
  image.src = tile.url;
  image.alt = `Map thumbnail for ${stay.name}`;
  image.loading = "lazy";
  const pin = document.createElement("span");
  pin.className = "stay-map-pin";
  pin.style.left = `${tile.pinX}%`;
  pin.style.top = `${tile.pinY}%`;
  const label = document.createElement("span");
  label.className = "stay-map-label";
  label.textContent = "Map · no photo";
  thumb.append(image, pin, label);
  wrap.appendChild(thumb);
  return wrap;
}

function renderCards() {
  els.cards.replaceChildren();
  for (const stay of state.shown) {
    const card = document.createElement("article");
    card.className = "stay-card";
    card.dataset.stayId = stay.id;
    card.setAttribute("aria-selected", stay.id === state.selectedId ? "true" : "false");
    card.tabIndex = 0;
    const body = document.createElement("div");
    body.className = "stay-card-body";
    const title = document.createElement("h2");
    title.textContent = stay.name;
    const meta = document.createElement("p");
    meta.textContent = [
      stay.typeLabel,
      stay.stars ? `${stay.stars} stars` : "",
      stay.address || stay.area,
      stay.fromStart,
      stay.toEdge,
    ]
      .filter(Boolean)
      .join(" · ");
    body.append(title, meta);
    if (Number.isFinite(stay.googleRating)) {
      const rating = document.createElement("p");
      const reviews = Number.isFinite(stay.googleReviewCount) ? ` · ${stay.googleReviewCount} Google reviews` : "";
      rating.textContent = `Google rating ${stay.googleRating.toFixed(1)}${reviews}`;
      body.appendChild(rating);
    }
    if (stay.description) {
      const description = document.createElement("p");
      description.textContent = stay.description;
      body.appendChild(description);
    }
    if (stay.phone) {
      const phone = document.createElement("p");
      phone.textContent = stay.phone;
      body.appendChild(phone);
    }
    if (stay.facilities && stay.facilities.length) {
      const badges = document.createElement("div");
      badges.className = "facility-badges";
      for (const facility of stay.facilities) {
        const badge = document.createElement("span");
        badge.textContent = facilityLabel(facility);
        badges.appendChild(badge);
      }
      body.appendChild(badges);
    }
    const source = document.createElement("p");
    source.textContent = stay.photoSource ? `Photo: ${stay.photoSource}` : "Map thumbnail · no photo found";
    body.appendChild(source);
    const links = document.createElement("div");
    links.className = "stay-links";
    addLink(links, stay.links.booking, "Booking.com");
    addLink(links, stay.links.airbnb, "Airbnb");
    addLink(links, stay.links.googleHotels, "Google Hotels");
    addLink(links, stay.links.googleMaps, "Google Maps");
    addLink(links, stay.links.website, "Property website");
    body.appendChild(links);
    card.append(photoBlock(stay), body);
    const choose = () => selectStay(stay.id, true);
    card.addEventListener("click", choose);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        choose();
      }
    });
    els.cards.appendChild(card);
  }
}

function renderMarkers() {
  for (const marker of state.markers) {
    marker.setMap(null);
  }
  state.markers = [];
  if (!state.map) {
    return;
  }
  for (const stay of state.shown) {
    const marker = new google.maps.Marker({
      map: state.map,
      position: { lat: stay.lat, lng: stay.lng },
      title: stay.name,
      icon: {
        path: google.maps.SymbolPath.CIRCLE,
        scale: 7,
        fillColor: "#c9840a",
        fillOpacity: 1,
        strokeColor: "#1b1404",
        strokeWeight: 1,
      },
    });
    marker.stayId = stay.id;
    marker.addListener("click", () => selectStay(stay.id, false));
    state.markers.push(marker);
  }
}

function selectStay(stayId, pan) {
  state.selectedId = stayId;
  for (const card of els.cards.querySelectorAll(".stay-card")) {
    card.setAttribute("aria-selected", card.dataset.stayId === stayId ? "true" : "false");
  }
  const stay = state.shown.find((item) => item.id === stayId);
  const marker = state.markers.find((item) => item.stayId === stayId);
  if (!stay || !marker || !state.map) {
    return;
  }
  if (pan) {
    state.map.panTo({ lat: stay.lat, lng: stay.lng });
  }
  if (!state.info) {
    state.info = new google.maps.InfoWindow({ maxWidth: 280 });
  }
  const content = document.createElement("div");
  content.className = "stay-info";
  content.textContent = `${stay.name} · ${stay.typeLabel}`;
  state.info.setContent(content);
  state.info.open({ map: state.map, anchor: marker });
  const card = els.cards.querySelector(`[data-stay-id="${CSS.escape(stay.id)}"]`);
  if (card) {
    card.scrollIntoView({ block: "nearest" });
  }
}

function currentFilters() {
  return {
    typeIds: selectedValues(els.types),
    facilities: selectedValues(els.facilities),
    keyword: els.keyword.value,
    areaMode: state.areaMode,
    sort: els.sort.value,
  };
}

function refreshLinks() {
  const dateError = validateStayDates(els.checkin.value, els.checkout.value);
  if (dateError) {
    setStatus("error", dateError);
    return false;
  }
  readDates();
  state.inside = state.inside.map((stay) => enrichStay(stay, state.start, state.polygons, state.trip));
  applyVisibleResults();
  return true;
}

function applyVisibleResults() {
  const matched = applyStayFilters(state.inside, currentFilters());
  state.shown = matched.slice(0, 120).map((stay) => enrichStay(stay, state.start, state.polygons, state.trip));
  renderCards();
  renderMarkers();
  renderAreaLinks(areaLinks(boundsOfPolygons(state.polygons), state.start, state.trip));
  if (!state.inside.length) {
    return;
  }
  const modeText = state.areaMode === "periphery" ? "on the periphery" : "inside the reachable area";
  const extra = matched.length > state.shown.length ? ` Showing the first ${state.shown.length}.` : "";
  setStatus(
    matched.length ? "ok" : "empty",
    matched.length
      ? `${matched.length} accommodation${matched.length === 1 ? "" : "s"} ${modeText}.${extra} Pins are from OpenStreetMap. Live prices open on the accommodation sites.`
      : `No OpenStreetMap accommodations match these filters ${modeText}.`,
  );
}

async function loadPhotos() {
  if (state.photoAbort) {
    state.photoAbort.abort();
  }
  const abort = new AbortController();
  state.photoAbort = abort;
  try {
    const taggedPhotos = await resolveStayPhotos(state.shown, { signal: abort.signal, includePublicSearch: false });
    if (abort.signal.aborted) {
      return;
    }
    const applyTagged = (stay) => {
      const photo = taggedPhotos.get(stay.id);
      if (photo) {
        stay.photoUrl = photo.url;
        stay.photoSource = photo.source;
      }
    };
    state.shown.forEach(applyTagged);
    state.inside.forEach(applyTagged);
    renderCards();
    const photos = await resolveStayPhotos(state.shown, { signal: abort.signal });
    if (abort.signal.aborted) {
      return;
    }
    let places = [];
    try {
      places = await lookupAreaPlaces({
        start: state.start,
        bounds: boundsOfPolygons(state.polygons),
        apiKey: state.mapsKey,
        signal: abort.signal,
      });
    } catch {
      places = [];
    }
    if (abort.signal.aborted) {
      return;
    }
    const applyPhoto = (stay) => {
      const photo = photos.get(stay.id);
      if (photo) {
        stay.photoUrl = photo.url;
        stay.photoSource = photo.source;
      }
      const place = matchPlace(stay, places);
      if (place) {
        if (Number.isFinite(place.rating)) {
          stay.googleRating = place.rating;
        }
        if (Number.isFinite(place.reviewCount)) {
          stay.googleReviewCount = place.reviewCount;
        }
        stay.placePhotoName = place.photoName || "";
      }
    };
    state.shown.forEach(applyPhoto);
    state.inside.forEach(applyPhoto);
    renderCards();
    const visiblePhotoCards = [...els.cards.querySelectorAll(".stay-card")].slice(0, 8);
    for (const card of visiblePhotoCards) {
      const stay = state.shown.find((item) => item.id === card.dataset.stayId);
      if (!stay || stay.photoUrl || !stay.placePhotoName) {
        continue;
      }
      try {
        const url = await placePhotoUrl(stay.placePhotoName, state.mapsKey, fetch, abort.signal);
        if (url) {
          stay.photoUrl = url;
          stay.photoSource = "Google Places";
          const inside = state.inside.find((item) => item.id === stay.id);
          if (inside) {
            inside.photoUrl = url;
            inside.photoSource = "Google Places";
          }
        }
      } catch {
        break;
      }
    }
    if (!abort.signal.aborted) {
      renderCards();
    }
  } catch {
    // Cards keep the labeled map preview when photo lookup fails.
  }
}

async function runSearch() {
  if (!state.polygons.length) {
    setStatus("empty", "Draw a reachable area before searching for accommodation.");
    return;
  }
  if (!selectedValues(els.types).length) {
    setStatus("error", "Choose at least one accommodation type.");
    return;
  }
  const dateError = validateStayDates(els.checkin.value, els.checkout.value);
  if (dateError) {
    setStatus("error", dateError);
    return;
  }
  readDates();
  if (state.searchAbort) {
    state.searchAbort.abort();
  }
  const abort = new AbortController();
  state.searchAbort = abort;
  setStatus("loading", "Searching for accommodation inside the reachable area…");
  try {
    const result = await searchAccommodations({
      polygons: state.polygons,
      start: state.start,
      typeIds: ["hotel", "guesthouse", "apartment", "hostel", "chalet"],
      trip: state.trip,
      signal: abort.signal,
    });
    if (abort.signal.aborted) {
      return;
    }
    state.inside = result.inside;
    applyVisibleResults();
    await loadPhotos();
  } catch (error) {
    if (abort.signal.aborted) {
      return;
    }
    state.inside = [];
    state.shown = [];
    renderCards();
    renderMarkers();
    setStatus("error", error && error.message ? error.message : "Could not search for accommodation.");
  }
}

async function updateArea() {
  const minutes = Number(els.minutes.value);
  if (!Number.isFinite(minutes) || minutes < 5 || minutes > 600) {
    setStatus("error", "Travel time must be from 5 minutes to 10 hours.");
    return;
  }
  const query = els.start.value.trim();
  try {
    if (query && (!state.start || query !== (state.start.label || ""))) {
      if (!state.mapsKey) {
        setStatus("error", "A Google Maps API key is needed to look up a new start.");
        return;
      }
      setStatus("loading", "Looking up that start…");
      const place = await geocodeAddress(query, { apiKey: state.mapsKey });
      state.start = { lat: place.lat, lng: place.lng, label: place.label || query };
    }
    if (!state.start) {
      setStatus("empty", "Choose a starting point before updating the reachable area.");
      return;
    }
    state.mode = normalizeMode(els.mode.value);
    state.minutes = Math.round(minutes);
    setStatus("loading", `Finding the reachable area by ${modeLabel(state.mode)}…`);
    const result = await fetchDriveTimePerimeter({
      lat: state.start.lat,
      lon: state.start.lng,
      minutes: state.minutes,
      mode: state.mode,
    });
    state.polygons = result.polygons;
    writeTripContext();
    updateSummary();
    drawArea();
    await runSearch();
  } catch (error) {
    setStatus("error", error && error.message ? error.message : "Could not update the reachable area.");
  }
}

function setAreaMode(mode) {
  state.areaMode = mode === "periphery" ? "periphery" : "full";
  els.full.setAttribute("aria-checked", state.areaMode === "full" ? "true" : "false");
  els.periphery.setAttribute("aria-checked", state.areaMode === "periphery" ? "true" : "false");
  drawArea();
  if (state.inside.length) {
    applyVisibleResults();
    loadPhotos();
  }
}

function activeFilterCount() {
  let count = 0;
  if (state.areaMode === "periphery") {
    count += 1;
  }
  const types = selectedValues(els.types);
  if (types.length !== 5) {
    count += 1;
  }
  count += selectedValues(els.facilities).length;
  if (els.keyword.value.trim()) {
    count += 1;
  }
  if (els.sort.value !== "distance") {
    count += 1;
  }
  return count;
}

function setFiltersOpen(open) {
  els.filters.hidden = !open;
  els.toggleFilters.setAttribute("aria-expanded", open ? "true" : "false");
  const count = activeFilterCount();
  els.toggleFilters.textContent = open ? "Hide filters" : count ? `Filters (${count})` : "Filters";
}

function bindUi() {
  const dates = defaultStayDates();
  els.checkin.value = dates.checkin;
  els.checkout.value = dates.checkout;
  renderGuestValues();
  setFiltersOpen(window.innerWidth > 1100);
  els.toggleFilters.addEventListener("click", () => {
    setFiltersOpen(els.filters.hidden);
  });

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!refreshLinks()) {
      return;
    }
    runSearch();
  });
  for (const button of document.querySelectorAll(".stepper")) {
    button.addEventListener("click", () => {
      const field = button.dataset.step;
      const delta = Number(button.dataset.delta);
      const next = { ...state.trip, [field]: state.trip[field] + delta };
      state.trip = normalizeTrip({ ...next, checkin: els.checkin.value, checkout: els.checkout.value });
      renderGuestValues();
      refreshLinks();
    });
  }
  els.full.addEventListener("click", () => {
    setAreaMode("full");
    setFiltersOpen(!els.filters.hidden);
  });
  els.periphery.addEventListener("click", () => {
    setAreaMode("periphery");
    setFiltersOpen(!els.filters.hidden);
  });
  els.updateArea.addEventListener("click", () => updateArea());
  for (const input of [...els.types.querySelectorAll("input"), ...els.facilities.querySelectorAll("input")]) {
    input.addEventListener("change", () => {
      setFiltersOpen(!els.filters.hidden);
      if (state.inside.length) {
        applyVisibleResults();
        loadPhotos();
      }
    });
  }
  els.keyword.addEventListener("input", () => {
    setFiltersOpen(!els.filters.hidden);
    if (state.inside.length) {
      applyVisibleResults();
    }
  });
  els.sort.addEventListener("change", () => {
    setFiltersOpen(!els.filters.hidden);
    if (state.inside.length) {
      applyVisibleResults();
    }
  });
  els.checkin.addEventListener("change", refreshLinks);
  els.checkout.addEventListener("change", refreshLinks);
  window.addEventListener("resize", () => {
    if (!state.map || !window.google || !google.maps) {
      return;
    }
    google.maps.event.trigger(state.map, "resize");
    drawArea();
    renderMarkers();
  });
}

function loadGoogleMaps(apiKey) {
  return new Promise((resolve, reject) => {
    if (window.google && window.google.maps) {
      resolve();
      return;
    }
    const callbackName = "__driveTimeStaysReady";
    window[callbackName] = () => resolve();
    window.gm_authFailure = () => {
      reject(new Error("Google rejected this Maps API key. Check the key and its website restrictions."));
    };
    const script = document.createElement("script");
    const params = new URLSearchParams({ key: apiKey, callback: callbackName, v: "weekly" });
    script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
    script.async = true;
    script.onerror = () => reject(new Error("Could not load the Google Maps script."));
    document.head.appendChild(script);
  });
}

async function boot() {
  bindUi();
  const stored = readTripContext();
  const fromUrl = readUrlContext();
  state.start = (stored && stored.start) || fromUrl.start;
  state.mode = normalizeMode((stored && stored.mode) || fromUrl.mode || "drive");
  state.minutes = (stored && stored.minutes) || fromUrl.minutes || 15;
  state.polygons = stored && Array.isArray(stored.polygons) ? stored.polygons : [];
  if (state.start) {
    els.start.value = state.start.label || "";
  }
  els.mode.value = state.mode;
  els.minutes.value = String(state.minutes);
  updateSummary();

  state.mapsKey = configuredMapsKey();
  if (!state.mapsKey) {
    els.mapFallback.hidden = false;
    setStatus("error", "Add a Google Maps API key on the map page before the stays map can load.");
    return;
  }
  try {
    await loadGoogleMaps(state.mapsKey);
    state.map = new google.maps.Map(document.getElementById("map"), {
      center: state.start || FALLBACK_VIEW.center,
      zoom: state.start ? 12 : FALLBACK_VIEW.zoom,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: true,
      clickableIcons: false,
    });
  } catch (error) {
    els.mapFallback.hidden = false;
    els.mapFallback.textContent = error.message || "Google Maps could not be loaded.";
  }

  if (!state.polygons.length && state.start) {
    await updateArea();
    return;
  }
  drawArea();
  if (state.polygons.length) {
    await runSearch();
  } else {
    setStatus("empty", "Open the map, draw a reachable area, then return here to search stays.");
  }
}

boot();
