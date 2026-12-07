"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import { clock, dayLabel, gap } from "@/lib/format";

type Pass = {
  trainNumber: string; trainName: string; trainType: string;
  direction: "north" | "south"; passAt: number;
  fromStop: string; toStop: string; delayMin: number; live: boolean;
};
type Closure = { start: number; end: number; passes: Pass[] };
type Reply = {
  now: number;
  live: {
    used: boolean; configured: boolean; station?: string; stationName?: string;
    source?: string; cached?: boolean; trainsWithDelay?: number;
    trainsWithRunDays?: number; stationKmAway?: number; callsThisMonth?: number;
  };
  gate: {
    id: string; name: string; road: string; locality: string;
    lat: number; lon: number; km: number; tracks: number;
    betweenNames: string[]; closeLeadSec: number; openLagSec: number; verified: boolean;
  };
  state:
    | { state: "closed"; until: number; nextOpenFor: number | null }
    | { state: "closing"; at: number }
    | { state: "open"; nextAt: number | null };
  closures: Closure[];
};

export default function GatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<Reply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async (live: boolean) => {
    try {
      const res = await fetch(`/api/gate/${id}${live ? "?live=1" : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(res.status === 404 ? "No such gate" : `server said ${res.status}`);
      setData(await res.json());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);

  useEffect(() => { void load(false); }, [load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!data) return;
    const at = data.state.state === "closed" ? data.state.until
      : data.state.state === "closing" ? data.state.at : data.state.nextAt;
    if (at !== null && at <= now) void load(false);
  }, [now, data, load]);

  const checkLive = async () => {
    setChecking(true);
    await load(true);
    setChecking(false);
  };

  if (error) return <main className="wrap"><Link className="back" href="/">← all gates</Link><p className="empty">{error}</p></main>;
  if (!data) return <main className="wrap"><p className="empty">Loading…</p></main>;

  const { gate, state, closures, live } = data;
  const headline =
    state.state === "closed"
      ? { label: "Shut now", big: `Opens in ${gap(state.until - now)}`,
          note: `Around ${clock(state.until)}` +
            (state.nextOpenFor ? `, then shut again ${gap(state.nextOpenFor)} later` : "") }
      : state.state === "closing"
      ? { label: "About to shut", big: `Shuts in ${gap(state.at - now)}`,
          note: `Around ${clock(state.at)} — you may not make it` }
      : { label: "Open", big: state.nextAt ? `Shuts in ${gap(state.nextAt - now)}` : "No trains due",
          note: state.nextAt ? `Next shut around ${clock(state.nextAt)}` : "Nothing in the next 14 hours" };

  return (
    <main className="wrap">
      <Link className="back" href="/">← all gates</Link>

      <header className="top">
        <h1>{gate.name}</h1>
        <p>
          {gate.road ? `${gate.road} · ` : ""}
          between {gate.betweenNames.join(" and ")} · {gate.tracks} track{gate.tracks > 1 ? "s" : ""}
        </p>
      </header>

      <div className={`banner ${state.state}`}>
        <div className="label">{headline.label}</div>
        <div className="big">{headline.big}</div>
        <div className="note">{headline.note}</div>
      </div>

      <div className="card">
        <button className="action" onClick={checkLive} disabled={checking}>
          {checking ? "Checking…" : live.used ? "Check live trains again" : "Check live trains"}
        </button>
        <p className="meta">
          {!live.configured
            ? "No live feed key set, so these are the printed timetable times. Add RAILRADAR_API_KEY to use real delays."
            : live.used
            ? `Read the live board at ${live.stationName}, ${live.stationKmAway} km along the line` +
              `${live.cached ? " (reused, no call spent)" : ""}. ` +
              `${live.trainsWithDelay} trains with real timings` +
              `${live.trainsWithRunDays ? `, ${live.trainsWithRunDays} with running days` : ""}. ` +
              `About ${live.callsThisMonth} of your 1,000 monthly calls used.`
            : "One tap spends one live call and covers every gate on this stretch for a few minutes."}
        </p>
      </div>

      <div className="card">
        <h2>Next closures</h2>
        {closures.length === 0 && <p className="meta">No trains due in the next 14 hours.</p>}
        {closures.map((c) => (
          <div className="slot" key={c.start}>
            <span className="time">
              {clock(c.start)}–{clock(c.end)}
              {dayLabel(c.start) && <span className="pill">{dayLabel(c.start)}</span>}
            </span>
            <span className="who">
              {Math.round((c.end - c.start) / 60000)} min
              {" · "}
              {c.passes.map((p) =>
                `${p.trainNumber} ${p.direction === "south" ? "↓" : "↑"}` +
                (p.delayMin ? ` +${p.delayMin}m` : "")).join(", ")}
            </span>
          </div>
        ))}
      </div>

      <div className="card">
        <h2>About this gate</h2>
        <p className="meta" style={{ marginTop: 0 }}>
          Assumes the gate shuts {Math.round(gate.closeLeadSec / 60)} minutes before a
          train passes and opens {Math.round(gate.openLagSec / 60)} minutes after.
          Those are starting guesses, not measured facts — the single biggest
          source of error here. {gate.verified ? "" : "Nobody has confirmed yet that this crossing still has a gate; some have been replaced by flyovers."}
        </p>
        <p className="meta">
          <a href={`https://www.google.com/maps/search/?api=1&query=${gate.lat},${gate.lon}`}
             target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>
            Open in Maps
          </a>
          {" · "}{gate.km.toFixed(2)} km along the line
        </p>
      </div>
    </main>
  );
}
