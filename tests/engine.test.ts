import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  evaluateGate, passesForGate, closuresFromPasses, stateAt, istDayStart,
} from "../src/lib/engine.ts";
import type { Gate, Station, Train } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => JSON.parse(readFileSync(join(here, "..", "data", f), "utf8"));

const stations: Station[] = read("stations.json");
const gates: Gate[] = read("gates.json");
const trains: Train[] = read("timetable.json").trains;
const kmByCode: Record<string, number> = Object.fromEntries(
  stations.map((s) => [s.code, s.km]),
);

// A fixed moment so the tests mean the same thing every run: 11:30 IST.
const NOW = Date.parse("2026-10-04T06:00:00Z");
const MIN = 60_000;
// Looking only at the rest of today, so a daily train appears once.
const TODAY = { horizonHours: 12 };

const gateByName = (n: string) =>
  gates.find((g) => g.locality === n) ?? assert.fail(`no gate at ${n}`);

function synthGate(km: number, over: Partial<Gate> = {}): Gate {
  return {
    id: "TEST", name: "test", road: "", locality: "test",
    lat: 0, lon: 0, km, between: ["VELI", "TVP"], tracks: 1, barrier: "",
    closeLeadSec: 300, openLagSec: 120, verified: false, osmIds: [], ...over,
  };
}

function synthTrain(number: string, stops: [string, string | null, string | null][]): Train {
  return {
    number, name: `test ${number}`, type: "Pass", direction: "south",
    stops: stops.map(([code, arr, dep]) => ({ code, arr, dep, day: 1 })),
  };
}

// ---------------------------------------------------------------- the data

test("the corridor data is complete and ordered", () => {
  assert.ok(stations.length >= 30, "expected the whole Kollam-Nagercoil line");
  assert.ok(gates.length >= 50, "expected a realistic number of gates");
  assert.ok(trains.length >= 100, "expected the corridor trains");
  for (let i = 1; i < stations.length; i++) {
    assert.ok(stations[i].km > stations[i - 1].km,
      `stations out of order at ${stations[i].code}`);
  }
  for (const s of stations) {
    assert.ok(s.offTrackM !== null && s.offTrackM! < 500,
      `${s.code} is ${s.offTrackM}m from the track - probably snapped to the wrong line`);
  }
});

test("REGRESSION: gates past Central belong to the Central-Nemom stretch", () => {
  // Measuring in straight lines put Karamana, Thycaud and Poojappura between
  // Pettah and Central, because the track bends sharply east after Central.
  // Measuring along the rails puts them where they really are. This test fails
  // against the straight-line version.
  const tvc = kmByCode["TVC"];
  for (const place of ["Karamana", "Thycaud", "Poojappura"]) {
    const g = gateByName(place);
    assert.ok(g.km > tvc, `${place} should be south of Central (${g.km} vs ${tvc})`);
    assert.deepEqual(g.between, ["TVC", "NEM"], `${place} is on the wrong stretch`);
  }
});

test("every gate is crossed by at least one real train", () => {
  const dead = gates.filter(
    (g) => passesForGate(g, trains, kmByCode, NOW, { horizonHours: 24 }).length === 0,
  );
  assert.equal(dead.length, 0,
    `no trains found for: ${dead.map((g) => `${g.id}/${g.locality}`).join(", ")}`);
});

test("no pass time is nonsense, for any gate", () => {
  for (const g of gates) {
    const passes = passesForGate(g, trains, kmByCode, NOW, { horizonHours: 24 });
    for (const p of passes) {
      assert.ok(Number.isFinite(p.passAt), `${g.id} ${p.trainNumber} gave a non-number`);
      assert.ok(p.passAt >= NOW - 3 * 60 * MIN && p.passAt <= NOW + 24 * 60 * MIN,
        `${g.id} ${p.trainNumber} landed outside the window asked for`);
    }
  }
});

// ---------------------------------------------------------------- the maths

test("a train that turns back before the gate never reaches it", () => {
  const gate = synthGate(78.52);                      // Pettah, 78.52 km
  const short = synthTrain("T1", [                    // starts and ends north of it
    ["KZK", null, "10:00"], ["VELI", "10:08", "10:10"],
  ]);
  assert.equal(passesForGate(gate, [short], kmByCode, NOW, TODAY).length, 0);

  const through = synthTrain("T2", [
    ["KZK", null, "10:00"], ["VELI", "10:08", "10:10"], ["TVP", "10:20", "10:22"],
  ]);
  assert.equal(passesForGate(gate, [through], kmByCode, NOW, TODAY).length, 1);
});

test("a stretch running past midnight does not go backwards in time", () => {
  const gate = synthGate(78.52);
  const late = synthTrain("T3", [
    ["VELI", null, "23:55"], ["TVP", "00:05", null],   // 72.35 km -> 79.07 km
  ]);
  const passes = passesForGate(gate, [late], kmByCode, NOW, { horizonHours: 36 });
  assert.ok(passes.length > 0, "the midnight train vanished");
  for (const p of passes) {
    const mins = (p.passAt - istDayStart(p.passAt)) / MIN;
    // 78.52 of the way from 72.35 to 79.07 is 92% of a 10 minute run: ~00:04
    assert.ok((mins >= 0 && mins <= 15) || mins >= 1430,
      `expected just either side of midnight, got ${mins} minutes past midnight`);
  }
});

test("the gate does not reopen between two trains close together", () => {
  const gate = synthGate(75.0, { closeLeadSec: 300, openLagSec: 120 });
  const a = synthTrain("A", [["VELI", null, "10:00"], ["TVP", "10:10", null]]);
  const b = synthTrain("B", [["VELI", null, "10:03"], ["TVP", "10:13", null]]);
  const passes = passesForGate(gate, [a, b], kmByCode, NOW, TODAY);
  assert.equal(passes.length, 2);
  const closures = closuresFromPasses(gate, passes);
  assert.equal(closures.length, 1, "two close trains should be one unbroken wait");
  assert.equal(closures[0].passes.length, 2);
  assert.ok(closures[0].end - closures[0].start > 7 * MIN,
    "the merged wait should be longer than a single train's");
});

test("trains far apart leave a real gap", () => {
  const gate = synthGate(75.0);
  const a = synthTrain("A", [["VELI", null, "10:00"], ["TVP", "10:10", null]]);
  const b = synthTrain("B", [["VELI", null, "12:00"], ["TVP", "12:10", null]]);
  const closures = closuresFromPasses(
    gate, passesForGate(gate, [a, b], kmByCode, NOW, TODAY),
  );
  assert.equal(closures.length, 2);
});

test("a delay moves the closure by exactly that many minutes", () => {
  const gate = synthGate(75.0);
  const t = synthTrain("D1", [["VELI", null, "14:00"], ["TVP", "14:10", null]]);
  const onTime = passesForGate(gate, [t], kmByCode, NOW, { horizonHours: 24 });
  const late = passesForGate(gate, [t], kmByCode, NOW, {
    horizonHours: 24, delays: { D1: 37 },
  });
  assert.equal(onTime.length, 1);
  assert.equal(late.length, 1);
  assert.equal((late[0].passAt - onTime[0].passAt) / MIN, 37);
  assert.equal(late[0].live, true);
  assert.equal(onTime[0].live, false);
});

test("a train heading north is handled as well as one heading south", () => {
  const gate = synthGate(75.0);
  const up = synthTrain("N1", [["TVP", null, "09:00"], ["VELI", "09:10", null]]);
  up.direction = "north";
  const passes = passesForGate(gate, [up], kmByCode, NOW, TODAY);
  assert.equal(passes.length, 1);
  const mins = (passes[0].passAt - istDayStart(passes[0].passAt)) / MIN;
  // 75.0 km is 61% of the way back from 79.07 to 72.35, so ~09:06
  assert.ok(mins > 9 * 60 && mins < 9 * 60 + 10, `got ${mins} minutes past midnight`);
});

// ---------------------------------------------------------------- the answer

test("the status reads correctly inside, before and after a closure", () => {
  const gate = synthGate(75.0);
  const t = synthTrain("S1", [["VELI", null, "16:00"], ["TVP", "16:10", null]]);
  const closures = closuresFromPasses(
    gate, passesForGate(gate, [t], kmByCode, NOW, TODAY),
  );
  const c = closures[0];

  const during = stateAt(closures, c.start + 30_000);
  assert.equal(during.state, "closed");
  if (during.state === "closed") assert.equal(during.until, c.end);

  const soon = stateAt(closures, c.start - 5 * MIN);
  assert.equal(soon.state, "closing");

  const earlier = stateAt(closures, c.start - 60 * MIN);
  assert.equal(earlier.state, "open");
  if (earlier.state === "open") assert.equal(earlier.nextAt, c.start);

  const after = stateAt(closures, c.end + MIN);
  assert.equal(after.state, "open");
});

test("closures never overlap and always run forwards", () => {
  for (const g of gates) {
    const closures = closuresFromPasses(
      g, passesForGate(g, trains, kmByCode, NOW, { horizonHours: 24 }),
    );
    for (let i = 0; i < closures.length; i++) {
      assert.ok(closures[i].end > closures[i].start, `${g.id} closure #${i} ends before it starts`);
      if (i) assert.ok(closures[i].start > closures[i - 1].end,
        `${g.id} closures #${i - 1} and #${i} overlap - merging failed`);
    }
  }
});

test("a real gate gives a believable day", () => {
  const pettah = gateByName("Pettah");
  const { passes, closures, state } = evaluateGate(
    pettah, trains, kmByCode, NOW, { horizonHours: 24 },
  );
  const shutMin = closures.reduce((n, c) => n + (c.end - c.start) / MIN, 0);
  console.log(
    `\n  Pettah gate (${pettah.km} km, between ${pettah.between.join("-")})\n` +
    `    trains in 24h : ${passes.length}\n` +
    `    separate waits: ${closures.length}\n` +
    `    shut per day  : ${shutMin.toFixed(0)} min (${(shutMin / 14.4).toFixed(0)}% of the day)\n` +
    `    right now     : ${state.state}\n`,
  );
  assert.ok(passes.length > 20, "a city gate should see plenty of trains");
  assert.ok(shutMin > 0 && shutMin < 20 * 60, "shut all day means the model is wrong");
});

test("a daily train shows up again the next day, 24 hours later", () => {
  // Not a bug: the timetable repeats every day, so a long view sees the same
  // train twice. The app relies on this to fill in tomorrow morning.
  const gate = synthGate(75.0);
  const t = synthTrain("R1", [["VELI", null, "10:00"], ["TVP", "10:10", null]]);
  const passes = passesForGate(gate, [t], kmByCode, NOW, { horizonHours: 24 });
  assert.equal(passes.length, 2, "expected today and tomorrow");
  assert.equal((passes[1].passAt - passes[0].passAt) / MIN, 24 * 60);
});

test("the horizon is obeyed exactly", () => {
  const gate = synthGate(75.0);
  const t = synthTrain("H1", [["VELI", null, "10:00"], ["TVP", "10:10", null]]);
  // NOW is 11:30 IST, so today's 10:00 has gone but is inside the 3h lookback.
  assert.equal(passesForGate(gate, [t], kmByCode, NOW, { horizonHours: 1 }).length, 1);
  // Push NOW to 14:00 IST and that same pass falls out of the lookback.
  const later = NOW + 2.5 * 3600_000;
  assert.equal(passesForGate(gate, [t], kmByCode, later, { horizonHours: 1 }).length, 0);
});
