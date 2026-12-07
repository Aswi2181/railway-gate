import { NextResponse } from "next/server";
import { boardStationFor, gateById, kmByCode, stationByCode, trains } from "@/lib/data";
import { evaluateGate } from "@/lib/engine";
import { callsThisMonth, fetchDelays, liveConfigured } from "@/lib/live";

export const dynamic = "force-dynamic";

/**
 * Everything about one gate.
 *
 * Add ?live=1 and it spends a single call on the station board next to that
 * gate, which gives real delays for the trains either side of it. Without
 * that flag it answers purely from the printed timetable, for free.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const gate = gateById[id];
  if (!gate) {
    return NextResponse.json({ error: "No gate with that id" }, { status: 404 });
  }

  const wantLive = new URL(req.url).searchParams.get("live") === "1";
  const now = Date.now();

  let delays: Record<string, number> = {};
  let runDays: Record<string, string[]> | undefined;
  let live: Record<string, unknown> = {
    used: false,
    configured: liveConfigured(),
    callsThisMonth: callsThisMonth(),
  };

  if (wantLive) {
    // The nearest busy station. Its board covers both directions, and every
    // gate in this part of the line shares the same cached answer.
    const result = await fetchDelays(boardStationFor(gate.km));
    delays = result.delays;
    runDays = result.runDays;
    live = {
      used: true,
      configured: liveConfigured(),
      station: result.station,
      stationName: stationByCode[result.station]?.name ?? result.station,
      stationKmAway: Math.round(Math.abs((kmByCode[result.station] ?? 0) - gate.km)),
      fetchedAt: result.fetchedAt,
      cached: result.cached,
      source: result.source,
      trainsWithDelay: Object.keys(result.delays).length,
      trainsWithRunDays: Object.keys(result.runDays).length,
      callsThisMonth: callsThisMonth(),
    };
  }

  const { state, closures, passes } = evaluateGate(gate, trains, kmByCode, now, {
    delays,
    runDays,
    horizonHours: 14,
  });

  return NextResponse.json({
    now,
    live,
    gate: {
      ...gate,
      betweenNames: gate.between.map((c) => stationByCode[c]?.name ?? c),
    },
    state,
    closures: closures.filter((c) => c.end > now).slice(0, 12),
    passes: passes.filter((p) => p.passAt > now - 15 * 60_000).slice(0, 15),
  });
}
