# Trivandrum Gate Tracker

Tells you whether a railway level crossing is open or shut right now, and how
many minutes until that changes.

Covers **100 level crossings** on the Kollam – Trivandrum – Nagercoil line,
with **147 trains** from the published Indian Railways timetable.

## Run it

```bash
npm install
npm run dev          # then open http://localhost:3000 on your phone or laptop
```

It works with no API key and no internet. Everything on the main screen is
worked out on your own machine from the timetable in `data/`.

## How it decides

The railway line is treated as a long ruler, 0 km at Kollam to 157 km past
Nagercoil. Every station and every gate has a mark on it, measured by following
the real curve of the track.

A train's timetable says it leaves Veli (72.35 km) at 10:00 and reaches Pettah
(79.07 km) at 10:08. Your gate at 78.52 km is 92% of the way along, so the train
reaches it about 10:07. The gate shuts a few minutes before and opens a couple
of minutes after.

Trains that come close together are **merged into one wait**, because the gate
does not reopen for thirty seconds in between.

## The honest limits

1. **Nobody publishes live gate status.** Not the railways, not any app. This
   predicts; it does not observe.
2. **The shut-time is a guess.** 5 minutes before, 2 minutes after. The rule
   book only says the gate must be shut before the train is in sight, and
   reported real-world closures run 5–10 minutes. Tune it with
   `GATE_CLOSE_LEAD_SEC` and `GATE_OPEN_LAG_SEC`, or per gate in
   `data/gates.json`.
3. **Running days** are missing from the free timetable, so without a live
   check every train is treated as daily and the app is over-cautious. Pressing
   "Check live trains" fixes this for the trains on the board, which report
   their real running days.
4. **Some crossings may be gone.** They come from OpenStreetMap, which marks
   where a road meets a railway but not whether a gate is still there. Several
   Trivandrum crossings now have flyovers. Every gate has `"verified": false`
   until a human confirms it.

## Live delays (optional)

Nothing polls in the background. A live call happens **only** when you press
"Check live trains" on a gate page.

```bash
cp .env.example .env.local      # then paste your key from railradar.in/developers
```

It is worth doing. On a real check, the timetable said the Pettah gate was open
with the next closure at 14:12; the live board showed Kerala Express running 14
minutes late and the gate actually shut.

**Which station it asks.** A live board only lists trains that *stop* at that
station, so a small halt is nearly useless: Pettah showed 3 trains in 8 hours
while Trivandrum Central showed 32. A train's delay barely changes over 20 km,
so each gate reads the nearest **busy** station instead. The list and the
measurements behind it are in `data/board-stations.json`.

That choice also saves calls: every gate around Trivandrum shares Central's
board, and an answer is reused for 3 minutes. Tapping ten city gates costs one
call. The gate page shows roughly how many of the 1,000 you have spent.

**Secrets.** The key belongs in `.env.local`, which git ignores. `.env.example`
is a blank template meant to be shared - never put a real key in it.

## Refreshing the data

```bash
npm run data        # python3 scripts/build_data.py
```

Downloads station positions, track shapes and crossing positions from
OpenStreetMap, the national timetable from the Ministry of Railways open data
mirror, and place names from Nominatim. Everything is cached in `.cache/`, so a
second run is quick. Writes `data/stations.json`, `data/gates.json` and
`data/timetable.json`.

## Tests

```bash
npm test
```

25 tests, no network needed.

`tests/engine.test.ts` runs the real calculator against the real 147-train data:
trains that turn back before the gate, stretches that run past midnight, trains
heading north as well as south, delays, and gates that must not reopen between
two close trains.

`tests/live.test.ts` runs the real feed reader against a **real saved reply**
in `tests/fixtures/`. It is a real reply on purpose: inventing the shape is
exactly what made the first version of the reader find nothing, because the
feed puts the train number in a `train` box and the delay in a `live` box
beside it. Both bugs that shipped have a test that fails against the old code.

## Where things are

| Path | What it is |
|---|---|
| `scripts/build_data.py` | Builds the three data files. Run rarely. |
| `data/` | Stations, gates, timetable. Safe to hand-edit. |
| `src/lib/engine.ts` | The maths: when is each gate shut. |
| `src/lib/live.ts` | The live-delay feed. Swap this to change providers. |
| `src/app/page.tsx` | The list of gates. |
| `src/app/gate/[id]/page.tsx` | One gate in detail. |
| `data/board-stations.json` | Which stations are worth a live call, and why. |
| `tests/` | Tests for the maths and the feed reader. |

## Data sources

- Gate, station and track positions: OpenStreetMap, via Overpass (ODbL)
- Timetable: Ministry of Railways open data, via the datameet/railways mirror
- Place names: Nominatim
- Live delays (optional): RailRadar
