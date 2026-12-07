import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { orderGates, pinnedCount, distanceKm } from "../src/lib/order.ts";
import type { Gate } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const gates: Gate[] = JSON.parse(
  readFileSync(join(here, "..", "data", "gates.json"), "utf8"),
);
const TVC_KM = 81.679;
const byName = (n: string) =>
  gates.find((g) => g.name === n) ?? assert.fail(`no gate named ${n}`);

test("with no pins the list starts nearest Trivandrum Central", () => {
  const out = orderGates(gates, { centreKm: TVC_KM });
  assert.equal(out[0].name, "Thycaud");
  for (let i = 1; i < out.length; i++) {
    assert.ok(
      Math.abs(out[i].km - TVC_KM) >= Math.abs(out[i - 1].km - TVC_KM),
      `out of order at ${out[i].name}`,
    );
  }
});

test("a pinned gate jumps to the top, however far away it is", () => {
  const far = byName("Eraniel #1");                 // ~53 km from Central
  const out = orderGates(gates, { pins: [far.id], centreKm: TVC_KM });
  assert.equal(out[0].id, far.id);
  assert.equal(out[1].name, "Thycaud", "the rest should keep their order");
  assert.equal(out.length, gates.length, "nothing may be lost or duplicated");
});

test("pins keep the order they were pinned in", () => {
  const a = byName("Pettah"), b = byName("Karamana"), c = byName("Eraniel #1");
  // togglePin puts the newest pin first
  const out = orderGates(gates, { pins: [c.id, b.id, a.id], centreKm: TVC_KM });
  assert.deepEqual(out.slice(0, 3).map((g) => g.id), [c.id, b.id, a.id]);
});

test("pins stay on top even with Near me switched on", () => {
  const far = byName("Eraniel #1");
  const me = { lat: 8.487, lon: 76.9526 };       // standing at Central
  const out = orderGates(gates, { pins: [far.id], me, centreKm: TVC_KM });
  assert.equal(out[0].id, far.id, "a pin must beat being nearby");
  // and everything after really is sorted by how close it is to you
  const rest = out.slice(1);
  for (let i = 1; i < rest.length; i++) {
    const prev = distanceKm(me.lat, me.lon, rest[i - 1].lat, rest[i - 1].lon);
    const curr = distanceKm(me.lat, me.lon, rest[i].lat, rest[i].lon);
    assert.ok(curr >= prev, `not sorted by distance at ${rest[i].name}`);
  }
});

test("Near me really does change the order", () => {
  const me = { lat: 8.2102, lon: 77.3278 };      // down near Eraniel
  const near = orderGates(gates, { me, centreKm: TVC_KM });
  const home = orderGates(gates, { centreKm: TVC_KM });
  assert.notEqual(near[0].id, home[0].id);
  assert.ok(distanceKm(me.lat, me.lon, near[0].lat, near[0].lon) < 5);
});

test("a pin for a gate that no longer exists is ignored", () => {
  // Gate ids change when the data is rebuilt, so old pins must not break things.
  const out = orderGates(gates, { pins: ["GONE-99", byName("Pettah").id], centreKm: TVC_KM });
  assert.equal(out.length, gates.length);
  assert.equal(out[0].name, "Pettah");
});

test("the list handed in is never modified", () => {
  const before = gates.map((g) => g.id);
  orderGates(gates, { pins: [gates[40].id], centreKm: TVC_KM });
  assert.deepEqual(gates.map((g) => g.id), before);
});

test("empty and single-item lists behave", () => {
  assert.deepEqual(orderGates([], { pins: ["x"] }), []);
  const one = [gates[0]];
  assert.equal(orderGates(one, { pins: [gates[0].id] }).length, 1);
});

test("the divider counts only pinned gates still on screen", () => {
  const a = byName("Pettah"), b = byName("Eraniel #1");
  assert.equal(pinnedCount(gates, [a.id, b.id]), 2);
  // after a search that hides one of them, the divider must move up
  const filtered = gates.filter((g) => g.name.includes("Pettah"));
  assert.equal(pinnedCount(filtered, [a.id, b.id]), 1);
  assert.equal(pinnedCount(gates, []), 0);
});
