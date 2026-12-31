// The video script: one plain object per frame (what to draw and where the camera is).
export const FPS = 30;
export const INTRO = 2;
const BODY = 38, OUTRO = 5;
const FADE = 45; // frames a finished day's glow takes to fade away

// One colour per way of travelling: [line colour, name, colour where it is travelled most].
export const MODES = {
  MOTORCYCLING: ['#e5342e', 'Motorcycle', '#ffdcd9'], IN_PASSENGER_VEHICLE: ['#4fc3ff', 'Car', '#e3f5ff'],
  IN_TRAIN: ['#c58bff', 'Train', '#f3e8ff'], WALKING: ['#ffd24a', 'Walking', '#fff3cf'],
  IN_BUS: ['#ff6f91', 'Bus', '#ffe1e8'], IN_SUBWAY: ['#6c7bff', 'Metro', '#e1e4ff'], IN_TRAM: ['#f472ff', 'Tram', '#fde3ff'],
  IN_TAXI: ['#a8e6ff', 'Taxi', '#eefaff'], CYCLING: ['#2ee6c5', 'Cycling', '#d5fbf4'], RUNNING: ['#a9e34b', 'Running', '#eefbd6'],
  FLYING: ['#ffffff', 'Flight', '#ffffff'], IN_FERRY: ['#5fd0c0', 'Ferry', '#dcf7f3'],
};
export const modeInfo = (m) => (Object.hasOwn(MODES, m) ? MODES[m] : ['#a5a7ab', 'Other', '#ffffff']);

export const merc = ([lng, lat]) => [(lng + 180) / 360, (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2];
export const unmerc = ([x, y]) => [x * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI];

// Camera that fits the points in the clear middle of the 540x960 frame.
function fit(points, width = 360, height = 420) {
  let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
  for (const p of points) {
    const [x, y] = merc(p);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const zoom = Math.log2(Math.min(width / ((x1 - x0 || 1e-9) * 512), height / ((y1 - y0 || 1e-9) * 512)));
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, zoom: Math.max(1.5, Math.min(12.8, zoom)) };
}

// The formatters are made once: making one takes longer than drawing a frame, and every frame has a date and a distance.
const dates = (opts) => new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: 'UTC' });
const DAY = dates({ day: 'numeric', month: 'short', year: 'numeric' }), MONTH = dates({ month: 'short' }), NUMBER = new Intl.NumberFormat('en-US');
const fmtDate = (s, how = DAY) => { const d = new Date(s + 'T00:00:00Z'); return isNaN(d) ? 'Invalid Date' : how.format(d); };
const num = (n) => NUMBER.format(Math.round(n));

// How often each stretch is travelled. A cell (~200 m) counts once per trip that crosses it.
const CELL = 0.002;
function cells(a, b) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / CELL));
  return Array.from({ length: steps + 1 }, (_, i) => `${Math.round((a[0] + ((b[0] - a[0]) * i) / steps) / CELL)},${Math.round((a[1] + ((b[1] - a[1]) * i) / steps) / CELL)}`);
}
function heatmap() {
  const counts = new Map(), trips = new Map(), segments = [];
  return {
    // Counts one finished day.
    add(points) {
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        if (a.trip !== b.trip) continue;
        const keys = b.mode === 'FLYING' ? [] : cells(a.c, b.c); // roads are counted, the sky is not
        for (const k of keys) if (trips.get(k) !== b.trip) { trips.set(k, b.trip); counts.set(k, (counts.get(k) || 0) + 1); }
        segments.push({ mode: b.mode, trip: b.trip, from: a.c, to: b.c, keys });
      }
    },
    // Every segment so far with its average number of visits.
    all() {
      return segments.map((s) => ({ ...s, visits: s.keys.length ? s.keys.reduce((n, k) => n + counts.get(k), 0) / s.keys.length : 1 }));
    },
  };
}

// Heat is a road's rank among all roads of the year, not its raw count, so one very busy street
// does not leave everything else looking the same. Six steps, 0 to 1.
export function heatScale(visits) {
  const sorted = [...visits].sort((a, b) => a - b);
  const rank = (v) => {
    let low = 0, high = sorted.length;
    while (low < high) { const mid = (low + high) >> 1; if (sorted[mid] < v) low = mid + 1; else high = mid; }
    return low;
  };
  const top = rank(sorted.at(-1)) || 1;
  return (v) => Math.round(Math.min(1, rank(v) / top) * 5) / 5;
}

// Joins neighbouring pieces of equal heat into one line, so there are no bright beads at the joints.
export function join(segments, heatOf) {
  const lines = [];
  let last;
  for (const s of segments) {
    const heat = heatOf(s.visits);
    if (last && last.trip === s.trip && last.heat === heat) lines.at(-1)[1].push(s.to);
    else lines.push([s.mode, [s.from, s.to], heat]);
    last = { trip: s.trip, heat };
  }
  return lines;
}

// Rough distance in km between two nearby [lng, lat] points.
const km = (a, b) => 111 * Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]);
const LONG = 15; // a trip whose ends of the map are further apart than this (km) is a journey between places
const CITY = 25; // local trips within this radius (km) share one steady framing

// Reads the whole year to decide how to frame each moment: the city you are in, or the journey you are on.
export function framing(days) {
  const trips = new Map();
  for (const d of days) for (const p of d.points) (trips.get(p.trip) || trips.set(p.trip, []).get(p.trip)).push(p.c);
  const journeys = new Map(), cities = [];
  const cityOf = (c) => cities.find((city) => km(city.center, c) < CITY);
  for (const [trip, points] of trips) {
    const xs = points.map((c) => c[0]), ys = points.map((c) => c[1]);
    if (km([Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]) > LONG) journeys.set(trip, fit(points));
    else for (const c of points) (cityOf(c) || cities[cities.push({ center: c, points: [] }) - 1]).points.push(c);
  }
  // Frame each city on where you usually are, ignoring the furthest 2% on every side.
  for (const city of cities) {
    const [xs, ys] = [0, 1].map((k) => city.points.map((c) => c[k]).sort((a, b) => a - b));
    const low = Math.floor(xs.length * 0.02), high = xs.length - 1 - low;
    city.frame = fit([[xs[low], ys[low]], [xs[high], ys[high]]]);
  }
  return { cities, journeys, frameOf: (p) => journeys.get(p.trip) || cityOf(p.c)?.frame || fit([p.c]) };
}

// Strava-style end card: the whole route with six big numbers under it. It is a frame of its own, so a
// still image does not need the whole video script.
export function card(data, year) {
  if (!data.days.length) throw new Error(`No travel found in ${year}`);
  const month = (d) => fmtDate(d.date, MONTH);
  const [first, last] = [month(data.days[0]), month(data.days.at(-1))];
  const period = `${first === last ? first : `${first} – ${last}`} ${year}`;
  // The end card needs the route higher up, leaving room for the numbers below it.
  const finale = fit(data.days.flatMap((d) => d.points.map((p) => p.c)), 420, 260);
  finale.y += 90 / (512 * 2 ** finale.zoom);

  const all = heatmap();
  for (const d of data.days) all.add(d.points);
  const heatOf = heatScale(all.all().map((s) => s.visits));

  // The four ways of travelling with the most distance, for the legend and the end card.
  const modes = Object.entries(data.byMode).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([m, km]) => [m, num(km) + ' km']);
  const minutes = Math.round(data.movingMs / 60000);
  const summary = {
    title: period,
    stats: [
      ['Distance', num(data.totalKm) + ' km'], ['Moving time', `${num(Math.floor(minutes / 60))}h ${minutes % 60}m`], ['Days out', num(data.days.length)],
      ['Trips', num(data.trips)], ['Places', num(data.places)], ['Longest day', num(Math.max(...data.days.map((d) => d.km))) + ' km'],
    ],
  };
  const past = join(all.all(), heatOf);
  return { period, finale, heatOf, modes, summary, past, lines: [], head: null, end: 1, camera: { center: unmerc([finale.x, finale.y]), zoom: finale.zoom, pitch: 0 } };
}

export function story(data, year) {
  const { period, finale, heatOf, modes, summary } = card(data, year);

  // Screen time per day grows with the square root of distance, so long trips do not eat the video.
  // Time goes to what is unusual: journeys between places and days away from your main city get
  // extra, so the camera has time to zoom out, follow, and zoom in where you stayed.
  const { cities, journeys, frameOf } = framing(data.days);
  const home = cities.reduce((a, b) => (b.points.length > (a?.points.length ?? 0) ? b : a), null)?.frame;
  const away = (d) => d.points.some((p) => !journeys.has(p.trip) && frameOf(p) !== home);
  const weights = data.days.map((d) => 1 + Math.sqrt(Math.min(d.km, 400)) + 14 * new Set(d.points.filter((p) => journeys.has(p.trip)).map((p) => p.trip)).size + (away(d) ? 14 : 0));
  const unit = (BODY * FPS) / weights.reduce((a, b) => a + b);
  let carry = 0;
  const lengths = weights.map((w) => { carry += w * unit; const n = Math.max(1, Math.round(carry)); carry -= n; return n; });

  const overview = fit(data.days.flatMap((d) => d.points.map((p) => p.c)));
  // Within a day, time follows distance (square root), so a long drive is not over in a blink.
  // A piece of road takes its share of the straight line it replaced (leg, see roads.js).
  const paths = data.days.map((d) => {
    let total = 0;
    return d.points.map((p, i) => {
      if (!i) return 0;
      const before = d.points[i - 1], [from, to, share] = p.leg ?? [before.c, p.c, 1];
      return (total += share * (0.15 + (before.trip === p.trip ? Math.sqrt(Math.min(20, km(from, to))) : 0)));
    });
  });
  // Point index (with fraction) reached at frame i of day d. The draw finishes at 85% of the day, then holds.
  const position = (d, i) => {
    const path = paths[d], goal = Math.min(1, i / (lengths[d] * 0.85)) * path.at(-1);
    const next = path.findIndex((v) => v >= goal);
    if (next < 1) return next === 0 ? 0 : path.length - 1;
    return next - 1 + (goal - path[next - 1]) / (path[next] - path[next - 1]);
  };
  const targets = [
    ...Array(INTRO * FPS).fill(overview),
    ...data.days.flatMap((day, d) => Array.from({ length: lengths[d] }, (_, i) => frameOf(day.points[Math.ceil(position(d, i + 1))]))),
    ...Array(OUTRO * FPS).fill(finale),
  ];
  // Centred moving average of the targets: a smooth camera with no lag.
  const blur = (list) => list.map((_, i) => {
    const near = list.slice(Math.max(0, i - 14), i + 15);
    return Object.fromEntries(['x', 'y', 'zoom'].map((k) => [k, near.reduce((n, c) => n + c[k], 0) / near.length]));
  });
  const cameras = blur(blur(targets));

  function* frames(draw = true) { // draw=false: only positions are wanted, so skip the heatmap
    // past = finished days (same array all day, so the map only reloads it once a day); lines = today.
    let past = [], lines = [];
    const travelled = heatmap();
    let t = 0, kmBefore = 0;
    const camera = () => { const c = cameras[Math.min(t++, cameras.length - 1)]; return { center: unmerc([c.x, c.y]), zoom: c.zoom, pitch: 35 }; };
    // Lines break between trips, so nothing is drawn where nobody travelled.
    const add = (p, prev) => {
      if (prev && prev.trip === p.trip) lines.at(-1)[1].push(p.c);
      else lines.push([p.mode, [p.c]]);
    };
    // Finished days stay on top for a moment and fade, so their glow does not vanish at once.
    let fading = [];
    const fade = () => (fading = fading.map(([l, left]) => [l, left - 1]).filter(([, left]) => left > 0)).map(([l, left]) => [l, left / FADE]);
    const base = { modes, head: null, mode: null, end: 0, period, sub: 'My travels', date: period };
    for (let i = 0; i < INTRO * FPS; i++) yield { ...base, past, lines, camera: camera(), km: '0' };

    for (const [d, day] of data.days.entries()) {
      const n = lengths[d];
      let next = 0;
      for (let i = 1; i <= n; i++) {
        const pos = position(d, i), from = next;
        for (; next <= Math.floor(pos); next++) add(day.points[next], day.points[next - 1]);
        const a = day.points[Math.floor(pos)], b = day.points[Math.ceil(pos)], f = pos % 1;
        const head = a.trip === b.trip ? [a.c[0] + (b.c[0] - a.c[0]) * f, a.c[1] + (b.c[1] - a.c[1]) * f] : a.c;
        const today = a.trip === b.trip && f ? [...lines.slice(0, -1), [a.mode, [...lines.at(-1)[1], head]]] : lines;
        // trail: where the dot went since the last frame, corners included. trip: which trip it is on.
        const trail = day.points.slice(from, next).map((p) => p.c);
        if (today !== lines) trail.push(head);
        yield { ...base, fading: fade(), past, lines: today, head, trail, trip: a.trip, mode: a.mode, camera: camera(), sub: `Day ${d + 1} of ${data.days.length}`, date: fmtDate(day.date), km: num(kmBefore + day.km * Math.min(1, i / (n * 0.85))) };
      }
      kmBefore += day.km;
      if (draw) {
        travelled.add(day.points);
        past = join(travelled.all(), heatOf);
      }
      fading.push([lines, FADE]);
      lines = [];
    }
    for (let i = 1; i <= OUTRO * FPS; i++) {
      const flatten = Math.min(1, i / (1.5 * FPS)); // tilt back to a flat map for the card
      yield { ...base, fading: fade(), past, lines, camera: { ...camera(), pitch: 35 * (1 - flatten) }, finale: true, km: num(data.totalKm), end: Math.max(0, Math.min(1, (i - 1.5 * FPS) / FPS)), summary };
    }
  }

  // Zoom out wherever the dot would leave the view. Min filter, then average: smooth, and never tighter than needed.
  const need = [...frames(false)].map(({ head }, i) => {
    const c = cameras[i];
    if (!head) return c.zoom;
    const [x, y] = merc(head);
    return Math.min(c.zoom, Math.log2(Math.min(220 / (Math.abs(x - c.x) * 512), 300 / (Math.abs(y - c.y) * 512))));
  });
  const near = (list, i) => list.slice(Math.max(0, i - 15), i + 16);
  const low = need.map((_, i) => Math.min(...near(need, i)));
  cameras.forEach((c, i) => { const w = near(low, i); c.zoom = w.reduce((a, b) => a + b) / w.length; });

  return { total: targets.length, frames };
}
