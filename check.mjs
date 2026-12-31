import { clipLine } from './docs/clip.js';
import assert from 'node:assert/strict';
import { demos } from './docs/demo.js';
import { prep, years, normalize } from './docs/prep.js';
import { story, FPS, heatScale, join, modeInfo } from './docs/story.js';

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
console.log('ok');

// A long leg is cut at the view box; one that misses the box is dropped.
{
  const assert = (await import('node:assert')).strict;
  assert.deepEqual(clipLine([[-10, 0], [0, 0], [10, 0]], [-1, -1, 1, 1]), [[[-1, 0], [0, 0], [1, 0]]]);
  assert.deepEqual(clipLine([[5, 5], [6, 6]], [-1, -1, 1, 1]), []);
}
