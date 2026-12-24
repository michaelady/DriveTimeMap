import assert from "node:assert/strict";
import test from "node:test";
import {
  areaLinks,
  boundsOfPolygons,
  buildOverpassQuery,
  filterStaysInside,
  pointInPolygons,
  searchAccommodations,
  stayLinks,
  staysFromOverpass,
} from "../docs/js/accommodation.js";

const square = {
  outer: [
    { lat: 44.4, lng: 26.0 },
    { lat: 44.4, lng: 26.2 },
    { lat: 44.5, lng: 26.2 },
    { lat: 44.5, lng: 26.0 },
    { lat: 44.4, lng: 26.0 },
  ],
  holes: [
    [
      { lat: 44.44, lng: 26.09 },
      { lat: 44.44, lng: 26.11 },
      { lat: 44.46, lng: 26.11 },
      { lat: 44.46, lng: 26.09 },
      { lat: 44.44, lng: 26.09 },
    ],
  ],
};

test("point-in-polygon keeps a stay inside the ring and rejects a hole or a bounding-box miss", () => {
  assert.equal(pointInPolygons(44.42, 26.05, [square]), true);
  assert.equal(pointInPolygons(44.45, 26.1, [square]), false);
  assert.equal(pointInPolygons(44.42, 26.3, [square]), false);
  assert.equal(pointInPolygons(44.39, 26.1, [square]), false);
});

test("Overpass results become stays and only coordinates inside the perimeter are kept", () => {
  const stays = staysFromOverpass({
    elements: [
      {
        type: "node",
        id: 1,
        lat: 44.42,
        lon: 26.05,
        tags: {
          name: "River Hotel",
          tourism: "hotel",
          stars: "4",
          website: "river.example",
          "addr:street": "Strada Mare",
          "addr:city": "Bucharest",
        },
      },
      {
        type: "way",
        id: 2,
        center: { lat: 44.45, lon: 26.1 },
        tags: { name: "Hole Hostel", tourism: "hostel" },
      },
      {
        type: "node",
        id: 3,
        lat: 44.42,
        lon: 26.3,
        tags: { name: "Outside Inn", tourism: "guest_house" },
      },
    ],
  });
  assert.equal(stays.length, 3);
  assert.equal(stays[0].website, "https://river.example");
  assert.match(stays[0].address, /Strada Mare/);
  const inside = filterStaysInside(stays, [square], "");
  assert.deepEqual(
    inside.map((stay) => stay.name),
    ["River Hotel"],
  );
  assert.equal(filterStaysInside(stays, [square], "river").length, 1);
  assert.equal(filterStaysInside(stays, [square], "hostel").length, 0);
});

test("listing links open the accommodation sites and do not invent a price", () => {
  const links = stayLinks({
    name: "River Hotel",
    area: "Bucharest",
    lat: 44.42,
    lng: 26.05,
    website: "https://river.example",
  });
  assert.equal(links.website, "https://river.example");
  assert.match(links.booking, /^https:\/\/www\.booking\.com\/searchresults\.html\?ss=/);
  assert.match(links.airbnb, /^https:\/\/www\.airbnb\.com\/s\/homes\?query=/);
  assert.match(links.googleMaps, /google\.com\/maps\/search/);
  assert.match(links.googleHotels, /google\.com\/maps\/search/);
  assert.doesNotMatch(JSON.stringify(links), /price|€|\$\d/);

  const bounds = boundsOfPolygons([square]);
  const area = areaLinks(bounds, { lat: 44.42, lng: 26.05 });
  assert.match(area.booking, /bounding_box_north=/);
  assert.match(area.airbnb, /search_by_map=true/);
  assert.match(area.googleHotels, /maps\/search\/hotels/);
});

test("accommodation search filters Overpass results to the perimeter", async () => {
  const query = buildOverpassQuery({
    bounds: boundsOfPolygons([square]),
    typeIds: ["hotel"],
    keyword: "River",
  });
  assert.match(query, /tourism/);
  assert.match(query, /River/);

  const result = await searchAccommodations({
    polygons: [square],
    start: { lat: 44.42, lng: 26.05 },
    typeIds: ["hotel"],
    fetchImpl: async (url, options) => {
      assert.match(String(url), /overpass/);
      assert.match(String(options.body), /hotel/);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            elements: [
              { type: "node", id: 1, lat: 44.42, lon: 26.05, tags: { name: "River Hotel", tourism: "hotel" } },
              { type: "node", id: 2, lat: 44.7, lon: 26.05, tags: { name: "Far Hotel", tourism: "hotel" } },
            ],
          }),
      };
    },
  });
  assert.equal(result.totalInside, 1);
  assert.equal(result.stays[0].name, "River Hotel");
  assert.match(result.stays[0].fromStart, /start/);
});

test("accommodation search asks for a perimeter first", async () => {
  await assert.rejects(
    () => searchAccommodations({ polygons: [], fetchImpl: async () => ({}) }),
    /reachable area/,
  );
});
