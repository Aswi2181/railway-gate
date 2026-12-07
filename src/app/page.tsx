"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clock, gap } from "@/lib/format";
import { distanceKm, orderGates, pinnedCount } from "@/lib/order";

type Row = {
  id: string;
  name: string;
  road: string;
  locality: string;
  lat: number;
  lon: number;
  km: number;
  tracks: number;
  between: string[];
  betweenCodes: string[];
  state: "open" | "closing" | "closed";
  changesAt: number | null;
  trainsAhead: number;
  shutMinNext14h: number;
};

const PIN_KEY = "pinnedGates";

/**
 * Pins live in this browser only. No account, no server. Reading and writing
 * can both throw in private windows, so every touch is guarded.
 */
function readPins(): string[] {
  try {
    const raw = localStorage.getItem(PIN_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writePins(ids: string[]) {
  try {
    localStorage.setItem(PIN_KEY, JSON.stringify(ids));
  } catch {
    // private window, or storage is full. Pins just will not stick.
  }
}

function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"
         fill={filled ? "currentColor" : "none"}
         stroke="currentColor" strokeWidth="1.8"
         strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 16.5v5" />
      <path d="M9.5 2.5h5l-.9 6.2 2.9 3v2.3H7.5v-2.3l2.9-3-.9-6.2z" />
    </svg>
  );
}

export default function Home() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [centreKm, setCentreKm] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [me, setMe] = useState<{ lat: number; lon: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [pins, setPins] = useState<string[]>([]);
  const loading = useRef(false);

  // Read the saved pins after the page is on screen, so the first paint from
  // the server and the first paint in the browser match.
  useEffect(() => { setPins(readPins()); }, []);

  const togglePin = (id: string) => {
    setPins((current) => {
      const next = current.includes(id)
        ? current.filter((x) => x !== id)
        : [id, ...current];
      writePins(next);
      return next;
    });
  };

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const res = await fetch("/api/overview", { cache: "no-store" });
      if (!res.ok) throw new Error(`server said ${res.status}`);
      const body = await res.json();
      setRows(body.gates);
      setCentreKm(body.centreKm ?? 0);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Tick the countdowns, and refresh when one of them runs out.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!rows) return;
    const due = rows.some((r) => r.changesAt !== null && r.changesAt <= now);
    if (due) void load();
  }, [now, rows, load]);

  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onShow);
    const t = setInterval(() => void load(), 60_000);
    return () => { document.removeEventListener("visibilitychange", onShow); clearInterval(t); };
  }, [load]);

  const findMe = () => {
    if (me) { setMe(null); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setMe({ lat: p.coords.latitude, lon: p.coords.longitude }); setLocating(false); },
      () => { setError("Could not get your location"); setLocating(false); },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  const pinned = useMemo(() => new Set(pins), [pins]);

  const shown = useMemo(() => {
    if (!rows) return [];
    const q = query.trim().toLowerCase();
    const list = q
      ? rows.filter((r) =>
          `${r.name} ${r.locality} ${r.road} ${r.between.join(" ")} ${r.betweenCodes.join(" ")}`
            .toLowerCase().includes(q))
      : rows;
    return orderGates(list, { pins, me, centreKm });
  }, [rows, query, me, centreKm, pins]);

  const pinnedShown = pinnedCount(shown, pins);

  return (
    <main className="wrap">
      <header className="top">
        <h1>Trivandrum gate tracker</h1>
        <p>
          {rows
            ? `${rows.length} level crossings · ${me ? "nearest you first" : "nearest Trivandrum Central first"}`
            : "Loading…"}
          {" · "}{clock(now)}
        </p>
      </header>

      <div className="controls">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search a place, e.g. Pettah"
          inputMode="search"
        />
        <button className={me ? "on" : ""} onClick={findMe} disabled={locating}>
          {locating ? "…" : me ? "Near me ✓" : "Near me"}
        </button>
      </div>

      {error && <p className="empty">{error}</p>}

      <div className="list">
        {shown.map((r, i) => {
          const left = r.changesAt !== null ? r.changesAt - now : null;
          const isPinned = pinned.has(r.id);
          const label = r.state === "closed" ? "opens in" : "shuts in";
          return (
            <div key={r.id}>
              {i === pinnedShown && pinnedShown > 0 && (
                <div className="divider">All gates</div>
              )}
              <div className={`row ${isPinned ? "pinned" : ""}`}>
                <Link className="rowlink" href={`/gate/${r.id}`}>
                  <span className={`dot ${r.state}`} />
                  <span className="main">
                    <span className="name">
                      {r.name}
                      {r.tracks > 2 && <span className="pill">{r.tracks} tracks</span>}
                    </span>
                    <span className="sub">
                      {r.road ? `${r.road} · ` : ""}{r.between.join(" – ")}
                      {me && ` · ${distanceKm(me.lat, me.lon, r.lat, r.lon).toFixed(1)} km away`}
                    </span>
                  </span>
                  <span className={`when ${r.state}`}>
                    <strong>{left === null ? "—" : gap(left)}</strong>
                    {left === null ? "no trains" : label}
                  </span>
                </Link>
                <button
                  className={`pin ${isPinned ? "on" : ""}`}
                  onClick={() => togglePin(r.id)}
                  aria-pressed={isPinned}
                  title={isPinned ? `Unpin ${r.name}` : `Pin ${r.name} to the top`}
                >
                  <PinIcon filled={isPinned} />
                </button>
              </div>
            </div>
          );
        })}
        {rows && shown.length === 0 && <p className="empty">Nothing matches “{query}”.</p>}
      </div>

      <p className="meta">
        Worked out from the published timetable, not a live gate sensor. Open a gate
        to check it against live train delays. Pins are saved on this device only.
      </p>
    </main>
  );
}
