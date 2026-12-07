/**
 * Live train delays.
 *
 * Nothing here runs on a timer. A call only happens when you ask for one, so
 * the free allowance of 1,000 requests a month goes a long way.
 *
 * Three things keep the count down:
 *   - one station board covers every gate on that stretch, both directions
 *   - an answer is reused for a few minutes before we ask again
 *   - the app works fully without this; live data only sharpens the times
 */

export type Delays = {
  station: string;
  /** minutes late, by train number. A missing train just means "no news". */
  delays: Record<string, number>;
  /** which days each train runs, by train number, when the feed says so */
  runDays: Record<string, string[]>;
  fetchedAt: number;
  cached: boolean;
  source: string;
};

/**
 * How long one station board is reused for. Longer means fewer calls but
 * staler delays. Change it with LIVE_CACHE_SECONDS.
 */
const CACHE_SECONDS = Math.max(
  30, Number(process.env.LIVE_CACHE_SECONDS) || 180,
);
const CACHE_MS = CACHE_SECONDS * 1000;

/**
 * Kept in memory, which only helps while one copy of the server stays warm.
 * On a hosting service like Vercel a request can land on a fresh copy with an
 * empty memory, so the real protection is the second layer below: Next.js
 * caches the outgoing request itself, and that cache is shared between copies.
 */
const cache = new Map<string, { at: number; value: Delays }>();

/**
 * A rough tally of calls, and an over-estimate on purpose: when the shared
 * cache answers instead of the network we still count it, and the tally
 * resets whenever the server restarts. Treat it as "no more than this".
 */
const usage = { month: new Date().getUTCMonth(), calls: 0 };

export function cacheSeconds(): number {
  return CACHE_SECONDS;
}

export function callsThisMonth(): number {
  const m = new Date().getUTCMonth();
  if (m !== usage.month) {
    usage.month = m;
    usage.calls = 0;
  }
  return usage.calls;
}

export function liveConfigured(): boolean {
  return Boolean(process.env.RAILRADAR_API_KEY);
}

/**
 * The feed nests things: the train number sits in a "train" box and the delay
 * in a "live" box, side by side. So for each row we look in the row itself and
 * one level down into the boxes we know about. Written loosely on purpose, so
 * a small change to the feed's field names does not break it.
 */
const TRAIN_BOXES = ["train", "trainInfo", "trainDetails", "trainData"];
const LIVE_BOXES = ["live", "status", "running", "position", "currentStatus"];

const DELAY_KEYS = [
  "delayMinutes", "delay_minutes", "delay", "delayArrival", "delayDeparture",
  "delayInMinutes", "lateBy", "late_by",
];
const NUMBER_KEYS = ["trainNumber", "train_number", "number", "trainNo", "train_no"];

type Row = Record<string, unknown>;

const isRow = (v: unknown): v is Row =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

function readHere(row: Row, keys: string[]): number | null {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim()) {
      const n = parseInt(v, 10);
      if (!Number.isNaN(n)) return n;
    }
  }
  return null;
}

function readDelay(row: Row): number | null {
  const here = readHere(row, DELAY_KEYS);
  if (here !== null) return here;
  for (const box of LIVE_BOXES) {
    const child = row[box];
    if (isRow(child)) {
      const found = readHere(child, DELAY_KEYS);
      if (found !== null) return found;
    }
  }
  return null;
}

function readTrainNumber(row: Row): string | null {
  for (const k of NUMBER_KEYS) {
    const v = row[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  for (const box of TRAIN_BOXES) {
    const child = row[box];
    if (isRow(child)) {
      const found = readTrainNumber(child);
      if (found) return found;
    }
  }
  return null;
}

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Which days of the week this train runs, if the feed says. */
function readRunDays(row: Row): string[] | null {
  const candidates: unknown[] = [row["runDays"], row["run_days"], row["runningDays"]];
  for (const box of TRAIN_BOXES) {
    const child = row[box];
    if (isRow(child)) candidates.push(child["runDays"], child["run_days"], child["runningDays"]);
  }
  for (const c of candidates) {
    if (!Array.isArray(c) || c.length === 0) continue;
    const days = c
      .filter((d): d is string => typeof d === "string")
      .map((d) => d.slice(0, 3).toLowerCase())
      .filter((d) => DAY_NAMES.includes(d));
    if (days.length) return days;
  }
  return null;
}

/** Walk the reply and collect every train it mentions, with delay and run days. */
export function harvest(body: unknown) {
  const delays: Record<string, number> = {};
  const runDays: Record<string, string[]> = {};
  const visit = (node: unknown, depth: number) => {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n, depth + 1);
      return;
    }
    if (!isRow(node)) return;
    const num = readTrainNumber(node);
    if (num) {
      const delay = readDelay(node);
      if (delay !== null) delays[num] = delay;
      const days = readRunDays(node);
      if (days) runDays[num] = days;
    }
    for (const v of Object.values(node)) visit(v, depth + 1);
  };
  visit(body, 0);
  return { delays, runDays };
}

export async function fetchDelays(stationCode: string): Promise<Delays> {
  const key = process.env.RAILRADAR_API_KEY;
  const now = Date.now();

  const hit = cache.get(stationCode);
  if (hit && now - hit.at < CACHE_MS) {
    return { ...hit.value, cached: true };
  }

  if (!key) {
    return {
      station: stationCode, delays: {}, runDays: {}, fetchedAt: now,
      cached: false, source: "no API key set - using planned times",
    };
  }

  const base = process.env.RAILRADAR_BASE_URL ?? "https://api.railradar.in/v1";
  const url = `${base}/stations/${encodeURIComponent(stationCode)}/live?hours=8`;

  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      // Next.js reuses this answer for everyone for the same window, and that
      // reuse survives between requests on a hosting service. Without it, each
      // press of the button on Vercel could spend a real call.
      next: { revalidate: CACHE_SECONDS },
      signal: AbortSignal.timeout(12_000),
    });
    usage.calls += 1;
    if (!res.ok) {
      return {
        station: stationCode, delays: {}, runDays: {}, fetchedAt: now, cached: false,
        source: `live feed said ${res.status} - using planned times`,
      };
    }
    const body = await res.json();
    if (process.env.RAILRADAR_DEBUG) {
      console.log("[live] raw reply shape:", JSON.stringify(body).slice(0, 1500));
    }
    const { delays, runDays } = harvest(body);
    const value: Delays = {
      station: stationCode, delays, runDays, fetchedAt: now, cached: false,
      source: Object.keys(delays).length
        ? `live board at ${stationCode}`
        : `live board at ${stationCode} had no delays to read`,
    };
    cache.set(stationCode, { at: now, value });
    return value;
  } catch (err) {
    console.error(`[live] ${stationCode} board failed:`, err);
    return {
      station: stationCode, delays: {}, runDays: {}, fetchedAt: now, cached: false,
      source: "live feed unreachable - using planned times",
    };
  }
}
