import { clipLine } from './docs/clip.js';
import assert from 'node:assert/strict';
import { demos } from './docs/demo.js';
import { prep, years, normalize, cities } from './docs/prep.js';
import { story, FPS, heatScale, join, modeInfo, merc, unmerc } from './docs/story.js';
import { followRoads } from './docs/roads.js';

const at = (h) => `2026-10-02T${h}:00:00.000+07:00`;
const timeline = { semanticSegments: [
  { startTime: at('09'), endTime: at('10'), activity: { topCandidate: { type: 'WALKING' }, distanceMeters: 1500, start: { latLng: '-6.1°, 106.8°' }, end: { latLng: '-6.2°, 106.9°' } } },
  { startTime: at('08'), endTime: at('12'), timelinePath: [
    { point: '-6.15°, 106.85°', time: '2026-10-02T09:30:00.000+07:00' },
    { point: '-9°, 100°', time: at('11') }, // parked, must be dropped
  ] },
  { startTime: '2025-01-01T00:00:00.000+07:00', endTime: '2025-01-01T01:00:00.000+07:00', visit: { topCandidate: { placeId: 'x' } } },
] };

assert.deepEqual(years(timeline), ['2026']);
assert.throws(() => years({}), /semanticSegments/);

const out = prep(timeline, '2026');
assert.equal(out.days.length, 1);
assert.deepEqual(out.days[0].points.map((p) => p.c), [[106.8, -6.1], [106.85, -6.15], [106.9, -6.2]]);
assert.equal(out.totalKm, 1.5);
assert.equal(out.places, 0);

const script = story(out, '2026');
const frames = [...script.frames()];
assert.equal(frames.length, script.total);
assert.equal(script.total, 45 * FPS);
assert.equal(frames.at(-1).km, '2');
assert.deepEqual([frames.at(-1).summary.title, frames[2 * FPS].date, frames.at(-1).summary.stats[1][1]], ['Oct 2026', '2 Oct 2026', '1h 0m']); // dates and numbers read the same from the shared formatters
assert.equal(frames.at(-1).end, 1);
assert.throws(() => story(prep(timeline, '2024'), '2024'), /No travel/);
// iPhone shape: bare array, geo: strings, minute offsets, no distance.
const ios = normalize([
  { startTime: '2026-03-01T23:00:00.000+07:00', endTime: '2026-03-02T01:00:00.000+07:00', activity: { start: 'geo:-6.1,106.8', end: 'geo:-6.2,106.8', topCandidate: { type: 'in passenger vehicle' } } },
  { startTime: '2026-03-01T23:00:00.000+07:00', endTime: '2026-03-02T01:00:00.000+07:00', timelinePath: [{ point: 'geo:-6.15,106.8', durationMinutesOffsetFromStartTime: '90' }] },
]);
const trip = prep(ios, '2026');
assert.deepEqual(trip.days.map((d) => d.date), ['2026-03-01', '2026-03-02']);
assert.deepEqual(trip.days[1].points[0].c, [106.8, -6.15]);
assert.ok(Math.abs(trip.byMode.IN_PASSENGER_VEHICLE - 11.1) < 0.1);
// Every home screen demo city builds a full week (a typo in a stop name would break it).
assert.equal(demos.length, 5);
for (const { timeline } of demos) assert.equal(prep(timeline, '2026').days.length, 7);
// The week in Rome has a trip to Palermo: two cities, the busiest first, and the flights between them in neither.
assert.deepEqual(cities(prep(demos.find((d) => d.name === 'Rome').timeline, '2026')).map((c) => c.data.trips), [21, 4]);
// Heat ranks roads: the rarest is 0, the busiest 1, and equal neighbours join into one line.
const heat = heatScale([1, 1, 1, 2, 9]);
assert.deepEqual([heat(1), heat(9)], [0, 1]);
const piece = (from, to, visits) => ({ mode: 'WALKING', trip: 0, from, to, visits });
assert.equal(join([piece(1, 2, 1), piece(2, 3, 1), piece(3, 4, 9)], heat).length, 2);
// A flight is an arc, and crossing the date line stays continuous.
const flight = prep({ semanticSegments: [{ startTime: at('09'), endTime: at('19'), activity: { topCandidate: { type: 'FLYING' }, distanceMeters: 8e6, start: { latLng: '35.55°, 139.78°' }, end: { latLng: '37.62°, -122.38°' } } }] }, '2026');
const lngs = flight.days[0].points.map((p) => p.c[0]);
assert.equal(lngs.length, 65);
assert.ok(lngs.every((x, i) => !i || (x > lngs[i - 1] && x - lngs[i - 1] < 5)));
assert.ok(Math.max(...flight.days[0].points.map((p) => p.c[1])) > 45); // great circle bulges north
assert.equal([...story(flight, '2026').frames()].length, 45 * FPS);

// GPS errors go, real detours stay, and a ride is not cut in two by a moment in another vehicle.
{
  const minute = (n) => new Date(Date.parse(at('09')) + n * 60000).toISOString();
  const ride = (type, from, to, a, b) => ({ startTime: minute(from), endTime: minute(to), activity: { topCandidate: { type }, distanceMeters: 1000, start: { latLng: `0, ${a}` }, end: { latLng: `0, ${b}` } } });
  const path = (...points) => ({ startTime: minute(0), endTime: minute(99), timelinePath: points.map(([n, lat, lng]) => ({ point: `${lat}, ${lng}`, time: minute(n) })) });
  const lats = (...segments) => prep({ semanticSegments: segments }, '2026').days[0].points.map((p) => p.c[1]);
  assert.deepEqual(lats(ride('IN_PASSENGER_VEHICLE', 0, 20, 1, 1.1), path([5, 0.001, 1.02], [6, 0.2, 1.03], [7, 0.002, 1.04])), [0, 0.001, 0.002, 0], 'a jump of 22 km and back');
  assert.deepEqual(lats(ride('IN_PASSENGER_VEHICLE', 0, 20, 1, 1.1), path([10, 0.03, 1.05])), [0, 0.03, 0], 'a detour a car can drive');
  const cut = prep({ semanticSegments: [ride('IN_TRAIN', 0, 20, 1, 1.2), ride('IN_PASSENGER_VEHICLE', 21, 25, 1.2, 1.25), ride('IN_TRAIN', 26, 50, 1.25, 1.5)] }, '2026');
  assert.deepEqual([Object.keys(cut.byMode), cut.trips], [['IN_TRAIN'], 3]);
  const change = prep({ semanticSegments: [ride('IN_TRAIN', 0, 20, 1, 1.2), ride('IN_TAXI', 30, 45, 1.2, 1.25), ride('IN_TRAIN', 60, 80, 1.25, 1.5)] }, '2026');
  assert.ok(change.byMode.IN_TAXI, 'a real taxi between two trains');
}

// The demo people are believable: nobody walks for miles, and only two of them fly.
for (const { name, timeline } of demos) {
  const trips = timeline.semanticSegments.map((s) => s.activity);
  for (const a of trips) if (a.topCandidate.type === 'WALKING') assert.ok(a.distanceMeters < 1000, `${name}: ${a.distanceMeters} m walk`);
  const modes = new Set(trips.map((a) => a.topCandidate.type));
  assert.equal(modes.has('FLYING'), name === 'Tokyo' || name === 'Rome', name);
  assert.equal(modes.has('MOTORCYCLING'), name === 'Rome', name); // only the Roman rides a motorbike
  if (name === 'New York') for (const m of ['IN_SUBWAY', 'IN_TRAIN', 'IN_PASSENGER_VEHICLE', 'IN_TAXI']) assert.ok(modes.has(m), m);
}
// Metros and trains follow their tracks. A long dead straight stretch means stations were joined with a ruler
// (the generator keeps a track point at least every 0.5 km on a metro and every 5 km on a train).
const STRAIGHT = { IN_SUBWAY: 0.6, IN_TRAIN: 6 }; // km
for (const { name, timeline } of demos) {
  for (const { points } of prep(timeline, '2026').days) points.forEach((p, i) => {
    const q = points[i - 1];
    if (!q || q.trip !== p.trip || !STRAIGHT[p.mode]) return;
    const gap = 111 * Math.hypot((p.c[0] - q.c[0]) * Math.cos((p.c[1] * Math.PI) / 180), p.c[1] - q.c[1]);
    assert.ok(gap < STRAIGHT[p.mode], `${name}: ${gap.toFixed(2)} km dead straight on ${p.mode}`);
  });
}
// A damaged or hostile file must not crash the page or smuggle in odd values.
const bad = { semanticSegments: [
  null, { activity: {} }, { startTime: 5, activity: {} },
  { startTime: at('09'), endTime: at('10'), activity: { topCandidate: { type: '__proto__' }, start: { latLng: 'nowhere' }, end: { latLng: '999, 999' } } },
  { startTime: at('10'), endTime: at('11'), activity: { topCandidate: { type: 'constructor' }, distanceMeters: 'x', start: { latLng: '1, 2' }, end: { latLng: '1.1, 2' } }, timelinePath: [null, {}, { point: 'junk', time: 'junk' }] },
] };
assert.deepEqual(years(bad), ['2026']);
const survived = prep(bad, '2026');
assert.equal(survived.trips, 1);
assert.equal(survived.totalKm, 0);
assert.equal([...story(survived, '2026').frames()].length, 45 * FPS);
assert.equal(modeInfo('constructor')[1], 'Other');
assert.deepEqual(normalize([{ startTime: at('09'), endTime: at('10'), activity: { start: 'x', end: 'y' } }]).semanticSegments[0].activity, undefined);

// Vehicles follow the roads of a map tile. This builds a real vector tile from [class, points, brunnel] lines.
const varint = (n) => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
const field = (id, body) => [...varint(id * 8 + 2), ...varint(body.length), ...body];
const word = (text) => [...new TextEncoder().encode(text)];
const tile = (lines) => new Uint8Array(field(3, [
  ...field(1, word('transportation')), ...field(3, word('class')), ...field(3, word('brunnel')),
  ...lines.flatMap(([kind, , brunnel = '']) => [kind, brunnel].flatMap((v) => field(4, field(1, word(v))))),
  ...lines.flatMap(([, points], i) => {
    const moves = points.flatMap((p, k) => [...(k === 1 ? varint((points.length - 1) * 8 + 2) : k ? [] : [9]), ...[0, 1].flatMap((x) => { const d = p[x] - (points[k - 1]?.[x] ?? 0); return varint(d < 0 ? -2 * d - 1 : 2 * d); })]);
    return field(2, [...field(2, [0, ...varint(2 * i), 1, ...varint(2 * i + 1)]), 3 * 8, 2, ...field(4, moves)]);
  }),
]));
const [X, Y] = [4200, 2800]; // a zoom 13 tile at about 49 degrees north; positions below are inside it, 1 unit = 0.8 m
const place = ([x, y]) => unmerc([(X + x / 4096) / 8192, (Y + y / 4096) / 8192]);
const inTile = (c) => merc(c).map((v, k) => Math.round((v * 8192 - [X, Y][k]) * 4096));
const serve = (lines) => async (z, x, y) => (z === 13 && x === X && y === Y ? tile(lines) : new Uint8Array(0));
const drive = async (lines, points, mode = 'IN_PASSENGER_VEHICLE', load = serve(lines)) => {
  const days = [{ date: '2026-10-02', km: 1, points: points.map((p) => ({ c: place(p), mode, trip: 0 })) }];
  const [day] = await followRoads(days, load);
  return { raw: day.points.every((p, i) => p === days[0].points[i]), path: day.points.map((p) => inTile(p.c)), points: day.points };
};
const has = (path, spot) => path.some((p) => Math.hypot(p[0] - spot[0], p[1] - spot[1]) < 3);
const bend = [['primary', [[1000, 1000], [1400, 1000]]], ['minor', [[1400, 1001], [1400, 1300]]]];
const ends = [[1010, 1005], [1395, 1290]];
const turned = await drive(bend, ends);
assert.ok(has(turned.path, [1400, 1000]), 'the car turns at the corner');
assert.deepEqual([turned.path[0], turned.path.at(-1)], ends); // still starts and stops where it did
assert.ok(Math.abs(turned.points.reduce((n, p) => n + (p.leg?.[2] ?? 0), 0) - 1) < 1e-9); // same screen time as before
assert.ok(has((await drive([['secondary', [[1000, 1000], [1800, 1000]]], ['secondary', [[1400, 900], [1400, 1400]]]], ends)).path, [1400, 1000]), 'roads that cross are joined');
assert.ok((await drive([['secondary', [[1000, 1000], [1800, 1000]]], ['secondary', [[1400, 900], [1400, 1800]], 'bridge']], [ends[0], [1395, 1790]])).raw, 'no turn off a bridge');
const broken = (await drive([['primary', [[1000, 1000], [1800, 1000]]], ['minor', [[1400, 1008], [1400, 1300]]]], [[1010, 1000], [1400, 1290]])).path;
assert.ok(has(broken, [1400, 1000]), 'a small break at a junction is bridged');
// Of two equal ways round a block it takes one. Without any believable road the points stay exactly as they were.
const block = [['minor', [[1000, 1000], [1400, 1000], [1400, 1300]]], ['minor', [[1000, 1000], [1000, 1300], [1400, 1300]]]];
const round = (await drive(block, [[1000, 1000], [1400, 1300]])).path;
assert.notEqual(has(round, [1400, 1000]), has(round, [1000, 1300]), 'one way round the block');
assert.ok((await drive([['minor', [[1000, 1000], [1000, 3500], [1400, 3500], [1400, 1000]]]], [[1000, 1000], [1400, 1000]])).raw, 'absurd detour');
assert.ok((await drive(bend, [[1010, 1500], [1000, 1700]])).raw, 'too far from any road');
// Daily trips with slightly different points become one line; a way that is really different stays.
{
  const visits = [[[1000, 1000], [1395, 1010], [1400, 1300]], [[1004, 1003], [1400, 1295]], [[1000, 996], [1190, 1012], [1398, 1300]], [[1000, 1000], [1010, 1290], [1400, 1300]]];
  const week = visits.map((points, d) => ({ date: `2026-10-0${d + 1}`, km: 1, points: points.map((c) => ({ c: place(c), mode: 'MOTORCYCLING', trip: d })) }));
  const paths = (await followRoads(week, serve(block))).map((day) => day.points.map((p) => inTile(p.c)));
  assert.deepEqual(paths.map((path) => has(path, [1400, 1000])), [true, true, true, false], 'the same way every day');
  assert.ok(has(paths[3], [1000, 1300]), 'another way stays another way');
}
assert.ok((await drive(bend, ends, 'WALKING')).raw && (await drive(bend, ends, 'IN_TRAIN')).raw, 'only the right network');
assert.ok((await drive(bend, ends, undefined, async () => { throw new Error('offline'); })).raw, 'no tiles');
assert.ok((await drive(bend, ends, undefined, async () => new Uint8Array([26, 200, 1, 255, 255, 7]))).raw, 'damaged tile');
// The video keeps its length and frames also with the added corners.
assert.equal([...story({ ...out, days: [{ date: '2026-10-02', km: 1, points: turned.points }] }, '2026').frames()].length, 45 * FPS);
// A finished day's glow fades step by step instead of vanishing.
const glow = [...story({ ...out, days: [1, 2].map((d) => ({ date: `2026-10-0${d}`, km: 1, points: [[0, 0], [0.01, 0]].map((c) => ({ c, mode: 'IN_BUS', trip: d })) })) }, '2026').frames()].map((f) => f.fading?.[0]?.[1]).filter(Boolean);
assert.ok(glow.length > 30 && glow[0] > 0.9 && glow[1] < glow[0], 'glow fades');
console.log('ok');

// A long leg is cut at the view box; one that misses the box is dropped.
{
  const assert = (await import('node:assert')).strict;
  assert.deepEqual(clipLine([[-10, 0], [0, 0], [10, 0]], [-1, -1, 1, 1]), [[[-1, 0], [0, 0], [1, 0]]]);
  assert.deepEqual(clipLine([[5, 5], [6, 6]], [-1, -1, 1, 1]), []);
}
