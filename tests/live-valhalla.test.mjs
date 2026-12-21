import assert from "node:assert/strict";
import test from "node:test";
import { fetchDriveTimePerimeter } from "../docs/js/isochrone.js";

function haversineKm(a, b) {
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function assertRoadShaped(start, ring, maxKm) {
  assert.ok(ring.length >= 12, `expected a detailed ring, got ${ring.length} points`);
  const distances = ring.map((point) => haversineKm(start, point));
  const min = Math.min(...distances);
  const max = Math.max(...distances);
  assert.ok(max > min * 1.15, `perimeter looks circular: min ${min} km, max ${max} km`);
  assert.ok(max < maxKm, `drive reached unexpectedly far: ${max} km`);
  return { min, max };
}

test("live Valhalla isochrone for Bucharest is a road-shaped perimeter, not a circle", async () => {
  const start = { lat: 44.4268, lng: 26.1025 };
  const result = await fetchDriveTimePerimeter({
    lat: start.lat,
    lon: start.lng,
    minutes: 15,
  });
  assert.equal(result.source, "valhalla");
  assertRoadShaped(start, result.polygons[0].outer, 40);
});

test("live 2-hour drive from Bucharest is a sampled road-network perimeter", async () => {
  const start = { lat: 44.4268, lng: 26.1025 };
  const started = Date.now();
  const result = await fetchDriveTimePerimeter({
    lat: start.lat,
    lon: start.lng,
    minutes: 120,
  });
  const elapsedMs = Date.now() - started;
  assert.equal(result.source, "osrm-sampled");
  const span = assertRoadShaped(start, result.polygons[0].outer, 280);
  assert.ok(span.max > 60, `2-hour drive stayed too close: ${span.max} km`);
  assert.ok(elapsedMs < 90000, `2-hour perimeter took too long: ${elapsedMs} ms`);
  console.log(
    `2-hour Bucharest perimeter: ${result.polygons[0].outer.length} points, ` +
      `${span.min.toFixed(1)}-${span.max.toFixed(1)} km, ${elapsedMs} ms`,
  );
});

test("live 10-hour drive from Bucharest is a sampled road-network perimeter", async () => {
  const start = { lat: 44.4268, lng: 26.1025 };
  const started = Date.now();
  const result = await fetchDriveTimePerimeter({
    lat: start.lat,
    lon: start.lng,
    minutes: 600,
  });
  const elapsedMs = Date.now() - started;
  assert.equal(result.source, "osrm-sampled");
  const span = assertRoadShaped(start, result.polygons[0].outer, 1200);
  assert.ok(span.max > 200, `10-hour drive stayed too close: ${span.max} km`);
  assert.ok(elapsedMs < 120000, `10-hour perimeter took too long: ${elapsedMs} ms`);
  console.log(
    `10-hour Bucharest perimeter: ${result.polygons[0].outer.length} points, ` +
      `${span.min.toFixed(1)}-${span.max.toFixed(1)} km, ${elapsedMs} ms`,
  );
});
