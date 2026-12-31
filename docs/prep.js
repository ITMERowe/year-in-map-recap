// Turn a Google Maps Timeline.json export into chronological points per travel day.
// Returns null for anything that is not a real place, so one bad entry cannot break the video.
const ll = (s) => {
  const [lat, lng] = (String(s).match(/-?\d+(\.\d+)?/g) || []).map(Number);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lng, lat] : null;
};

// Great-circle km between two [lng, lat] points.
function haversine([x1, y1], [x2, y2]) {
  const r = Math.PI / 180;
  const h = Math.sin(((y2 - y1) * r) / 2) ** 2 + Math.cos(y1 * r) * Math.cos(y2 * r) * Math.sin(((x2 - x1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// Points along the great circle from a to b, so a flight draws as the curve a plane flies.
function arc(a, b, steps = 64) {
  const r = Math.PI / 180;
  const vec = ([lng, lat]) => [Math.cos(lat * r) * Math.cos(lng * r), Math.cos(lat * r) * Math.sin(lng * r), Math.sin(lat * r)];
  const [p, q] = [vec(a), vec(b)];
  const angle = Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])));
  if (angle < 1e-6) return [a, b];
  return Array.from({ length: steps + 1 }, (_, i) => {
    const [u, v] = [Math.sin((1 - i / steps) * angle), Math.sin((i / steps) * angle)];
    const [x, y, z] = p.map((n, k) => (u * n + v * q[k]) / Math.sin(angle));
    return [Math.atan2(y, x) / r, Math.atan2(z, Math.hypot(x, y)) / r];
  });
}

// The iPhone export is a bare array with "geo:" strings and minute offsets. Convert it to the Android shape.
// shortcut: built from parser source code, not from a real iPhone file. Adjust here if one does not load.
export function normalize(timeline) {
  if (!Array.isArray(timeline)) return timeline;
  const local = (ms, like) => {
    const zone = String(like).match(/(Z|[+-]\d\d:\d\d)$/)?.[0] || 'Z';
    const shift = zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (+zone.slice(1, 3) * 60 + +zone.slice(4)) * 60000;
    return new Date(ms + shift).toISOString().slice(0, -1) + zone;
  };
  return {
    semanticSegments: timeline.filter((s) => s?.startTime).map((s) => {
      const out = { startTime: s.startTime, endTime: s.endTime };
      const a = s.activity;
      if (ll(a?.start) && ll(a?.end)) {
        const type = String(a.topCandidate?.type || 'unknown').toUpperCase().replace(/ /g, '_');
        out.activity = { start: { latLng: a.start }, end: { latLng: a.end }, topCandidate: { type }, distanceMeters: Number(a.distanceMeters) || 1000 * haversine(ll(a.start), ll(a.end)) };
      }
      const v = s.visit?.topCandidate;
      if (v) out.visit = { topCandidate: { placeId: v.placeID || v.placeId || v.placeLocation } };
      if (s.timelinePath) out.timelinePath = s.timelinePath.map((p) => ({ point: p.point, time: local((Date.parse(s.startTime) || 0) + 60000 * (Number(p.durationMinutesOffsetFromStartTime) || 0), s.startTime) }));
      return out;
    }),
  };
}

export function years(timeline) {
  if (!Array.isArray(timeline?.semanticSegments)) {
    throw new Error('This is not a Timeline export (no "semanticSegments"). See "How do I get this file?".');
  }
  const found = timeline.semanticSegments.filter((s) => s?.activity).map((s) => String(s.startTime).slice(0, 4));
  return [...new Set(found.filter((y) => /^\d{4}$/.test(y)))].sort().reverse();
}

export function prep(timeline, year) {
  const segs = timeline.semanticSegments.filter((s) => String(s?.startTime).startsWith(year));
  const acts = segs.filter((s) => s.activity).map((s) => ({
    from: Date.parse(s.startTime), to: Date.parse(s.endTime), date: s.startTime.slice(0, 10),
    mode: String(s.activity.topCandidate?.type || 'UNKNOWN'), km: Math.max(0, Number(s.activity.distanceMeters) || 0) / 1000,
    a: ll(s.activity.start?.latLng), b: ll(s.activity.end?.latLng),
  })).filter((a) => a.a && a.b && a.to >= a.from).sort((x, y) => x.from - y.from);

  // In the air there is no GPS trail worth drawing: a flight is its arc from take-off to landing.
  const flights = acts.filter((a) => a.mode === 'FLYING');
  const raw = segs.flatMap((s) => s.timelinePath || []).map((p) => ({ t: Date.parse(p?.time), date: String(p?.time).slice(0, 10), c: ll(p?.point) }))
    .filter((p) => p.c && Number.isFinite(p.t))
    .filter((p) => !flights.some((f) => p.t > f.from && p.t < f.to));
  for (const a of acts) {
    const line = a.mode === 'FLYING' ? arc(a.a, a.b) : [a.a, a.b];
    line.forEach((c, i) => raw.push({ t: a.from + ((a.to - a.from) * i) / (line.length - 1), date: a.date, c }));
  }
  raw.sort((x, y) => x.t - y.t);
  // Keep longitudes continuous, so a flight across the Pacific does not run the long way round the map.
  let last;
  for (const p of raw) {
    if (last !== undefined) p.c = [p.c[0] + 360 * Math.round((last - p.c[0]) / 360), p.c[1]];
    last = p.c[0];
  }

  // Only points inside an activity are travel; the rest is GPS jitter while parked.
  const days = new Map();
  let i = 0;
  for (const p of raw) {
    while (i < acts.length && acts[i].to < p.t) i++;
    const act = acts[i];
    if (!act || p.t < act.from) continue;
    if (!days.has(p.date)) days.set(p.date, { date: p.date, points: [], km: 0 });
    days.get(p.date).points.push({ c: p.c, mode: act.mode, trip: i });
  }
  for (const a of acts) if (days.has(a.date)) days.get(a.date).km += a.km;

  const byMode = Object.create(null); // mode names come from the file
  for (const a of acts) byMode[a.mode] = (byMode[a.mode] || 0) + a.km;

  return {
    days: [...days.values()].sort((x, y) => x.date.localeCompare(y.date)),
    totalKm: acts.reduce((n, a) => n + a.km, 0),
    byMode,
    trips: acts.length,
    movingMs: acts.reduce((n, a) => n + (a.to - a.from || 0), 0),
    places: new Set(segs.filter((s) => s.visit).map((s) => s.visit.topCandidate?.placeId)).size,
  };
}
