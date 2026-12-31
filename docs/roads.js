// Moves sparse vehicle points onto the roads and tracks of the map tiles, all inside the browser.
// Between two points the line takes the best route over the network. Roads that other trips use are
// preferred, so a way travelled every day becomes one line. Without any route the line stays straight.
import { merc, unmerc } from './story.js?v=9';

// Which map lines a way of travelling can use, each with its cost per metre: the lower, the more likely.
const NETWORKS = [
  {
    modes: ['IN_PASSENGER_VEHICLE', 'MOTORCYCLING', 'IN_BUS', 'IN_TAXI'],
    main: { motorway: 0.85, trunk: 0.85, primary: 0.85, secondary: 0.9, tertiary: 1 },
    snap: 300,
    small: { minor: 1.15, service: 1.4, busway: 1.4, track: 1.6 },
  },
  { modes: ['IN_TRAIN'], main: { rail: 1 }, small: {}, snap: 2000 }, // few tracks to confuse, and poor GPS at speed
  { modes: ['IN_SUBWAY', 'IN_TRAM'], main: { transit: 1 }, small: {}, snap: 800 },
];
// Zoom 13 has every small road and is used where a trip needs it: tiles up to 5 km wide, so the map server
// cannot see which street was taken. Zoom 12 fills in the main roads between far apart points.
const FINE = 13, COARSE = 12, MAX_FINE = 130, MAX_COARSE = 60, MAX_MS = 25000;
const EXTENT = 4096, WORLD = 2 ** FINE * EXTENT; // coordinates below are whole-world zoom 13 tile units (~1.2 m)
const CELL = 64; // grid square for lookups, in units
const LONG = 2500; // over a gap longer than this (m) small roads only count near its two points
const around = (d) => Math.min(4000, Math.max(1000, 0.2 * d)); // that near (m)
const MAX_GAP = 60000; // two points further apart than this (m) keep their straight line
const SNAP = 60; // how far (m) to look for roads around a point; up to `snap` of the network if nothing is near
const JOIN = 2, JOIN_END = 10; // how close (units) a corner of a line touches another line, and its end: tiles leave small breaks at junctions
const NOISE = 30; // a road 70 m from a point costs as much as going there and back; nearer is likely GPS noise
const PULL = 0.6; // cost per metre assumed for the rest of the way: higher is faster, lower finds slightly better routes
const DETOUR = 200; // how much further (units) to search for a better spot once one is reached

const toWorld = (c) => merc(c).map((v) => v * WORLD);
const metres = (c) => (40075016.7 / WORLD) * Math.cos((c[1] * Math.PI) / 180);
const reach = (d) => 1.3 * d + 200; // roads are loaded for routes up to this long (m) over a straight gap of d
// Small whole numbers are much faster to look up. Squares 2,500 km apart share a key, which does no harm.
const squareKey = (x, y) => ((x & 32767) << 15) | (y & 32767);
const cellKey = (x, y) => squareKey(Math.floor(x / CELL), Math.floor(y / CELL));
// How much cheaper a road gets with the number of trips on it: 1, 0.67, 0.56 ... 0.25.
const REUSE = Float64Array.from({ length: 64 }, (_, n) => 1 / (1 + 0.5 * Math.log2(1 + n)));
const reuse = (n) => REUSE[Math.min(n, 63)];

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

// Joins lines into a network you can route on. Lines are { class, level, points, cost, small, coarse }.
// Small roads are only kept in the wanted grid squares; coarse lines only where no fine tile covers them.
export function network(lines, wanted, isFine = () => false) {
  const nodes = [], ids = new Map(), segments = [], grid = new Map();
  const addNode = (c) => nodes.push(c) - 1;
  const nodeAt = (c) => { const k = c[0] * 2 ** 26 + c[1]; if (!ids.has(k)) ids.set(k, addNode(c)); return ids.get(k); };
  for (const line of lines) {
    const { points, level, cost, small, coarse } = line;
    let last = -1; // the node where the piece before ended
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]], dx = b[0] - a[0], dy = b[1] - a[1], length = Math.sqrt(dx * dx + dy * dy);
      if (!length) continue;
      const x0 = Math.min(a[0], b[0]) - JOIN_END, x1 = Math.max(a[0], b[0]) + JOIN_END, y0 = Math.min(a[1], b[1]) - JOIN_END, y1 = Math.max(a[1], b[1]) + JOIN_END;
      let segment = null;
      for (let x = Math.floor(x0 / CELL); x <= x1 / CELL; x++) {
        for (let y = Math.floor(y0 / CELL); y <= y1 / CELL; y++) {
          const key = squareKey(x, y);
          if ((small && !wanted.has(key)) || (coarse && isFine(x, y)) || Math.abs(((x + 0.5) * CELL - a[0]) * dy - ((y + 0.5) * CELL - a[1]) * dx) > CELL * length) continue;
          if (!segment) {
            // m, n: the nodes at its ends. stops: junctions between them, as [how far along, node]; most have none.
            segment = { line, a, b, m: last < 0 ? nodeAt(a) : last, n: nodeAt(b), x0, x1, y0, y1, level, cost, ends: (i === 1 ? 1 : 0) + (i === points.length - 1 ? 2 : 0), stops: null, first: 0 };
            segments.push(segment);
          }
          const here = grid.get(key);
          if (here) here.push(segment);
          else grid.set(key, [segment]);
        }
      }
      last = segment ? segment.n : -1;
    }
  }
  const breaks = new Map(), degree = new Uint8Array(nodes.length); // how many pieces meet at a node
  for (const { m, n } of segments) { degree[m] = Math.min(9, degree[m] + 1); degree[n] = Math.min(9, degree[n] + 1); }
  const stop = (s, t, node) => {
    if (node === s.m || node === s.n) return;
    (s.stops ??= [[0, s.m], [1, s.n]]).push([t, node]);
    if (node < degree.length) degree[node] = 9;
  };
  // A vertex on another line joins it. The end of a line does so on any level (bridge ramps, tile edges).
  const touch = (s, o, key) => {
    for (let end = 0; end < 2; end++) {
      const c = end ? s.b : s.a, node = end ? s.n : s.m;
      if (node === o.m || node === o.n) continue;
      if (c[0] < o.x0 || c[0] > o.x1 || c[1] < o.y0 || c[1] > o.y1 || (o.level !== s.level && !(s.ends & (end + 1))) || cellKey(c[0], c[1]) !== key) continue;
      const [d, t, spot] = project(c, o.a, o.b);
      if (d <= JOIN) stop(o, t, node);
      else if (s.ends & (end + 1) && d < (breaks.get(node)?.d ?? JOIN_END)) breaks.set(node, { d, t, spot, o, cost: d * s.cost });
    }
  };
  for (const [key, here] of grid) {
    for (let i = 0; i < here.length; i++) {
      const s = here[i];
      for (let j = i + 1; j < here.length; j++) {
        const o = here[j];
        if (s.x0 > o.x1 || o.x0 > s.x1 || s.y0 > o.y1 || o.y0 > s.y1) continue;
        if (s.line !== o.line) {
          touch(s, o, key);
          touch(o, s, key);
        }
        if (o.level !== s.level) continue;
        const rx = s.b[0] - s.a[0], ry = s.b[1] - s.a[1], qx = o.b[0] - o.a[0], qy = o.b[1] - o.a[1];
        const x = o.a[0] - s.a[0], y = o.a[1] - s.a[1], cross = rx * qy - ry * qx;
        const t = (x * qy - y * qx) / cross, u = (x * ry - y * rx) / cross;
        if (!(t > 0 && t < 1 && u > 0 && u < 1)) continue;
        const c = [s.a[0] + t * rx, s.a[1] + t * ry];
        if (cellKey(c[0], c[1]) !== key) continue;
        const node = addNode(c);
        stop(s, t, node);
        stop(o, u, node);
      }
    }
  }
  // A loose end, or where two pieces of a line meet, close to another line is a small break: bridge it, and leave that line as straight as it was.
  const bridges = [];
  for (const [node, { t, spot, o, cost }] of breaks) {
    if (degree[node] > 2) continue;
    const at = t === 0 ? o.m : t === 1 ? o.n : addNode(spot);
    stop(o, t, at);
    bridges.push([node, at, cost]);
  }
  // Links lie between neighbouring stops. A segment's links are numbered from `first`.
  const links = nodes.map(() => []), costs = [];
  for (const s of segments) {
    const stops = (s.stops ??= [[0, s.m], [1, s.n]]);
    if (stops.length > 2) stops.sort((p, q) => p[0] - q[0]);
    s.first = costs.length;
    for (let i = 1; i < stops.length; i++) {
      const [m, n] = [stops[i - 1][1], stops[i][1]], id = costs.push(dist(nodes[m], nodes[n]) * s.cost) - 1;
      if (m === n) continue;
      links[m].push(n, id);
      links[n].push(m, id);
    }
  }
  for (const [m, n, cost] of bridges) {
    const id = costs.push(cost) - 1;
    links[m].push(n, id);
    links[n].push(m, id);
  }
  // How many nodes hang together with each node. Some roads are cut off from the rest, such as a gated site.
  const size = nodes.length, group = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    if (group[i]) continue;
    const members = [i];
    group[i] = 1;
    for (const node of members) for (let k = 0; k < links[node].length; k += 2) if (!group[links[node][k]]) { group[links[node][k]] = 1; members.push(links[node][k]); }
    for (const node of members) group[node] = members.length;
  }
  // uses: trips on every link so far. The rest is scratch space for routes().
  return { group, nodes, links, costs, grid, uses: new Uint16Array(costs.length), best: new Float64Array(size), from: new Int32Array(size), via: new Int32Array(size), seen: new Uint32Array(size), done: new Uint32Array(size), run: 0 };
}

// The closest spots on the network around p, with at least one on a road that leads somewhere.
function spots({ grid, group, snap }, p, unit) {
  const found = new Map(), size = (spot) => group[spot.sides[0]];
  let main;
  for (const metres of [SNAP, 150, snap]) {
    const radius = metres / unit;
    for (let x = p[0] - radius; x < p[0] + radius + CELL; x += CELL) {
      for (let y = p[1] - radius; y < p[1] + radius + CELL; y += CELL) {
        for (const s of grid.get(cellKey(x, y)) || []) {
          if (found.has(s)) continue;
          const [d, t, c] = project(p, s.a, s.b);
          if (d > radius) continue;
          const k = Math.max(1, s.stops.findIndex(([at]) => at >= t)); // between which stops
          found.set(s, { s, t, c, d, link: s.first + k - 1, sides: [s.stops[k - 1][1], s.stops[k][1]] });
        }
      }
    }
    main = Math.max(0, ...[...found.values()].map(size));
    if (main > 1000) break;
  }
  const best = [], sorted = [...found.values()].sort((a, b) => a.d - b.d);
  for (const spot of [...sorted.filter((s) => size(s) === main).slice(0, 1), ...sorted]) {
    if (best.length < 8 && best.every((o) => dist(o.c, spot.c) > 8)) best.push(spot);
  }
  return best;
}

// Cheapest routes to each of `goals`, from whichever of `starts` is best including its own `total`.
function routes(net, starts, goals, limit) {
  const { nodes, links, costs, uses, best, from, via, seen, done } = net, run = ++net.run;
  const keys = [], heap = []; // binary heap: priority and node
  const push = (key, node) => {
    let i = heap.length;
    while (i) { const up = (i - 1) >> 1; if (keys[up] <= key) break; keys[i] = keys[up]; heap[i] = heap[up]; i = up; }
    keys[i] = key;
    heap[i] = node;
  };
  const pop = () => {
    const top = heap[0], key = keys.pop(), node = heap.pop(), size = heap.length;
    if (!size) return top;
    let i = 0;
    for (let low; (low = 2 * i + 1) < size; i = low) {
      if (low + 1 < size && keys[low + 1] < keys[low]) low++;
      if (keys[low] >= key) break;
      keys[i] = keys[low];
      heap[i] = heap[low];
    }
    keys[i] = key;
    heap[i] = node;
    return top;
  };
  // A*: search towards the goals first.
  const middle = [0, 1].map((k) => goals.reduce((n, g) => n + g.c[k], 0) / goals.length);
  const spread = Math.max(...goals.map((g) => dist(g.c, middle)));
  const visit = (node, total, parent, link) => {
    if (seen[node] === run && total >= best[node]) return;
    const key = total + PULL * Math.max(0, dist(nodes[node], middle) - spread);
    if (key > limit) return;
    seen[node] = run;
    best[node] = total;
    from[node] = parent;
    via[node] = link;
    push(key, node);
  };
  const price = ({ s, link, c }, to) => dist(c, to) * s.cost * reuse(uses[link]);
  starts.forEach((start, i) => { for (const n of start.sides) visit(n, start.total + price(start, nodes[n]), -1 - i, start.link); });
  const waiting = new Set(goals.flatMap((g) => g.sides));
  while (heap.length && waiting.size && keys[0] <= limit) {
    const node = pop();
    if (done[node] === run) continue;
    done[node] = run;
    // Once one good goal is reached, goals much further along are no match any more: stop looking for them.
    if (waiting.delete(node)) for (const g of goals) if (g.sides.includes(node)) limit = Math.min(limit, best[node] + price(g, nodes[node]) + g.offset + DETOUR);
    const list = links[node];
    for (let i = 0; i < list.length; i += 2) {
      const next = list[i], id = list[i + 1];
      if (done[next] !== run) visit(next, best[node] + costs[id] * reuse(uses[id]), node, id);
    }
  }
  return goals.map((goal) => {
    let route = null, end = -1;
    for (const start of starts) {
      if (start.s !== goal.s) continue;
      const total = start.total + price(start, goal.c);
      if (total < (route?.total ?? Infinity)) route = { total, start, path: [start.c, goal.c], used: [start.link, goal.link] };
    }
    let total = route?.total ?? Infinity;
    for (const n of goal.sides) if (seen[n] === run && best[n] + price(goal, nodes[n]) < total) [end, total] = [n, best[n] + price(goal, nodes[n])];
    if (end < 0) return route;
    const path = [goal.c], used = [goal.link];
    for (; end >= 0; end = from[end]) { path.push(nodes[end]); used.push(via[end]); }
    const start = starts[-1 - end];
    path.push(start.c);
    return { total, start, path: path.reverse(), used };
  });
}

// Drops points that change the line by less than about 2.5 m.
function simplify(path) {
  let far = 0, at;
  for (let i = 1; i < path.length - 1; i++) { const [d] = project(path[i], path[0], path.at(-1)); if (d > far) [far, at] = [d, i]; }
  return far < 2 ? [path[0], path.at(-1)] : [...simplify(path.slice(0, at + 1)), ...simplify(path.slice(at)).slice(1)];
}

// Finds the roads behind one trip: the chain of routes that is short, stays close to the points and uses
// known roads. Takes [lng, lat] points, returns for every gap { path, used } or null.
export function match(net, coords) {
  const points = coords.map(toWorld), units = coords.map(metres);
  const layers = points.map((p, i) => spots(net, p, units[i]).map((spot) => ({ ...spot, offset: (spot.d ** 2 * units[i]) / NOISE })));
  layers.forEach((layer, i) => {
    const starts = (layers[i - 1] ?? []).filter((s) => s.total < Infinity), gap = i && dist(points[i - 1], points[i]) * units[i];
    const possible = starts.length && layer.length && gap <= MAX_GAP;
    const found = possible ? routes(net, starts, layer, Math.min(...starts.map((s) => s.total)) + (4 * gap + 2000) / units[i]) : [];
    const linked = found.some(Boolean);
    layer.forEach((spot, k) => {
      spot.route = found[k];
      spot.total = linked ? (found[k]?.total ?? Infinity) + spot.offset : spot.offset; // no way to get here: start a new chain
    });
  });
  const result = [];
  let spot;
  for (let i = layers.length - 1; i > 0; i--) {
    spot ??= layers[i].reduce((a, b) => (b.total < (a?.total ?? Infinity) ? b : a), null);
    result[i - 1] = spot?.route ?? null;
    spot = spot?.route?.start;
  }
  return result;
}

// Tiles and grid squares that a route between a and b, no longer than range, can touch.
function* squares(a, b, size, range) {
  const pad = (range - dist(a, b)) / 2;
  for (let x = Math.floor((Math.min(a[0], b[0]) - pad) / size); x <= (Math.max(a[0], b[0]) + pad) / size; x++) {
    for (let y = Math.floor((Math.min(a[1], b[1]) - pad) / size); y <= (Math.max(a[1], b[1]) + pad) / size; y++) {
      const middle = [(x + 0.5) * size, (y + 0.5) * size];
      if (dist(a, middle) + dist(middle, b) <= range + 1.42 * size) yield [x, y];
    }
  }
}

// Returns the days with vehicle trips moved onto roads. loadTile(z, x, y, signal) gives the bytes of a map tile.
export async function followRoads(days, loadTile) {
  const stop = performance.now() + MAX_MS;
  const trips = [], fine = new Map(), coarse = new Map(), wanted = new Set();
  const add = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n);
  const parent = (key) => key.split(',').map((v) => v >> 1).join();
  for (const day of days) {
    for (const p of day.points) {
      const kind = NETWORKS.findIndex((n) => n.modes.includes(p.mode));
      if (kind < 0) continue;
      let trip = trips.at(-1);
      if (trip?.day !== day || trip.id !== p.trip) trips.push(trip = { day, id: p.trip, kind, points: [], tiles: [], found: [], links: [] });
      trip.points.push(p);
    }
  }
  for (const trip of trips) {
    trip.points.slice(1).forEach((p, i) => {
      const [a, b] = [toWorld(trip.points[i].c), toWorld(p.c)], unit = metres(p.c), d = dist(a, b) * unit;
      if (!(d <= MAX_GAP)) return;
      const near = d <= LONG ? [[a, b, reach(d) / unit]] : [[a, a, (2 * around(d)) / unit], [b, b, (2 * around(d)) / unit]];
      const all = [...squares(a, b, EXTENT, reach(d) / unit)].map(String), ends = [a, b].map((c) => c.map((v) => Math.floor(v / EXTENT)).join());
      trip.tiles[i] = all;
      for (const key of all) add(d <= LONG || ends.includes(key) ? fine : coarse, key);
      if (!trip.kind) for (const area of near) for (const [x, y] of squares(area[0], area[1], CELL, area[2])) wanted.add(squareKey(x, y));
    });
  }

  // The most travelled areas get the detailed tiles, a few at a time, and never more than the maximum.
  const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key]) => key);
  const detailed = new Set(top(fine, MAX_FINE)), wide = new Map(), tiles = new Map();
  for (const [key, n] of [...fine, ...coarse]) if (!detailed.has(key)) add(wide, parent(key), n);
  const queue = [...[...detailed].map((key) => [FINE, key]), ...top(wide, MAX_COARSE).map((key) => [COARSE, key])];
  const signal = AbortSignal.timeout(MAX_MS * 0.6);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let job; (job = queue.shift());) {
      const [zoom, key] = job, [x, y] = key.split(',').map(Number), side = 2 ** zoom, scale = 2 ** (FINE - zoom);
      try {
        const lines = decode(await loadTile(zoom, ((x % side) + side) % side, y, signal));
        for (const line of lines) for (const c of line.points) { c[0] = (c[0] + x * EXTENT) * scale; c[1] = (c[1] + y * EXTENT) * scale; }
        tiles.set(`${zoom}/${key}`, lines);
      } catch { /* this area keeps its straight lines */ }
    }
  }));
  const loaded = (key) => tiles.has(`${FINE}/${key}`) || tiles.has(`${COARSE}/${parent(key)}`);
  // Coarse lines reach one square into a fine tile, so roads join at its edge.
  const per = EXTENT / CELL, edge = (v) => (v + 1) % per === 0 || v % per === 0;
  const isFine = (x, y) => !edge(x) && !edge(y) && tiles.has(`${FINE}/${Math.floor(x / per)},${Math.floor(y / per)}`);

  let rest = 0;
  for (const [kind, { main, small, snap }] of NETWORKS.entries()) {
    const mine = trips.filter((t) => t.kind === kind), lines = [];
    if (!mine.length) continue;
    for (const [key, all] of tiles) {
      for (const line of all) {
        const cost = main[line.class] ?? small[line.class];
        if (cost) lines.push({ ...line, cost, small: !main[line.class], coarse: key.startsWith(`${COARSE}/`) });
      }
    }
    const net = { ...network(lines, wanted, isFine), snap };
    // The first round finds the roads in use, the second lets every trip choose again, knowing all the others.
    for (let round = 0; round < 2; round++) {
      for (const trip of mine) {
        if (performance.now() > stop) break; // a slow phone keeps what it has
        if (performance.now() > rest) { // let the page breathe
          await new Promise((ok) => setTimeout(ok));
          rest = performance.now() + 50;
        }
        for (const id of trip.links) net.uses[id]--;
        trip.found = match(net, trip.points.map((p) => p.c)).map((route, i) => (trip.tiles[i]?.every(loaded) ? route : null));
        trip.links = new Set(trip.found.flatMap((route) => route?.used ?? []));
        for (const id of trip.links) net.uses[id]++;
      }
    }
  }
  const routed = new Map();
  for (const { points, found } of trips) points.forEach((p, i) => routed.set(p, [found[i - 1], found[i]]));

  return days.map((day) => ({
    ...day,
    points: day.points.flatMap((p, i) => {
      const [route, onward] = routed.get(p) || [];
      if (!route) return [p];
      // The point itself moves to the road, unless a straight line starts or ends there.
      const before = day.points[i - 1], path = simplify(route.path).map((c) => unmerc(c.map((v) => v / WORLD)));
      if (routed.get(before)[0]) path.shift();
      if (!onward) path.push(p.c);
      const lengths = path.map((c, k) => dist(c, path[k - 1] ?? before.c)), total = lengths.reduce((a, b) => a + b) || 1;
      // leg: which straight line this piece replaces and how much of it, so the video keeps its timing.
      return path.map((c, k) => ({ ...p, c, leg: [before.c, p.c, lengths[k] / total] }));
    }),
  }));
}

// The same with tiles from the map's own tile address (template).
export const followRoadsHere = (days, template) => followRoads(days, async (z, x, y, signal) => {
  const reply = await fetch(template.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal });
  if (!reply.ok) throw new Error(`Map tile ${reply.status}`);
  return new Uint8Array(await reply.arrayBuffer());
});

// And in a worker, so the page stays smooth; in the page itself where a browser cannot do that.
export function followRoadsAside(days, template) {
  return new Promise((ok, fail) => {
    // import() and not an import line: the page's security policy only allows the first in a worker.
    const code = `onmessage = ({ data }) => import(${JSON.stringify(import.meta.url)}).then((m) => m.followRoadsHere(...data)).then(postMessage, () => postMessage(null));`;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' })), worker = new Worker(url);
    const end = (settle, value) => { worker.terminate(); URL.revokeObjectURL(url); settle(value); };
    worker.onmessage = ({ data }) => end(data ? ok : fail, data);
    worker.onerror = () => end(fail);
    worker.postMessage([days, template]);
  }).catch(() => followRoadsHere(days, template));
}
