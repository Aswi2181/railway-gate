import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { harvest } from "../src/lib/live.ts";
import { istWeekday, passesForGate } from "../src/lib/engine.ts";
import type { Gate, Station, Train } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => JSON.parse(readFileSync(join(here, p), "utf8"));

// A real reply from RailRadar, saved on 2026-10-05. Not invented: inventing
// the shape is exactly what got the reader wrong the first time.
const real = read("fixtures/railradar-tvp-live.json");

const stations: Station[] = read("../data/stations.json");
const kmByCode: Record<string, number> = Object.fromEntries(
  stations.map((s) => [s.code, s.km]),
);
const NOW = Date.parse("2026-10-04T06:00:00Z");
const TODAY = { horizonHours: 12 };

function synthGate(km: number): Gate {
  return {
    id: "TEST", name: "test", road: "", locality: "test", lat: 0, lon: 0, km,
    between: ["VELI", "TVP"], tracks: 1, barrier: "",
    closeLeadSec: 300, openLagSec: 120, verified: false, osmIds: [],
  };
}
function synthTrain(number: string): Train {
  return {
    number, name: `test ${number}`, type: "Pass", direction: "south",
    stops: [
      { code: "VELI", arr: null, dep: "10:00", day: 1 },
      { code: "TVP", arr: "10:10", dep: null, day: 1 },
    ],
  };
}

// ---------------------------------------------------------------- the reader

test("REGRESSION: reads a delay that sits beside the train number, not in it", () => {
  // The feed nests the number under "train" and the delay under "live".
  // The first version of this reader wanted both on the same object and so
  // found nothing at all. This test fails against that version.
  const { delays } = harvest(real);
  assert.ok(Object.keys(delays).length > 0, "found no delays in a real reply");
  assert.equal(delays["16366"], 4, "Kottayam Express was 4 minutes late");
});

test("reads every train on a real board", () => {
  const rows = real.data.trains as { train: { number: string } }[];
  const { delays, runDays } = harvest(real);
  for (const r of rows) {
    assert.ok(r.train.number in delays, `missed train ${r.train.number}`);
    assert.ok(r.train.number in runDays, `missed run days for ${r.train.number}`);
  }
  assert.equal(Object.keys(delays).length, rows.length);
});

test("reads running days as three-letter lower case", () => {
  const { runDays } = harvest(real);
  for (const days of Object.values(runDays)) {
    assert.ok(days.length > 0);
    for (const d of days) {
      assert.match(d, /^(sun|mon|tue|wed|thu|fri|sat)$/, `odd day name "${d}"`);
    }
  }
});

test("a flat shape still works, in case the feed changes", () => {
  const { delays } = harvest({ trains: [{ trainNumber: "99999", delay: 11 }] });
  assert.equal(delays["99999"], 11);
});

test("junk in gives nothing out, no crash", () => {
  for (const junk of [null, undefined, {}, [], "nope", 7, { data: { trains: [] } }]) {
    const { delays, runDays } = harvest(junk);
    assert.deepEqual(delays, {});
    assert.deepEqual(runDays, {});
  }
});

test("a train with no delay number is not invented as zero", () => {
  const { delays } = harvest({ trains: [{ train: { number: "12345" }, live: {} }] });
  assert.equal("12345" in delays, false, "no news must not be read as on time");
});

test("a negative delay means running early and is kept", () => {
  const { delays } = harvest({
    trains: [{ train: { number: "22627" }, live: { delayMinutes: -2 } }],
  });
  assert.equal(delays["22627"], -2);
});

// ---------------------------------------------------------------- run days

test("a train the board says does not run today is dropped", () => {
  const gate = synthGate(75.0);
  const t = synthTrain("W1");
  const today = istWeekday(NOW);
  const notToday = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
    .filter((d) => d !== today);

  const runs = passesForGate(gate, [t], kmByCode, NOW,
    { ...TODAY, runDays: { W1: [today] } });
  assert.equal(runs.length, 1, "a train running today should still show");

  const rests = passesForGate(gate, [t], kmByCode, NOW,
    { ...TODAY, runDays: { W1: notToday } });
  assert.equal(rests.length, 0, "a train not running today should be dropped");
});

test("a train the board never mentioned is not treated as cancelled", () => {
  // The board only covers a few hours, so silence about a train means
  // "no news", not "not running". Dropping those would hide real closures.
  const gate = synthGate(75.0);
  const t = synthTrain("Q1");
  const passes = passesForGate(gate, [t], kmByCode, NOW,
    { ...TODAY, runDays: { SOMEONE_ELSE: ["mon"] } });
  assert.equal(passes.length, 1);
});

test("run days and delays apply together", () => {
  const gate = synthGate(75.0);
  const t = synthTrain("B1");
  const today = istWeekday(NOW);
  const plain = passesForGate(gate, [t], kmByCode, NOW, TODAY);
  const both = passesForGate(gate, [t], kmByCode, NOW,
    { ...TODAY, runDays: { B1: [today] }, delays: { B1: 25 } });
  assert.equal(both.length, 1);
  assert.equal((both[0].passAt - plain[0].passAt) / 60000, 25);
  assert.equal(both[0].live, true);
});
