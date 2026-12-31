// Moves sparse vehicle points onto the roads and tracks of the map tiles, all inside the browser.
// Anything without one clear route keeps its straight line: a wrong road is worse than a short cut.
import { merc, unmerc } from './story.js?v=5';

const MAIN = ['motorway', 'trunk', 'primary', 'secondary'], SMALL = ['tertiary', 'minor', 'service'];
// Which map lines a way of travelling can use, and the longest gap (m) between two points worth guessing.
const NETWORKS = [
  { modes: ['IN_PASSENGER_VEHICLE', 'MOTORCYCLING', 'IN_BUS', 'IN_TAXI'], classes: [...MAIN, ...SMALL], gap: 20000 },
  { modes: ['IN_TRAIN'], classes: ['rail'], gap: 15000 },
  { modes: ['IN_SUBWAY', 'IN_TRAM'], classes: ['transit'], gap: 5000 },
];
// Zoom 12 has every public road and is the closest the camera gets. Its tiles are up to 10 km wide,
// so the map server cannot see which street was taken.
const ZOOM = 12, EXTENT = 4096, WORLD = 2 ** ZOOM * EXTENT; // coordinates below are whole-world tile units (~2.4 m)
const CELL = 64; // grid square for lookups, in units
const LONG = 5000; // over a gap longer than this (m) only main roads are considered
// How far (m) a point may be from its road, and two routes from each other before they count as different.
// Both grow with the gap to the next point: 200 m matters in a side street, not on a 10 km motorway stretch.
const near = (gap) => Math.min(150, Math.max(35, 0.02 * gap));
const stray = (gap) => Math.max(60, 0.03 * gap);
const MAX_TILES = 100, MAX_MS = 15000;

const toWorld = (c) => merc(c).map((v) => v * WORLD);
const metres = (c) => (40075016.7 / WORLD) * Math.cos((c[1] * Math.PI) / 180);
const reach = (d) => 1.3 * d + 100; // the longest believable route (m) for a straight gap of d
const cellKey = (x, y) => Math.floor(x / CELL) * 2 ** 24 + Math.floor(y / CELL);

// Reads the lines of the "transportation" layer from a vector tile (protobuf).
export function decode(bytes) {
  const text = new TextDecoder();
  let i = 0;
  const varint = () => { let n = 0, m = 1, b; do { b = bytes[i++]; n += (b & 127) * m; m *= 128; } while (b & 128); return n; };
  const signed = () => { const n = varint(); return n % 2 ? -(n + 1) / 2 : n / 2; };
  const string = (end) => text.decode(bytes.subarray(i, end));
  // Calls on(field, end, number) for every field up to `stop`. `end` is where a field with contents finishes.
  const fields = (stop, on) => {
    while (i < stop) {
      const tag = varint(), type = tag % 8;
      const end = type === 2 ? varint() + i : type === 1 ? i + 8 : type === 5 ? i + 4 : 0;
      on(tag >> 3, end, type ? null : varint());
      if (end) i = end;
    }
  };
  const lines = [];
  fields(bytes.length, (field, layerEnd) => {
    if (field !== 3) return;
    const keys = [], values = [], features = [];
    let name;
    fields(layerEnd, (f, end) => {
      if (f === 1) name = string(end);
      else if (f === 2) features.push([i, end]);
      else if (f === 3) keys.push(string(end));
      else if (f === 4) fields(end, (kind, e, n) => values.push(kind === 1 ? string(e) : n)); // only text and layer are used below
    });
    if (name !== 'transportation') return;
    for (const [start, stop] of features) {
      const tags = {}, parts = [];
      let type;
      i = start;
      fields(stop, (f, end, number) => {
        if (f === 3) type = number;
        else if (f === 2) while (i < end) { const key = keys[varint()]; tags[key] = values[varint()]; }
        else if (f === 4) {
          let x = 0, y = 0;
          while (i < end) {
            const command = varint();
            if (command % 8 === 7) continue;
            for (let n = command >> 3; n--;) {
              x += signed(); y += signed();
              if (command % 8 === 1) parts.push([]);
              parts.at(-1).push([x, y]);
            }
          }
        }
      });
      // Lines only meet where they are on the same level: a bridge does not touch the road below.
      if (type === 2) for (const points of parts) lines.push({ class: tags.class, level: `${tags.brunnel ?? ''}${tags.layer ?? 0}`, points });
    }
  });
  return lines;
}

// Closest spot to p on the segment a-b: [distance, how far along (0 to 1), spot].
function project(p, a, b) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  const spot = [a[0] + t * dx, a[1] + t * dy];
  return [dist(p, spot), t, spot];
}
const dist = (a, b) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2);

// Joins lines into a network you can route on. Only the wanted grid squares are kept,
// without small roads where wanted is false.
export function network(lines, wanted) {
  const nodes = [], links = [], ids = new Map(), segments = [], grid = new Map();
  const addNode = (c) => links.push([]) && nodes.push(c) - 1;
  const nodeAt = (c) => { const k = c[0] * 2 ** 26 + c[1]; if (!ids.has(k)) ids.set(k, addNode(c)); return ids.get(k); };
  for (const { class: kind, points, level } of lines) {
    const small = SMALL.includes(kind);
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      if (!dist(a, b)) continue;
      const x0 = Math.min(a[0], b[0]) - 3, x1 = Math.max(a[0], b[0]) + 3, y0 = Math.min(a[1], b[1]) - 3, y1 = Math.max(a[1], b[1]) + 3;
      let segment;
      for (let x = Math.floor(x0 / CELL); x <= x1 / CELL; x++) {
        for (let y = Math.floor(y0 / CELL); y <= y1 / CELL; y++) {
          const key = x * 2 ** 24 + y;
          if (!wanted.has(key) || (small && !wanted.get(key)) || project([(x + 0.5) * CELL, (y + 0.5) * CELL], a, b)[0] > CELL) continue;
          // stops: every junction along the segment, as [how far along, node]
          segment ??= { a, b, x0, x1, y0, y1, level, ends: [i === 1, i === points.length - 1], stops: [[0, nodeAt(a)], [1, nodeAt(b)]] };
          (grid.get(key) || grid.set(key, []).get(key)).push(segment);
        }
      }
      if (segment) segments.push(segment);
    }
  }
  // A vertex on another line joins it. The end of a line does so on any level (bridge ramps, tile edges).
  const touch = (s, o, key) => [s.a, s.b].forEach((c, end) => {
    if (c[0] < o.x0 || c[0] > o.x1 || c[1] < o.y0 || c[1] > o.y1 || (o.level !== s.level && !s.ends[end]) || cellKey(...c) !== key) return;
    const [d, t] = project(c, o.a, o.b);
    if (d <= 3) o.stops.push([t, s.stops[end][1]]);
  });
  for (const [key, here] of grid) {
    for (let i = 0; i < here.length; i++) {
      const s = here[i];
      for (let j = i + 1; j < here.length; j++) {
        const o = here[j];
        if (s.x0 > o.x1 || o.x0 > s.x1 || s.y0 > o.y1 || o.y0 > s.y1) continue;
        touch(s, o, key);
        touch(o, s, key);
        if (o.level !== s.level) continue;
        const rx = s.b[0] - s.a[0], ry = s.b[1] - s.a[1], qx = o.b[0] - o.a[0], qy = o.b[1] - o.a[1];
        const x = o.a[0] - s.a[0], y = o.a[1] - s.a[1], cross = rx * qy - ry * qx;
        const t = (x * qy - y * qx) / cross, u = (x * ry - y * rx) / cross;
        if (!(t > 0 && t < 1 && u > 0 && u < 1)) continue;
        const c = [s.a[0] + t * rx, s.a[1] + t * ry];
        if (cellKey(...c) !== key) continue;
        const node = addNode(c);
        s.stops.push([t, node]);
        o.stops.push([u, node]);
      }
    }
  }
  for (const { stops } of segments) {
    stops.sort((p, q) => p[0] - q[0]);
    for (let i = 1; i < stops.length; i++) {
      const [m, n] = [stops[i - 1][1], stops[i][1]];
      if (m === n) continue;
      const d = dist(nodes[m], nodes[n]);
      links[m].push([n, d]);
      links[n].push([m, d]);
    }
  }
  return { nodes, links, grid };
}

// The few closest spots on the network around p.
function spots({ grid }, p, radius) {
  const found = new Map();
  for (let x = p[0] - radius; x < p[0] + radius + CELL; x += CELL) {
    for (let y = p[1] - radius; y < p[1] + radius + CELL; y += CELL) {
      for (const s of grid.get(cellKey(x, y)) || []) {
        const [d, t, c] = project(p, s.a, s.b);
        if (d <= radius) found.set(s, { s, t, c, d });
      }
    }
  }
  const best = [];
  for (const spot of [...found.values()].sort((a, b) => a.d - b.d)) {
    if (best.length < 3 && best.every((o) => dist(o.c, spot.c) > 4)) best.push(spot);
  }
  return best;
}

// The junctions on both sides of a spot.
function sides({ s, t }) {
  const after = Math.max(1, s.stops.findIndex(([at]) => at >= t));
  return [s.stops[after - 1][1], s.stops[after][1]];
}

// Shortest routes from any of `starts` to each of `goals`, none longer than `limit`.
// Links in `avoid` count as 20% longer, which brings out the second-best route.
function routes({ nodes, links }, starts, goals, limit, avoid) {
  const best = new Map(), from = new Map(), done = new Set(), heap = [];
  const push = (total, node) => {
    let i = heap.push([total, node]) - 1;
    while (i && heap[(i - 1) >> 1][0] > heap[i][0]) { const up = (i - 1) >> 1; [heap[i], heap[up]] = [heap[up], heap[i]]; i = up; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        let low = i;
        for (const child of [2 * i + 1, 2 * i + 2]) if (child < heap.length && heap[child][0] < heap[low][0]) low = child;
        if (low === i) break;
        [heap[i], heap[low]] = [heap[low], heap[i]];
        i = low;
      }
    }
    return top;
  };
  const reachNode = (node, cost, parent) => {
    if (cost >= (best.get(node) ?? Infinity)) return;
    let ahead = Infinity; // A*: search towards the goals first, skip what cannot reach one within the limit
    for (const g of goals) ahead = Math.min(ahead, dist(nodes[node], g.c));
    if (cost + ahead > limit) return;
    best.set(node, cost);
    from.set(node, parent);
    push(cost + ahead, node);
  };
  for (const start of starts) for (const n of sides(start)) reachNode(n, dist(start.c, nodes[n]), start);
  const waiting = new Set(goals.flatMap(sides));
  while (heap.length && waiting.size) {
    const [total, node] = pop();
    if (total > limit) break;
    if (done.has(node)) continue;
    done.add(node);
    // Once one goal is reached, goals much further along are no match any more: stop looking for them.
    if (waiting.delete(node)) for (const g of goals) if (sides(g).includes(node)) limit = Math.min(limit, best.get(node) + dist(nodes[node], g.c) + 100);
    for (const [next, d] of links[node]) reachNode(next, best.get(node) + d * (avoid?.has(node * nodes.length + next) ? 1.2 : 1), node);
  }
  return goals.map((goal) => {
    const direct = starts.find((s) => s.s === goal.s);
    let route = direct && !avoid ? { length: dist(direct.c, goal.c), path: [direct.c, goal.c], used: [] } : null;
    for (const end of sides(goal)) {
      const length = (best.get(end) ?? Infinity) + dist(nodes[end], goal.c);
      if (length > limit || length >= (route?.length ?? Infinity)) continue;
      const path = [goal.c], used = [];
      let at = end;
      for (; typeof at === 'number'; at = from.get(at)) { path.push(nodes[at]); used.push(at); }
      path.push(at.c);
      route = { length, path: path.reverse(), used };
    }
    return route;
  });
}

// How far two routes are from each other at their widest.
const toPath = (p, path) => Math.min(...path.slice(1).map((b, i) => project(p, path[i], b)[0]));
const apart = (a, b) => Math.max(...a.map((p) => toPath(p, b)), ...b.map((p) => toPath(p, a)));

// Drops points that change the line by less than one unit.
function simplify(path) {
  let far = 0, at;
  for (let i = 1; i < path.length - 1; i++) { const [d] = project(path[i], path[0], path.at(-1)); if (d > far) [far, at] = [d, i]; }
  return far < 1 ? [path[0], path.at(-1)] : [...simplify(path.slice(0, at + 1)), ...simplify(path.slice(at)).slice(1)];
}

// Finds the roads behind one trip. Takes [lng, lat] points, returns for every gap the route or null.
export function match(net, coords, maxGap) {
  const points = coords.map(toWorld);
  const gaps = points.slice(1).map((p, i) => dist(points[i], p) * metres(coords[i]));
  const layers = points.map((p, i) => spots(net, p, near(Math.min(gaps[i - 1] ?? Infinity, gaps[i] ?? Infinity)) / metres(coords[i])).map((spot) => ({ ...spot, cost: Infinity })));
  // Viterbi: the chain of spots that stays close to the points and drives no needless distance.
  const offset = (spot, unit) => (spot.d * unit) ** 2 / (2 * 15 ** 2);
  layers.forEach((layer, i) => {
    const unit = metres(coords[i]);
    if (i && gaps[i - 1] <= maxGap) {
      for (const start of layers[i - 1]) {
        if (!layer.length) break;
        routes(net, [start], layer, reach(gaps[i - 1]) / unit).forEach((route, k) => {
          const cost = route && start.cost + Math.abs(route.length * unit - gaps[i - 1]) / 40 + offset(layer[k], unit);
          if (route && cost < layer[k].cost) Object.assign(layer[k], { cost, back: start, route });
        });
      }
    }
    // No way to get here: start a new chain.
    if (layer.every((spot) => spot.cost === Infinity)) for (const spot of layer) spot.cost = offset(spot, unit);
  });
  const result = gaps.map(() => null);
  let spot;
  for (let i = layers.length - 1; i > 0; i--) {
    spot ??= layers[i].reduce((a, b) => (b.cost < (a?.cost ?? Infinity) ? b : a), null);
    const { route, back } = spot ?? {};
    if (route) {
      const unit = metres(coords[i]), avoid = new Set();
      route.used.forEach((n, k) => k && avoid.add(n * net.nodes.length + route.used[k - 1]).add(route.used[k - 1] * net.nodes.length + n));
      // Another route about as short, but somewhere else? Then nobody can tell which one was taken.
      const others = routes(net, layers[i - 1], layers[i], (route.length * 1.2) + 1, avoid);
      const clear = others.every((o) => !o || apart(o.path, route.path) * unit <= stray(gaps[i - 1]));
      if (clear) result[i - 1] = simplify(route.path);
    }
    spot = back;
  }
  return result;
}

// Tiles and grid squares that a believable route between a and b can touch.
function* squares(a, b, size, range) {
  const pad = (range - dist(a, b)) / 2;
  for (let x = Math.floor((Math.min(a[0], b[0]) - pad) / size); x <= (Math.max(a[0], b[0]) + pad) / size; x++) {
    for (let y = Math.floor((Math.min(a[1], b[1]) - pad) / size); y <= (Math.max(a[1], b[1]) + pad) / size; y++) yield [x, y];
  }
}

// Returns the days with vehicle trips moved onto roads. loadTile(z, x, y, signal) gives the bytes of a map tile.
export async function followRoads(days, loadTile) {
  const stop = performance.now() + MAX_MS;
  const trips = [], uses = new Map();
  for (const day of days) {
    for (const p of day.points) {
      const kind = NETWORKS.findIndex((n) => n.modes.includes(p.mode));
      if (kind < 0) continue;
      let trip = trips.at(-1);
      if (trip?.day !== day || trip.id !== p.trip) trips.push(trip = { day, id: p.trip, kind, points: [], tiles: [], ready: [] });
      trip.points.push(p);
    }
  }
  for (const trip of trips) {
    trip.points.slice(1).forEach((p, i) => {
      const [a, b] = [toWorld(trip.points[i].c), toWorld(p.c)], unit = metres(p.c), d = dist(a, b) * unit;
      if (!(d <= NETWORKS[trip.kind].gap)) return;
      trip.tiles[i] = [...squares(a, b, EXTENT, reach(d) / unit)].map(String);
      for (const key of trip.tiles[i]) uses.set(key, (uses.get(key) || 0) + 1);
    });
  }

  // The most travelled areas first, a few at a time, and never more than MAX_TILES.
  const queue = [...uses].sort((a, b) => b[1] - a[1]).slice(0, MAX_TILES).map(([key]) => key), tiles = new Map();
  const signal = AbortSignal.timeout(MAX_MS * 0.6);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let key; (key = queue.shift());) {
      const [x, y] = key.split(',').map(Number), side = 2 ** ZOOM;
      try {
        const lines = decode(await loadTile(ZOOM, ((x % side) + side) % side, y, signal));
        for (const line of lines) for (const c of line.points) { c[0] += x * EXTENT; c[1] += y * EXTENT; }
        tiles.set(key, lines);
      } catch { /* this area keeps its straight lines */ }
    }
  }));

  const routed = new Map();
  let rest = 0;
  for (const [kind, { classes, gap }] of NETWORKS.entries()) {
    const wanted = new Map(), mine = trips.filter((t) => t.kind === kind);
    for (const { points, tiles: need } of mine) {
      need.forEach((keys, i) => {
        if (!keys.every((key) => tiles.has(key))) return;
        const [a, b] = [toWorld(points[i].c), toWorld(points[i + 1].c)], range = reach(dist(a, b) * metres(points[i].c)) / metres(points[i].c);
        const short = range * metres(points[i].c) <= reach(LONG);
        for (const [x, y] of squares(a, b, CELL, range)) {
          const middle = [(x + 0.5) * CELL, (y + 0.5) * CELL];
          const key = x * 2 ** 24 + y;
          if (dist(a, middle) + dist(middle, b) <= range + 2 * CELL) wanted.set(key, wanted.get(key) || short);
        }
      });
    }
    if (!wanted.size) continue;
    const net = network([...tiles.values()].flat().filter((line) => classes.includes(line.class)), wanted);
    for (const trip of mine) {
      if (performance.now() > stop) break; // a slow phone keeps the rest as it was
      if (performance.now() > rest) { // let the page breathe
        await new Promise((ok) => setTimeout(ok));
        rest = performance.now() + 50;
      }
      const found = match(net, trip.points.map((p) => p.c), gap).map((route, i) => (trip.tiles[i]?.every((key) => tiles.has(key)) ? route : null));
      trip.points.forEach((p, i) => routed.set(p, [found[i - 1], found[i]]));
    }
  }

  return days.map((day) => ({
    ...day,
    points: day.points.flatMap((p, i) => {
      const [route, onward] = routed.get(p) || [];
      if (!route) return [p];
      // The point itself moves to the road, unless a straight line starts or ends there.
      const before = day.points[i - 1], path = route.map((c) => unmerc(c.map((v) => v / WORLD)));
      if (routed.get(before)[0]) path.shift();
      if (!onward) path.push(p.c);
      const lengths = path.map((c, k) => dist(c, path[k - 1] ?? before.c)), total = lengths.reduce((a, b) => a + b) || 1;
      // leg: which straight line this piece replaces and how much of it, so the video keeps its timing.
      return path.map((c, k) => ({ ...p, c, leg: [before.c, p.c, lengths[k] / total] }));
    }),
  }));
}
