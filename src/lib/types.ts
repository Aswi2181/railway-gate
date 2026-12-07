export type Stop = {
  code: string;
  arr: string | null;   // "HH:MM" planned arrival, null if the train starts here
  dep: string | null;   // "HH:MM" planned departure, null if it terminates here
  day: number;          // day of the train's own journey; we only use clock time
};

export type Train = {
  number: string;
  name: string;
  type: string;                      // Exp, SF, Pass, Raj ...
  direction: "north" | "south";
  stops: Stop[];
};

export type Station = {
  code: string;
  name: string;
  lat: number;
  lon: number;
  km: number;                        // distance along the line, measured on the rails
  offTrackM?: number | null;
};

export type Gate = {
  id: string;
  name: string;
  road: string;
  locality: string;
  lat: number;
  lon: number;
  km: number;
  between: [string, string];
  tracks: number;
  barrier: string;
  closeLeadSec: number;              // shuts this long before a train passes
  openLagSec: number;                // opens this long after it has gone
  verified: boolean;                 // has a human confirmed this gate still exists?
  osmIds: number[];
};

/** One train going past one gate, at a real moment in time. */
export type Pass = {
  trainNumber: string;
  trainName: string;
  trainType: string;
  direction: "north" | "south";
  passAt: number;                    // epoch milliseconds
  fromStop: string;
  toStop: string;
  delayMin: number;                  // 0 unless a live feed told us otherwise
  live: boolean;
};

/** A stretch of time the gate is shut. Back-to-back trains are merged into one. */
export type Closure = {
  start: number;
  end: number;
  passes: Pass[];
};

export type GateState =
  | { state: "closed"; until: number; closure: Closure; nextOpenFor: number | null }
  | { state: "closing"; at: number; closure: Closure }
  | { state: "open"; nextAt: number | null; closure: Closure | null };
