/** Straight-line distance in km between two map points. */
export function distanceKm(
  aLat: number, aLon: number, bLat: number, bLon: number,
): number {
  const R = 6371, p = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * p) / 2) ** 2 +
    Math.cos(aLat * p) * Math.cos(bLat * p) * Math.sin(((bLon - aLon) * p) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export type Placed = { id: string; lat: number; lon: number; km: number };

export type OrderOptions = {
  /** Pinned gate ids, newest pin first. These always sit on top. */
  pins?: string[];
  /** Where you are, if you pressed "Near me". */
  me?: { lat: number; lon: number } | null;
  /** Distance along the line of Trivandrum Central, the default centre. */
  centreKm?: number;
};

/**
 * The order gates appear in the list.
 *
 * Pinned gates come first, in the order they were pinned. Everything else is
 * sorted by how close it is to you, or to Trivandrum Central if you have not
 * shared your position. Does not change the list it is given.
 */
export function orderGates<T extends Placed>(list: T[], opts: OrderOptions = {}): T[] {
  const { pins = [], me = null, centreKm = 0 } = opts;
  const rank = new Map(pins.map((id, i) => [id, i]));

  const rest = (a: T, b: T) =>
    me
      ? distanceKm(me.lat, me.lon, a.lat, a.lon) - distanceKm(me.lat, me.lon, b.lat, b.lon)
      : Math.abs(a.km - centreKm) - Math.abs(b.km - centreKm);

  return [...list].sort((a, b) => {
    const pa = rank.get(a.id);
    const pb = rank.get(b.id);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return rest(a, b);
  });
}

/** How many of the ordered gates are pinned, so the list can draw a divider. */
export function pinnedCount(list: Placed[], pins: string[]): number {
  const set = new Set(pins);
  return list.filter((g) => set.has(g.id)).length;
}
