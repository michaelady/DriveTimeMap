import assert from "node:assert/strict";
import test from "node:test";
import {
  applyStayFilters,
  areaLinks,
  boundsOfPolygons,
  buildOverpassQuery,
  defaultStayDates,
  enrichStay,
  facilitiesFromTags,
  filterStaysInside,
  isOnPeriphery,
  pointInPolygons,
  searchAccommodations,
  stayLinks,
  staysFromOverpass,
  validateStayDates,
} from "../docs/js/accommodation.js";
import { commonsCategoryTitle, commonsFileTitle, namesClose, namesMatch, osmTile, photoCandidateOk } from "../docs/js/stay-photos.js";
import { matchPlace } from "../docs/js/stay-places.js";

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
  assert.match(links.googleHotels, /google\.com\/travel\/hotels/);
  assert.match(links.googleHotels, /dates=/);
  assert.match(links.booking, /checkin=/);
  assert.match(links.booking, /group_adults=2/);
  assert.match(links.airbnb, /adults=2/);
  assert.doesNotMatch(JSON.stringify(links), /price|€|\$\d/);

  const bounds = boundsOfPolygons([square]);
  const area = areaLinks(bounds, { lat: 44.42, lng: 26.05 }, {
    checkin: "2026-12-26",
    checkout: "2026-12-28",
    adults: 2,
    children: 1,
    rooms: 1,
    childAges: [8],
  });
  assert.match(area.booking, /bounding_box_north=/);
  assert.match(area.booking, /checkin=2026-12-26/);
  assert.match(area.booking, /group_children=1/);
  assert.match(area.airbnb, /search_by_map=true/);
  assert.match(area.airbnb, /checkout=2026-12-28/);
  assert.match(area.googleHotels, /travel\/hotels/);
  assert.match(area.googleHotels, /rooms=1/);
});

test("facility tags, dates, and periphery filtering use real geometry", () => {
  assert.deepEqual(
    facilitiesFromTags({ internet_access: "wlan", parking: "yes", wheelchair: "limited" }),
    ["wifi", "parking", "wheelchair"],
  );
  assert.equal(validateStayDates("2026-12-28", "2026-12-26"), "Check-out must be after check-in.");
  const dates = defaultStayDates(new Date("2026-12-25T12:00:00Z"));
  assert.equal(dates.checkin, "2026-12-26");
  assert.equal(dates.checkout, "2026-12-28");

  const start = { lat: 44.45, lng: 26.1 };
  const center = enrichStay({ lat: 44.45, lng: 26.1, name: "Center", tourism: "hotel", facilities: [] }, start, [square]);
  const edge = enrichStay({ lat: 44.492, lng: 26.1, name: "Edge", tourism: "hotel", facilities: ["wifi"] }, start, [square]);
  assert.equal(isOnPeriphery(center, start, [square]), false);
  assert.equal(isOnPeriphery(edge, start, [square]), true);
  assert.equal(applyStayFilters([center, edge], { areaMode: "periphery" }).map((stay) => stay.name).join(","), "Edge");
  assert.equal(applyStayFilters([center, edge], { facilities: ["wifi"] }).length, 1);
  assert.equal(commonsFileTitle("File:Hotel.jpg"), "File:Hotel.jpg");
  assert.equal(commonsCategoryTitle("Category:Hotel Lido"), "Category:Hotel Lido");
  assert.equal(namesMatch("Hôtel DuPeyrou", "Hôtel DuPeyrou"), true);
  assert.equal(namesMatch("La Nouvelle Plage", "Estavayer-le-Lac"), false);
  assert.equal(namesMatch("Unnamed campsite", "Camping Paradis-Plage"), false);
  assert.equal(namesMatch("Neuchâtel City Hotel", "Château de Neuchâtel"), false);
  assert.equal(namesMatch("Sleep-in de Neuchâtel", "Villa de Pury"), false);
  assert.equal(namesClose("Beaulac", "Hôtel Beaulac"), true);
  assert.equal(photoCandidateOk("Hotel Casa Capșa", "Casa Capșa", "Historic restaurant in Bucharest, Romania"), false);
  assert.equal(photoCandidateOk("Port-Conty", "Port Conty, Neolithic lakeside settlement", "archaeological site in Saint-Aubin-Sauges"), false);
  assert.equal(photoCandidateOk("InterContinental Athénée Palace Bucharest, by IHG", "InterContinental Athenee Palace Bucharest", "Historic luxury hotel in Bucharest, Romania"), true);
  const tile = osmTile(46.8557, 6.8469);
  assert.match(tile.url, /^https:\/\/tile\.openstreetmap\.org\/15\/\d+\/\d+\.png$/);
  assert.equal(
    matchPlace(
      { name: "Hôtel Beaulac", lat: 46.992, lng: 6.931 },
      [{ name: "Hôtel Beaulac", lat: 46.9921, lng: 6.9312, rating: 4.4 }],
    ).rating,
    4.4,
  );
  assert.equal(
    matchPlace(
      { name: "Hôtel Beaulac", lat: 46.992, lng: 6.931 },
      [{ name: "Unrelated Castle", lat: 46.9921, lng: 6.9312, rating: 4.1 }],
    ),
    null,
  );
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
