import type { Closure, Gate, GateState, Pass, Train } from "./types";

/**
 * Everything here works in Indian Standard Time, which is a fixed +5:30 from
 * UTC all year round. No daylight saving, so a plain offset is safe.
 */
const IST_MS = 330 * 60 * 1000;
const DAY_MS = 86_400_000;

/** The moment midnight IST began, for the day that contains `ms`. */
export function istDayStart(ms: number): number {
  return Math.floor((ms + IST_MS) / DAY_MS) * DAY_MS - IST_MS;
}

/** "08:45" -> 525 minutes past midnight. */
function toMinutes(hhmm: string | null): number | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

type Point = { code: string; km: number; arr: number | null; dep: number | null };

/**
 * Find the two stops this train makes either side of the gate.
 * A train that never crosses the gate's mark on the line returns null,
 * which is how trains that start or finish before the gate drop out.
 */
function legAcross(train: Train, gateKm: number, kmByCode: Record<string, number>) {
  const pts: Point[] = [];
  for (const s of train.stops) {
    const km = kmByCode[s.code];
    if (km === undefined) continue;
    pts.push({ code: s.code, km, arr: toMinutes(s.arr), dep: toMinutes(s.dep) });
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const lo = Math.min(a.km, b.km);
    const hi = Math.max(a.km, b.km);
    if (gateKm >= lo && gateKm <= hi) return { a, b };
  }
  return null;
}

/**
 * When does this train reach the gate, as minutes past midnight?
 * We assume steady speed between the two stops, so a gate a third of the way
 * along a stretch is reached a third of the way through the running time.
 */
function passMinutes(
  a: Point, b: Point, gateKm: number,
): number | null {
  const t0 = a.dep ?? a.arr;
  let t1 = b.arr ?? b.dep;
  if (t0 === null || t1 === null) return null;
  if (t1 < t0) t1 += 1440;                 // the stretch runs past midnight
  const span = b.km - a.km;
  const fraction = span === 0 ? 0 : (gateKm - a.km) / span;
  return t0 + fraction * (t1 - t0);
}

export type EngineOptions = {
  /** Minutes late, by train number. Empty means we are using planned times only. */
  delays?: Record<string, number>;
  /**
   * Which days each train runs, when the live board told us. The free
   * timetable does not record this, so without a live check every train is
   * treated as daily and the app is over-cautious.
   *
   * Only trains the board actually mentioned appear here. A train missing
   * from this list is not "cancelled" - it was simply outside the board's
   * time window, so we fall back to assuming it runs.
   */
  runDays?: Record<string, string[]>;
  /** How far ahead to look, in hours. */
  horizonHours?: number;
};

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** The day of the week in India for a given moment. */
export function istWeekday(ms: number): string {
  return DAY_NAMES[new Date(ms + IST_MS).getUTCDay()];
}

/** Every train passing this gate, from a few hours ago to `horizonHours` ahead. */
export function passesForGate(
  gate: Gate,
  trains: Train[],
  kmByCode: Record<string, number>,
  now: number,
  opts: EngineOptions = {},
): Pass[] {
  const { delays = {}, runDays, horizonHours = 24 } = opts;
  const from = now - 3 * 3600_000;
  const to = now + horizonHours * 3600_000;

  // A train that runs daily passes at the same clock time every day, so we lay
  // the same timetable over yesterday, today and tomorrow and keep what fits.
  const base = istDayStart(now);
  const days = [base - DAY_MS, base, base + DAY_MS, base + 2 * DAY_MS];

  const out: Pass[] = [];
  for (const train of trains) {
    const leg = legAcross(train, gate.km, kmByCode);
    if (!leg) continue;
    const mins = passMinutes(leg.a, leg.b, gate.km);
    if (mins === null) continue;

    const delayMin = delays[train.number] ?? 0;
    const runsOn = runDays?.[train.number];
    for (const day of days) {
      // If the live board told us this train's running days, respect them.
      if (runsOn && !runsOn.includes(istWeekday(day))) continue;
      const at = day + (mins + delayMin) * 60_000;
      if (at < from || at > to) continue;
      out.push({
        trainNumber: train.number,
        trainName: train.name,
        trainType: train.type,
        direction: train.direction,
        passAt: at,
        fromStop: leg.a.code,
        toStop: leg.b.code,
        delayMin,
        live: train.number in delays,
      });
    }
  }
  out.sort((x, y) => x.passAt - y.passAt);
  return out;
}

/**
 * Turn passing trains into stretches of shut gate.
 * Two trains close together do not give you a gap to drive through, so their
 * stretches are merged into one longer wait.
 */
export function closuresFromPasses(gate: Gate, passes: Pass[]): Closure[] {
  const out: Closure[] = [];
  for (const p of passes) {
    const start = p.passAt - gate.closeLeadSec * 1000;
    const end = p.passAt + gate.openLagSec * 1000;
    const last = out[out.length - 1];
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
      last.passes.push(p);
    } else {
      out.push({ start, end, passes: [p] });
    }
  }
  return out;
}

/** How many minutes before a closure counts as "about to shut". */
export const CLOSING_SOON_MS = 10 * 60_000;

export function stateAt(closures: Closure[], now: number): GateState {
  const current = closures.find((c) => now >= c.start && now <= c.end);
  if (current) {
    const idx = closures.indexOf(current);
    const next = closures[idx + 1];
    return {
      state: "closed",
      until: current.end,
      closure: current,
      nextOpenFor: next ? next.start - current.end : null,
    };
  }
  const next = closures.find((c) => c.start > now);
  if (next && next.start - now <= CLOSING_SOON_MS) {
    return { state: "closing", at: next.start, closure: next };
  }
  return { state: "open", nextAt: next ? next.start : null, closure: next ?? null };
}

/** The whole picture for one gate in a single call. */
export function evaluateGate(
  gate: Gate,
  trains: Train[],
  kmByCode: Record<string, number>,
  now: number,
  opts: EngineOptions = {},
) {
  const passes = passesForGate(gate, trains, kmByCode, now, opts);
  const closures = closuresFromPasses(gate, passes);
  return { gate, passes, closures, state: stateAt(closures, now) };
}
