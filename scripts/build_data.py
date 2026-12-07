#!/usr/bin/env python3
"""
Builds the three data files the app reads:

    data/stations.json   every station on the Kollam - Trivandrum - Nagercoil line,
                         in order, with a "km" mark along the line
    data/gates.json      every level crossing, with the two stations it sits between
    data/timetable.json  the trains that run through this corridor, stop by stop

Run it only when you want to refresh the data. The app never calls this.

    python3 scripts/build_data.py
"""
import json, math, os, sys, time, urllib.request, urllib.parse, collections

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, ".cache")
DATA = os.path.join(ROOT, "data")
os.makedirs(CACHE, exist_ok=True)
os.makedirs(DATA, exist_ok=True)

UA = "trivandrum-gate-tracker/0.1 (personal project)"

# The map rectangle we care about: Kollam in the north down to Nagercoil in the south.
BBOX = (8.05, 76.45, 8.95, 77.50)

# Mirrors of the map search service. If one is busy we try the next.
OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]

SCHEDULES_URL = "https://raw.githubusercontent.com/datameet/railways/master/schedules.json"
TRAINS_URL = "https://raw.githubusercontent.com/datameet/railways/master/trains.json"

# Two dots closer than this are the same gate seen on parallel tracks.
GATE_MERGE_M = 60
# A crossing further than this from the line is on some other track; ignore it.
GATE_MAX_OFF_LINE_M = 4000

# How long the gate is shut, until we learn better from real reports.
DEFAULT_CLOSE_LEAD_S = 300   # shuts ~5 min before the train passes
DEFAULT_OPEN_LAG_S = 120     # opens ~2 min after it has gone


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def haversine(a, b, c, d):
    """Real distance in metres between two map points."""
    R = 6371000.0
    p = math.pi / 180
    h = (math.sin((c - a) * p / 2) ** 2
         + math.cos(a * p) * math.cos(c * p) * math.sin((d - b) * p / 2) ** 2)
    return 2 * R * math.asin(math.sqrt(h))


def fetch(url, dest, data=None):
    """Download a file once and keep it. Later runs reuse the saved copy."""
    path = os.path.join(CACHE, dest)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        log(f"  cached  {dest}")
        return path
    body = data.encode() if data else None
    req = urllib.request.Request(url, data=body, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=300) as r, open(path, "wb") as f:
        f.write(r.read())
    log(f"  fetched {dest}  ({os.path.getsize(path)} bytes)")
    return path


def overpass(query, dest, tries=4):
    """Ask the map a question, retrying on the mirrors when a server is busy."""
    path = os.path.join(CACHE, dest)
    if os.path.exists(path):
        try:
            return json.load(open(path))
        except json.JSONDecodeError:
            os.remove(path)
    last = None
    for attempt in range(tries):
        for url in OVERPASS:
            try:
                req = urllib.request.Request(
                    url,
                    data=urllib.parse.urlencode({"data": query}).encode(),
                    headers={"User-Agent": UA,
                             "Content-Type": "application/x-www-form-urlencoded"},
                )
                with urllib.request.urlopen(req, timeout=180) as r:
                    raw = r.read()
                obj = json.loads(raw)
                with open(path, "wb") as f:
                    f.write(raw)
                log(f"  map ok  {dest}  ({len(obj['elements'])} items)")
                return obj
            except Exception as e:
                last = f"{url}: {e}"
        wait = 5 * (attempt + 1)
        log(f"  map busy, waiting {wait}s  ({last})")
        time.sleep(wait)
    raise SystemExit(f"Could not reach the map service. Last error: {last}")


def node_point(e):
    lat = e.get("lat") or e.get("center", {}).get("lat")
    lon = e.get("lon") or e.get("center", {}).get("lon")
    return lat, lon


# ---------------------------------------------------------------- stations
def load_stations():
    s, w, n, e = BBOX
    q = f"""[out:json][timeout:180];
(node["railway"~"^(station|halt|stop)$"]({s},{w},{n},{e});
 way["railway"~"^(station|halt)$"]({s},{w},{n},{e}););
out center tags;"""
    found = {}
    for el in overpass(q, "stations.json")["elements"]:
        t = el.get("tags", {})
        code = (t.get("ref") or t.get("railway:ref") or "").strip().upper()
        lat, lon = node_point(el)
        if not code or lat is None:
            continue
        # keep the first sighting; later duplicates are the same station re-tagged
        found.setdefault(code, {"code": code, "name": t.get("name", code),
                                "lat": lat, "lon": lon})
    return found


# ---------------------------------------------------------------- timetable
def load_schedules():
    fetch(SCHEDULES_URL, "schedules.json")
    fetch(TRAINS_URL, "trains.json")
    rows = json.load(open(os.path.join(CACHE, "schedules.json")))
    meta = {}
    for f in json.load(open(os.path.join(CACHE, "trains.json")))["features"]:
        p = f["properties"]
        meta[str(p["number"])] = {"type": p.get("type", ""), "zone": p.get("zone", "")}
    trains = collections.OrderedDict()
    for r in rows:
        trains.setdefault(str(r["train_number"]), []).append(r)
    return trains, meta


def corridor_order(trains, station_codes):
    """
    Work out the order of stations along the line, by trusting the railway:
    find the train that stops at the most of our stations and use its stop order.
    """
    best, best_stops = None, []
    for num, stops in trains.items():
        mine = [r for r in stops if r["station_code"] in station_codes]
        if len(mine) > len(best_stops):
            best, best_stops = num, mine
    order = [r["station_code"] for r in best_stops]
    # de-duplicate, keeping first appearance
    seen, ordered = set(), []
    for c in order:
        if c not in seen:
            seen.add(c)
            ordered.append(c)
    log(f"  order taken from train {best} ({trains[best][0]['train_name']}), "
        f"{len(ordered)} stops")
    return ordered


def anchor_codes(trains, box_codes):
    """Stations on OUR line = the ones that trains calling at Trivandrum Central use."""
    hit = collections.Counter()
    for num, stops in trains.items():
        codes = {r["station_code"] for r in stops}
        if "TVC" not in codes:
            continue
        for c in codes & box_codes:
            hit[c] += 1
    return {c for c, n in hit.items() if n >= 2}


# ---------------------------------------------------------------- gates
def load_gates():
    s, w, n, e = BBOX
    q = f"""[out:json][timeout:180];
node["railway"="level_crossing"]({s},{w},{n},{e});
out body;"""
    pts = [(el["id"], el["lat"], el["lon"], el.get("tags", {}))
           for el in overpass(q, "crossings.json")["elements"]]
    merged = []
    for oid, lat, lon, tags in pts:
        for m in merged:
            if haversine(m["lat"], m["lon"], lat, lon) < GATE_MERGE_M:
                m["tracks"] += 1
                m["osm_ids"].append(oid)
                break
        else:
            merged.append({"lat": lat, "lon": lon, "tracks": 1, "osm_ids": [oid],
                           "barrier": tags.get("crossing:barrier", ""),
                           "osm_name": tags.get("name", "")})
    log(f"  {len(pts)} crossing dots merged into {len(merged)} gates")
    return merged


def reverse_geocode(lat, lon, cache):
    """Ask a free address service what place a map point is in."""
    key = f"{lat:.5f},{lon:.5f}"
    if key in cache:
        return cache[key]
    url = ("https://nominatim.openstreetmap.org/reverse?format=jsonv2"
           f"&lat={lat}&lon={lon}&zoom=17&addressdetails=1")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            j = json.loads(r.read())
        a = j.get("address", {})
        out = {
            "road": a.get("road") or "",
            "locality": (a.get("suburb") or a.get("village") or a.get("town")
                         or a.get("neighbourhood") or a.get("city_district")
                         or a.get("city") or a.get("county") or ""),
        }
    except Exception as ex:
        log(f"    address lookup failed for {key}: {ex}")
        out = {"road": "", "locality": ""}
    cache[key] = out
    time.sleep(1.1)          # the free service asks for one request per second
    return out



# ---------------------------------------------------------------- the rails
def load_rail_graph():
    """
    Download the real shape of the tracks and build a network of points.
    Each gate is itself a point on the track, so once we know how far along
    the line each point sits, we know exactly where every gate is.

    Double track is drawn as two separate lines in the map data, joined only
    at the switch points, so we must keep those switches in or the network
    falls into two halves.
    """
    s, w, n, e = BBOX
    q = f"""[out:json][timeout:300];
(way["railway"="rail"][!"service"]({s},{w},{n},{e});
 way["railway"="rail"]["service"="crossover"]({s},{w},{n},{e}););
out geom;"""
    ways = overpass(q, "rails.json")["elements"]
    pos, adj = {}, collections.defaultdict(list)
    for way in ways:
        ids, geo = way.get("nodes", []), way.get("geometry", [])
        if len(ids) != len(geo):
            continue
        for i, (nid, pt) in enumerate(zip(ids, geo)):
            pos[nid] = (pt["lat"], pt["lon"])
            if i:
                prev = ids[i - 1]
                d = haversine(*pos[prev], pt["lat"], pt["lon"])
                adj[prev].append((nid, d))
                adj[nid].append((prev, d))
    log(f"  {len(ways)} track segments, {len(pos)} points")
    stitch(pos, adj)
    return pos, adj


def stitch(pos, adj, radius=20.0):
    """
    Join track points that are all but touching. Parallel tracks sit a few
    metres apart and are the same distance along the line, so linking them
    costs nothing and keeps the network in one piece.
    """
    cell = {}
    step = radius / 111320.0
    for nid, (la, lo) in pos.items():
        cell.setdefault((int(la / step), int(lo / step)), []).append(nid)
    added = 0
    for (ci, cj), bucket in cell.items():
        near = []
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                near += cell.get((ci + di, cj + dj), [])
        for a in bucket:
            for b in near:
                if a >= b:
                    continue
                d = haversine(*pos[a], *pos[b])
                if d <= radius:
                    adj[a].append((b, d))
                    adj[b].append((a, d))
                    added += 1
    log(f"  stitched {added} near-touching points")


def components(pos, adj):
    seen, out = set(), []
    for n in pos:
        if n in seen:
            continue
        stack, comp = [n], []
        seen.add(n)
        while stack:
            u = stack.pop()
            comp.append(u)
            for v, _ in adj[u]:
                if v not in seen:
                    seen.add(v)
                    stack.append(v)
        out.append(comp)
    out.sort(key=len, reverse=True)
    return out


def chainage_from(pos, adj, origin):
    """Walk the rails outward from one end, noting the distance to every point."""
    import heapq
    dist = {origin: 0.0}
    pq = [(0.0, origin)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, 1e18):
            continue
        for v, wgt in adj[u]:
            nd = d + wgt
            if nd < dist.get(v, 1e18):
                dist[v] = nd
                heapq.heappush(pq, (nd, v))
    return dist


def nearest_point(pos_items, lat, lon):
    best, bid = 1e18, None
    for nid, (la, lo) in pos_items:
        d = haversine(la, lo, lat, lon)
        if d < best:
            best, bid = d, nid
    return bid, best


# ---------------------------------------------------------------- main
def main():
    log("1. stations from the map")
    box = load_stations()

    log("2. national timetable")
    trains, meta = load_schedules()

    log("3. picking out our line")
    mine = anchor_codes(trains, set(box))
    ordered = [c for c in corridor_order(trains, mine) if c in box]
    # any station the map knows but no train listed in order: slot in by latitude
    missing = mine - set(ordered)
    if missing:
        log(f"  slotting in by position: {sorted(missing)}")
        rest = sorted(missing, key=lambda c: -box[c]["lat"])
        ordered = sorted(set(ordered) | missing,
                         key=lambda c: -box[c]["lat"]) if len(ordered) < 3 else ordered + rest
        ordered = sorted(ordered, key=lambda c: -box[c]["lat"])

    stations = [dict(box[c]) for c in ordered]
    km = 0.0
    for i, st in enumerate(stations):
        if i:
            km += haversine(stations[i - 1]["lat"], stations[i - 1]["lon"],
                            st["lat"], st["lon"])
        st["km"] = round(km / 1000, 3)
    log(f"  {len(stations)} stations, line length {stations[-1]['km']} km")

    log("4. the real shape of the tracks")
    pos, adj = load_rail_graph()
    items = list(pos.items())

    # Use the stretch of track that Trivandrum Central sits on, and start the
    # ruler at its northern end so the numbers grow as you travel south.
    comps = components(pos, adj)
    log(f"  track falls into {len(comps)} pieces, sizes {[len(c) for c in comps[:5]]}")
    tvc = next(s for s in stations if s["code"] == "TVC")
    main = max(comps, key=lambda c: (
        1 if min(haversine(*pos[n], tvc["lat"], tvc["lon"]) for n in c) < 500 else 0,
        len(c)))
    origin = max(main, key=lambda n: pos[n][0])
    dist = chainage_from(pos, adj, origin)
    log(f"  main stretch: {len(main)} points, measured {len(dist)}")

    # re-measure each station by how far along the rails it sits
    reachable = [(nid, pos[nid]) for nid in dist]
    placed = 0
    for st in stations:
        nid, off = nearest_point(reachable, st["lat"], st["lon"])
        if nid is not None and off < 1500:
            st["km"] = round(dist[nid] / 1000, 3)
            st["offTrackM"] = round(off)
            placed += 1
        else:
            st["offTrackM"] = None
    log(f"  {placed}/{len(stations)} stations placed on the rails")
    stations.sort(key=lambda s: s["km"])
    log(f"  line runs {stations[0]['code']} (0 km) to "
        f"{stations[-1]['code']} ({stations[-1]['km']} km)")

    log("5. gates from the map")
    gates = load_gates()

    log("6. naming the gates (free address service, ~1 per second)")
    geocache_path = os.path.join(CACHE, "geocode.json")
    geocache = json.load(open(geocache_path)) if os.path.exists(geocache_path) else {}

    out_gates, skipped = [], 0
    for g in gates:
        # a level crossing IS a point on the track, so look it up directly
        gkm = None
        for oid in g["osm_ids"]:
            if oid in dist:
                gkm = dist[oid] / 1000
                break
        if gkm is None:
            nid, off = nearest_point(reachable, g["lat"], g["lon"])
            if nid is None or off > 150:
                skipped += 1
                continue
            gkm = dist[nid] / 1000

        # which two stations does this km mark fall between?
        after = [i for i, s in enumerate(stations) if s["km"] >= gkm]
        before = [i for i, s in enumerate(stations) if s["km"] <= gkm]
        if not after or not before:
            skipped += 1
            continue
        a, b = before[-1], after[0]
        if a == b:
            a = max(0, a - 1)

        addr = reverse_geocode(g["lat"], g["lon"], geocache)
        label = addr["locality"] or addr["road"] or f"{stations[a]['code']}-{stations[b]['code']}"
        out_gates.append({
            "id": "",
            "name": label,
            "road": addr["road"],
            "locality": addr["locality"],
            "lat": round(g["lat"], 6),
            "lon": round(g["lon"], 6),
            "km": round(gkm, 3),
            "between": [stations[a]["code"], stations[b]["code"]],
            "tracks": g["tracks"],
            "barrier": g["barrier"],
            "closeLeadSec": DEFAULT_CLOSE_LEAD_S,
            "openLagSec": DEFAULT_OPEN_LAG_S,
            "verified": False,
            "osmIds": g["osm_ids"],
        })
        json.dump(geocache, open(geocache_path, "w"))

    log(f"  {len(out_gates)} gates placed, {skipped} skipped (not on this line)")
    out_gates.sort(key=lambda g: g["km"])
    for i, g in enumerate(out_gates):
        g["id"] = f"{g['between'][0]}-{g['between'][1]}-{i:02d}"

    # Several crossings can sit in the same village, and a list of four
    # "Polayathodu" entries helps nobody. Add the road, then a number.
    def retitle(group_key):
        counts = collections.Counter(g[group_key] for g in out_gates)
        for g in out_gates:
            if counts[g[group_key]] > 1 and g["road"] \
                    and g["road"].lower() not in g["name"].lower():
                g["name"] = f"{g['name']} \u2013 {g['road']}"
    retitle("name")
    counts = collections.Counter(g["name"] for g in out_gates)
    nth = collections.Counter()
    for g in out_gates:
        if counts[g["name"]] > 1:
            nth[g["name"]] += 1
            g["name"] = f"{g['name']} #{nth[g['name']]}"

    log("7. trimming the timetable to our line")
    codes = {s["code"] for s in stations}
    kms = {s["code"]: s["km"] for s in stations}
    tt = []
    for num, stops in trains.items():
        mine_stops = [r for r in stops if r["station_code"] in codes]
        if len(mine_stops) < 2:
            continue
        seq = [{"code": r["station_code"],
                "arr": None if r["arrival"] in (None, "None") else r["arrival"][:5],
                "dep": None if r["departure"] in (None, "None") else r["departure"][:5],
                "day": r["day"]} for r in mine_stops]
        first, last = kms[seq[0]["code"]], kms[seq[-1]["code"]]
        tt.append({
            "number": num,
            "name": stops[0]["train_name"],
            "type": meta.get(num, {}).get("type", ""),
            "direction": "south" if last > first else "north",
            "stops": seq,
        })

    json.dump(stations, open(os.path.join(DATA, "stations.json"), "w"), indent=1)
    json.dump(out_gates, open(os.path.join(DATA, "gates.json"), "w"), indent=1)
    json.dump({
        "source": "datameet/railways (Ministry of Railways open data)",
        "caveat": "Planned times only. Does not record which days of the week a train runs.",
        "trains": tt,
    }, open(os.path.join(DATA, "timetable.json"), "w"), indent=1)

    log(f"\ndone: {len(stations)} stations, {len(out_gates)} gates, {len(tt)} trains")


if __name__ == "__main__":
    main()
