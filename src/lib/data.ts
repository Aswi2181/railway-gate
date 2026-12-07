import stationsJson from "../../data/stations.json";
import gatesJson from "../../data/gates.json";
import timetableJson from "../../data/timetable.json";
import boardJson from "../../data/board-stations.json";
import type { Gate, Station, Train } from "./types";

export const stations = stationsJson as Station[];
/**
 * How long the gate is shut around a train is the shakiest number in this
 * whole app. Each gate carries its own value, and you can shift every gate at
 * once by setting GATE_CLOSE_LEAD_SEC / GATE_OPEN_LAG_SEC, so you can tune the
 * app against what you actually see at the crossing.
 */
const leadOverride = Number(process.env.GATE_CLOSE_LEAD_SEC);
const lagOverride = Number(process.env.GATE_OPEN_LAG_SEC);

export const gates: Gate[] = (gatesJson as Gate[]).map((g) => ({
  ...g,
  closeLeadSec: Number.isFinite(leadOverride) && leadOverride > 0
    ? leadOverride : g.closeLeadSec,
  openLagSec: Number.isFinite(lagOverride) && lagOverride > 0
    ? lagOverride : g.openLagSec,
}));
export const timetable = timetableJson as {
  source: string;
  caveat: string;
  trains: Train[];
};
export const trains = timetable.trains;

export const stationByCode: Record<string, Station> = Object.fromEntries(
  stations.map((s) => [s.code, s]),
);

export const kmByCode: Record<string, number> = Object.fromEntries(
  stations.map((s) => [s.code, s.km]),
);

export const gateById: Record<string, Gate | undefined> = Object.assign(
  Object.create(null),
  Object.fromEntries(gates.map((g) => [g.id, g])),
);

/** Straight-line distance in km between two map points. */
export function distanceKm(
  aLat: number, aLon: number, bLat: number, bLon: number,
): number {
  const R = 6371;
  const p = Math.PI / 180;
  const h =
    Math.sin(((bLat - aLat) * p) / 2) ** 2 +
    Math.cos(aLat * p) * Math.cos(bLat * p) * Math.sin(((bLon - aLon) * p) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * A live board only lists trains that stop at that station, so asking a small
 * halt is close to useless. We ask the nearest busy station instead, which
 * also means every Trivandrum gate shares one cached call.
 * See data/board-stations.json for the measurements behind this list.
 */
export const boardStations: string[] = (boardJson.stations as { code: string }[])
  .map((s) => s.code)
  .filter((c) => c in kmByCode);

/** The busy station nearest to a point on the line. */
export function boardStationFor(km: number): string {
  let best = boardStations[0];
  let bestGap = Infinity;
  for (const code of boardStations) {
    const gap = Math.abs(kmByCode[code] - km);
    if (gap < bestGap) {
      bestGap = gap;
      best = code;
    }
  }
  return best;
}
