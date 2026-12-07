/** Clock time in Trivandrum, e.g. "14:07". */
export function clock(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata",
  }).format(new Date(ms));
}

/** A gap in plain words: "4 min", "1 h 12 min", "now". */
export function gap(ms: number): string {
  const mins = Math.round(ms / 60000);
  if (mins <= 0) return "now";
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function dayLabel(ms: number): string {
  const d = new Intl.DateTimeFormat("en-GB", {
    weekday: "short", timeZone: "Asia/Kolkata",
  }).format(new Date(ms));
  const today = new Intl.DateTimeFormat("en-GB", {
    weekday: "short", timeZone: "Asia/Kolkata",
  }).format(new Date());
  return d === today ? "" : d;
}
