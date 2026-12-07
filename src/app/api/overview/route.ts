import { NextResponse } from "next/server";
import { gates, kmByCode, trains, stationByCode } from "@/lib/data";
import { evaluateGate } from "@/lib/engine";

export const dynamic = "force-dynamic";

/**
 * The whole table of gates with their state right now.
 * Worked out from the timetable on this machine, so it costs nothing and
 * never touches the live feed.
 */
export async function GET() {
  const now = Date.now();
  const rows = gates.map((g) => {
    const { state, closures } = evaluateGate(g, trains, kmByCode, now, {
      horizonHours: 14,
    });
    const shutMs = closures.reduce((n, c) => n + (c.end - c.start), 0);
    return {
      id: g.id,
      name: g.name,
      road: g.road,
      locality: g.locality,
      lat: g.lat,
      lon: g.lon,
      km: g.km,
      tracks: g.tracks,
      verified: g.verified,
      between: g.between.map((c) => stationByCode[c]?.name ?? c),
      betweenCodes: g.between,
      state: state.state,
      changesAt:
        state.state === "closed" ? state.until
        : state.state === "closing" ? state.at
        : state.nextAt,
      trainsAhead: closures.length,
      shutMinNext14h: Math.round(shutMs / 60000),
    };
  });
  // Where the page should centre its list by default.
  return NextResponse.json({ now, centreKm: kmByCode["TVC"] ?? 0, gates: rows });
}
