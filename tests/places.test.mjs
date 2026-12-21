import assert from "node:assert/strict";
import test from "node:test";
import {
  autocompletePlaces,
  fetchPlaceDetails,
  geocodeAddress,
  parseAutocompleteResponse,
  parseGeocodeResponse,
  parsePlaceDetailsResponse,
} from "../docs/js/places.js";

test("Geocoding API v4 results become a map location", () => {
  const place = parseGeocodeResponse({
    results: [
      {
        formattedAddress: "Neuchâtel, Switzerland",
        location: { latitude: 46.99, longitude: 6.93 },
      },
    ],
  });
  assert.deepEqual(place, { lat: 46.99, lng: 6.93, label: "Neuchâtel, Switzerland" });
  assert.equal(parseGeocodeResponse({ results: [] }), null);
  assert.deepEqual(
    parseGeocodeResponse({
      formattedAddress: "Neuchâtel, Switzerland",
      location: { latitude: 46.99, longitude: 6.93 },
    }),
    { lat: 46.99, lng: 6.93, label: "Neuchâtel, Switzerland" },
  );
});

test("Places API New suggestions keep the place ID and label", () => {
  const places = parseAutocompleteResponse({
    suggestions: [
      {
        placePrediction: {
          placeId: "abc",
          text: { text: "Neuchâtel, Switzerland" },
        },
      },
      { queryPrediction: { text: { text: "ignored" } } },
    ],
  });
  assert.deepEqual(places, [{ placeId: "abc", label: "Neuchâtel, Switzerland" }]);
});

test("Place Details New responses become a map location", () => {
  const place = parsePlaceDetailsResponse({
    formattedAddress: "Neuchâtel, Switzerland",
    displayName: { text: "Neuchâtel" },
    location: { latitude: 46.99, longitude: 6.93 },
  });
  assert.deepEqual(place, { lat: 46.99, lng: 6.93, label: "Neuchâtel, Switzerland" });
});

test("address search calls Geocoding API v4 and does not call the legacy geocoder", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), headers: options.headers });
    assert.match(String(url), /^https:\/\/geocode\.googleapis\.com\/v4\/geocode\/address\//);
    assert.doesNotMatch(String(url), /maps\.googleapis\.com\/maps\/api\/geocode/);
    assert.equal(options.headers["X-Goog-Api-Key"], "test-key");
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          results: [
            {
              formattedAddress: "Neuchâtel, Switzerland",
              location: { latitude: 46.99005, longitude: 6.92458 },
            },
          ],
        }),
    };
  };
  const place = await geocodeAddress("Neuchatel", { apiKey: "test-key", fetchImpl });
  assert.equal(place.label, "Neuchâtel, Switzerland");
  assert.equal(calls.length, 1);
});

test("autocomplete calls Places API New and place details resolve coordinates", async () => {
  const fetchImpl = async (url, options) => {
    const href = String(url);
    if (href === "https://places.googleapis.com/v1/places:autocomplete") {
      assert.equal(options.method, "POST");
      assert.match(options.headers["X-Goog-FieldMask"], /placePrediction/);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            suggestions: [
              { placePrediction: { placeId: "abc", text: { text: "Neuchâtel, Switzerland" } } },
            ],
          }),
      };
    }
    assert.equal(href, "https://places.googleapis.com/v1/places/abc");
    assert.match(options.headers["X-Goog-FieldMask"], /location/);
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          formattedAddress: "Neuchâtel, Switzerland",
          location: { latitude: 46.99, longitude: 6.93 },
        }),
    };
  };

  const suggestions = await autocompletePlaces("Neuch", { apiKey: "test-key", fetchImpl });
  assert.equal(suggestions[0].placeId, "abc");
  const place = await fetchPlaceDetails("abc", { apiKey: "test-key", fetchImpl });
  assert.equal(place.lat, 46.99);
  assert.equal(place.lng, 6.93);
});

test("a denied legacy-style error is surfaced instead of inventing a location", async () => {
  await assert.rejects(
    () =>
      geocodeAddress("Neuchatel", {
        apiKey: "test-key",
        fetchImpl: async () => ({
          ok: false,
          status: 403,
          text: async () =>
            JSON.stringify({
              error: { message: "You must enable Billing on the Google Cloud Project" },
            }),
        }),
      }),
    /Billing/,
  );
});
