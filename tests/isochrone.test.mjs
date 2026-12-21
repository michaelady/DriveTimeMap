import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MINUTES,
  MAX_MINUTES,
  MIN_MINUTES,
  boundaryFromSamples,
  buildOrsRequest,
  buildSampleGrid,
  buildValhallaRequest,
  convexHull,
  combineHoursAndMinutes,
  fetchDriveTimePerimeter,
  formatDriveTime,
  normalizeMinutes,
  polygonsFromGeoJson,
} from "../docs/js/isochrone.js";

test("default driving time is 15 minutes and the allowed range is 5 minutes to 10 hours", () => {
  assert.equal(DEFAULT_MINUTES, 15);
  assert.equal(MIN_MINUTES, 5);
  assert.equal(MAX_MINUTES, 600);
  assert.deepEqual(normalizeMinutes("15"), { ok: true, minutes: 15 });
  assert.deepEqual(normalizeMinutes("600"), { ok: true, minutes: 600 });
  assert.equal(normalizeMinutes("4").ok, false);
  assert.equal(normalizeMinutes("601").ok, false);
  assert.equal(normalizeMinutes("abc").ok, false);
  assert.deepEqual(combineHoursAndMinutes("2", "0"), { ok: true, minutes: 120 });
  assert.deepEqual(combineHoursAndMinutes("10", "0"), { ok: true, minutes: 600 });
  assert.equal(combineHoursAndMinutes("10", "1").ok, false);
  assert.equal(formatDriveTime(15), "15 minutes");
  assert.equal(formatDriveTime(120), "2 hours");
  assert.equal(formatDriveTime(135), "2 hours 15 minutes");
});

test("Valhalla and OpenRouteService requests use driving costing and seconds or minutes correctly", () => {
  assert.deepEqual(buildValhallaRequest(44.4268, 26.1025, 15), {
    locations: [{ lat: 44.4268, lon: 26.1025 }],
    costing: "auto",
    contours: [{ time: 15 }],
    polygons: true,
    denoise: 0.35,
    generalize: 40,
  });
  assert.deepEqual(buildOrsRequest(44.4268, 26.1025, 15), {
    locations: [[26.1025, 44.4268]],
    range: [900],
    range_type: "time",
    smoothing: 0.2,
  });
});

test("GeoJSON polygons and multipolygons become Google Maps paths", () => {
  const polygon = polygonsFromGeoJson({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [26.1, 44.4],
              [26.2, 44.4],
              [26.2, 44.5],
              [26.1, 44.4],
            ],
            [
              [26.14, 44.43],
              [26.15, 44.43],
              [26.15, 44.44],
              [26.14, 44.43],
            ],
          ],
        },
      },
    ],
  });
  assert.equal(polygon.length, 1);
  assert.deepEqual(polygon[0].outer[0], { lat: 44.4, lng: 26.1 });
  assert.equal(polygon[0].holes.length, 1);

  const multi = polygonsFromGeoJson({
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [26.0, 44.0],
          [26.1, 44.0],
          [26.1, 44.1],
          [26.0, 44.0],
        ],
      ],
      [
        [
          [27.0, 45.0],
          [27.1, 45.0],
          [27.1, 45.1],
          [27.0, 45.0],
        ],
      ],
    ],
  });
  assert.equal(multi.length, 2);
});

test("invalid or empty GeoJSON yields no polygons", () => {
  assert.deepEqual(polygonsFromGeoJson(null), []);
  assert.deepEqual(polygonsFromGeoJson({ type: "FeatureCollection", features: [] }), []);
  assert.deepEqual(
    polygonsFromGeoJson({
      type: "Polygon",
      coordinates: [[[26.1, 44.4], [26.2, 44.4]]],
    }),
    [],
  );
});

test("perimeter fetch rejects a missing start and an out-of-range time before calling the network", async () => {
  await assert.rejects(
    () => fetchDriveTimePerimeter({ lat: 200, lon: 26, minutes: 15, fetchImpl: async () => {
      throw new Error("network should not be called");
    } }),
    /valid starting point/,
  );
  await assert.rejects(
    () => fetchDriveTimePerimeter({ lat: 44.4, lon: 26.1, minutes: 601, fetchImpl: async () => {
      throw new Error("network should not be called");
    } }),
    /10 hours/,
  );
});

test("perimeter fetch parses a Valhalla polygon and surfaces service errors", async () => {
  const okFetch = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [26.08, 44.40],
                  [26.16, 44.41],
                  [26.12, 44.47],
                  [26.08, 44.40],
                ],
              ],
            },
          },
        ],
      }),
  });
  const result = await fetchDriveTimePerimeter({
    lat: 44.4268,
    lon: 26.1025,
    minutes: 15,
    fetchImpl: okFetch,
  });
  assert.equal(result.source, "valhalla");
  assert.equal(result.polygons.length, 1);
  assert.equal(result.polygons[0].outer.length, 4);

  const badFetch = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ error: "Exceeded max time: 60" }),
  });
  await assert.rejects(
    () =>
      fetchDriveTimePerimeter({
        lat: 44.4268,
        lon: 26.1025,
        minutes: 15,
        fetchImpl: badFetch,
      }),
    /Exceeded max time/,
  );
});

test("drives longer than 60 minutes use sampled road times and do not call the 60-minute isochrone", async () => {
  const grid = buildSampleGrid(44.4268, 26.1025, 120);
  assert.ok(grid.samples.length >= 48);

  const fetchImpl = async (url) => {
    assert.match(String(url), /table\/v1\/driving/);
    assert.doesNotMatch(String(url), /isochrone/);
    const path = String(url).split("/driving/")[1].split("?")[0];
    const coords = path.split(";");
    const destinations = coords.map((pair) => {
      const [lon, lat] = pair.split(",").map(Number);
      return { location: [lon, lat] };
    });
    const durations = coords.map((pair, index) => {
      if (index === 0) {
        return 0;
      }
      const [lon, lat] = pair.split(",").map(Number);
      const approxKm = Math.hypot(lat - 44.4268, lon - 26.1025) * 111;
      return Math.round(approxKm * 60);
    });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: "Ok", durations: [durations], destinations }),
    };
  };

  const result = await fetchDriveTimePerimeter({
    lat: 44.4268,
    lon: 26.1025,
    minutes: 120,
    fetchImpl,
  });
  assert.equal(result.source, "osrm-sampled");
  assert.equal(result.method, "sampled-road-network");
  assert.ok(result.polygons[0].outer.length >= 12);
});

test("a long drive reports a clear error when the road-time service times out", async () => {
  await assert.rejects(
    () =>
      fetchDriveTimePerimeter({
        lat: 44.4268,
        lon: 26.1025,
        minutes: 120,
        fetchImpl: async () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          throw error;
        },
      }),
    /took too long/,
  );
});

test("sampled boundary keeps the farthest reachable road point on each bearing", () => {
  const samples = [];
  for (let bearingIndex = 0; bearingIndex < 16; bearingIndex += 1) {
    samples.push({
      bearingIndex,
      ring: 1,
      distanceKm: 40,
      durationSeconds: 20 * 60,
      snapped: { lat: 44.4 + bearingIndex * 0.01, lng: 26.1 },
    });
    samples.push({
      bearingIndex,
      ring: 2,
      distanceKm: 80,
      durationSeconds: 80 * 60,
      snapped: { lat: 44.8 + bearingIndex * 0.01, lng: 26.2 },
    });
  }
  const polygons = boundaryFromSamples(samples, 60 * 60);
  assert.equal(polygons.length, 1);
  assert.equal(polygons[0].outer.length, 17);
  // 20 minutes is reachable and 80 minutes is not, so the boundary is interpolated toward 60 minutes.
  assert.ok(Math.abs(polygons[0].outer[0].lat - 44.666666666666664) < 1e-9);
});

test("bike requests use Valhalla bicycle costing and sampled bike tables", async () => {
  assert.equal(buildValhallaRequest(44.4268, 26.1025, 15, "bike").costing, "bicycle");
  assert.equal(buildValhallaRequest(44.4268, 26.1025, 15).costing, "auto");

  const bikeFetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.costing, "bicycle");
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "Polygon",
                coordinates: [[[26.08, 44.4], [26.16, 44.41], [26.12, 44.47], [26.08, 44.4]]],
              },
            },
          ],
        }),
    };
  };
  const shortBike = await fetchDriveTimePerimeter({
    lat: 44.4268,
    lon: 26.1025,
    minutes: 15,
    mode: "bike",
    fetchImpl: bikeFetch,
  });
  assert.equal(shortBike.source, "valhalla");

  const longBike = await fetchDriveTimePerimeter({
    lat: 44.4268,
    lon: 26.1025,
    minutes: 120,
    mode: "bike",
    fetchImpl: async (url) => {
      assert.match(String(url), /table\/v1\/bike/);
      assert.doesNotMatch(String(url), /driving/);
      const path = String(url).split("/bike/")[1].split("?")[0];
      const coords = path.split(";");
      const destinations = coords.map((pair) => {
        const [lon, lat] = pair.split(",").map(Number);
        return { location: [lon, lat] };
      });
      const durations = coords.map((pair, index) => {
        if (index === 0) {
          return 0;
        }
        const [lon, lat] = pair.split(",").map(Number);
        const approxKm = Math.hypot(lat - 44.4268, lon - 26.1025) * 111;
        return Math.round(approxKm * 180);
      });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: "Ok", durations: [durations], destinations }),
      };
    },
  });
  assert.equal(longBike.source, "osrm-sampled");
  assert.match(longBike.note, /bike times/);
});

test("public transport uses reachable transit stops and refuses a driving substitute", async () => {
  await assert.rejects(
    () =>
      fetchDriveTimePerimeter({
        lat: 44.4268,
        lon: 26.1025,
        minutes: 90,
        mode: "transit",
        fetchImpl: async () => {
          throw new Error("network should not be called");
        },
      }),
    /longer than 60 minutes/,
  );

  await assert.rejects(
    () =>
      fetchDriveTimePerimeter({
        lat: 44.4268,
        lon: 26.1025,
        minutes: 15,
        mode: "transit",
        fetchImpl: async (url) => {
          assert.match(String(url), /one-to-all/);
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ all: [] }),
          };
        },
      }),
    /No driving or bike area was drawn/,
  );

  const result = await fetchDriveTimePerimeter({
    lat: 44.4268,
    lon: 26.1025,
    minutes: 15,
    mode: "transit",
    fetchImpl: async (url) => {
      assert.match(String(url), /maxTravelTime=15/);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            all: [
              { k: 1, place: { lat: 44.43, lon: 26.1 } },
              { k: 1, place: { lat: 44.44, lon: 26.12 } },
              { k: 2, place: { lat: 44.42, lon: 26.14 } },
              { k: 0, place: { lat: 44.4268, lon: 26.1025 } },
            ],
          }),
      };
    },
  });
  assert.equal(result.source, "transitous");
  assert.ok(result.polygons[0].outer.length >= 4);
  assert.match(result.note, /not a driving area/);
});
