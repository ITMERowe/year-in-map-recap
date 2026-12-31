// Draws each frame (map + text) on a canvas and encodes an MP4, all inside the browser.
import { years, prep, normalize, cities } from './prep.js?v=3';
import { story, card, FPS, INTRO, MODES, modeInfo } from './story.js?v=8';
import { demo } from './demo.js';
import { clipLine } from './clip.js';
import { followRoadsAside } from './roads.js?v=10';

const { Muxer, ArrayBufferTarget } = Mp4Muxer; // loaded by index.html with an integrity hash
const W = 1080, H = 1920;
const $ = (id) => document.getElementById(id);
const canvas = $('out');
const ctx = canvas.getContext('2d');
let timeline, map, mapReady, url, sentPast, sentEnd = 0;
const ACCENT = '#83fd80';
// Picks a value by the feature's travel mode: column 0 is the line colour, 2 the busiest-road colour.
const byMode = (column) => ['match', ['get', 'mode'], ...Object.entries(MODES).flatMap(([k, v]) => [k, v[column]]), modeInfo()[column]];

function say(text, isError) {
  const inStudio = !$('studio').hidden;
  for (const [id, on] of [['status', !inStudio], ['studioStatus', inStudio]]) {
    $(id).textContent = on ? text : '';
    $(id).className = isError ? 'error' : '';
    $(id).role = isError ? 'alert' : 'status';
  }
  document.body.dataset.state = isError ? 'error' : text === 'Done.' ? 'done' : text.endsWith('…') ? 'busy' : ''; // busy spins over the map
}

// Swaps home and video screens, cross-fading where the browser supports view transitions.
// Resolves once the new layout is in place.
function showStudio(on) {
  const swap = () => {
    $('studio').hidden = !on;
    document.body.classList.toggle('studio', on);
  };
  if (document.body.classList.contains('studio') === on || !document.startViewTransition) return swap();
  return document.startViewTransition(swap).updateCallbackDone;
}

let web = 0; // text scale of the on-page layout; 0 = the 9:16 video layout
let playing = 0; // bumping it stops the running preview

const year = () => $('year').querySelector('input:checked').value;
const busy = (on) => { for (const id of ['file', 'year', 'play', 'go', 'card']) $(id).disabled = on; };

// Video frames are 540x960 (times k). The home screen demo uses the size of its stage.
function setScale(k, width = 540, height = 960) {
  Object.assign($('map').style, { width: `${width}px`, height: `${height}px` });
  map.resize();
  map.setPixelRatio(k);
  canvas.width = width * k;
  canvas.height = height * k;
}

// The page's playback fills the stage, whatever its size now (address bar, rotation, a taller status line).
const stageSize = () => `${canvas.parentElement.clientWidth}x${canvas.parentElement.clientHeight}`;
let fitted = '';
function fitStage() {
  const { clientWidth: width, clientHeight: height } = canvas.parentElement;
  fitted = stageSize();
  web = Math.min(width / 500, height / 800, 1.15);
  setScale(Math.min(devicePixelRatio, 1.5), width, height);
  return Math.log2(Math.min(width / 540, height / 760));
}

async function loadData(year) {
  const data = prep(timeline, year);
  const roads = (timeline.roads ??= {}); // matched once per year; forgotten together with the file
  say('Loading map…');
  map ??= await (mapReady ??= makeMap()).catch((e) => { $('map').replaceChildren(); mapReady = null; throw e; });
  say('Following the roads…');
  // The road data comes from the same map tiles the map draws, so no other server is involved.
  const [tiles] = map.getSource(map.getLayer('roads-main').source).tiles;
  data.days = await (roads[year] ??= followRoadsAside(data.days, tiles).catch((e) => { console.warn(e); return data.days; }));
  return data;
}
const loadScript = async (year) => story(await loadData(year), year);

// Real-time playback on the page. It does not wait for tiles, so it stays smooth.
async function play() {
  const run = ++playing;
  let hidden;
  try {
    const script = await loadScript(year());
    if (run !== playing) return;
    // Fade the old picture out, load the first frame completely, then fade it in.
    const motion = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1;
    say('Drawing your map…');
    hidden = canvas.animate({ opacity: 0 }, { duration: 200 * motion, fill: 'forwards', easing: 'ease-out' });
    await hidden.finished;
    if (run !== playing) return;
    // The page gets its own full-screen layout; only the downloaded video is 9:16.
    const zoom = fitStage();
    const first = script.frames().next().value;
    await drawMap({ ...first, camera: { ...first.camera, zoom: first.camera.zoom + zoom } });
    if (run !== playing) return;
    compose(first);
    hidden.cancel();
    canvas.animate({ opacity: [0, 1] }, { duration: 450 * motion, easing: 'ease-out' });
    say('Playing your travels.');
    await animate(script, run, { zoom });
  } catch (e) {
    say(e.message, true);
  } finally {
    hidden?.cancel(); // never leave the canvas invisible
  }
}

const DEMO_SPEED = 3;

// Home screen: loop the made-up demo week on the same map and renderer as the video.
async function playDemo() {
  const run = ++playing;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  try {
    const script = story(prep(demo, '2026'), '2026');
    map ??= await (mapReady ??= makeMap());
    if (run !== playing) return;
    const stage = canvas.parentElement;
    const [width, height] = [stage.clientWidth, stage.clientHeight];
    setScale(Math.min(devicePixelRatio, 1.5), width, height);
    // Fit the route to this screen.
    const zoomBy = Math.log2(Math.min(width / 430, height / 480));
    if (still) {
      const last = [...script.frames()].findLast((f) => !f.finale);
      await drawMap({ ...last, camera: { ...last.camera, zoom: last.camera.zoom + zoomBy } });
      if (run === playing) compose(last, true);
      return;
    }
    // Load the map behind the first frame before moving, so nobody sees a half-drawn map.
    const frames = script.frames();
    let first;
    for (let i = 0; i <= INTRO * FPS; i++) first = frames.next().value;
    await drawMap({ ...first, camera: { ...first.camera, zoom: first.camera.zoom + zoomBy } });
    if (run !== playing) return;
    compose(first, true);
    canvas.animate({ opacity: [0, 1] }, { duration: 420, easing: 'ease-out' });
    while (run === playing) await animate(script, run, { speed: DEMO_SPEED, from: INTRO * FPS, demo: true, zoom: zoomBy });
  } catch {
    // Offline or no WebGL: the page still works, the map area just stays blank.
  }
}

$('file').addEventListener('change', async () => {
  const file = $('file').files[0];
  if (!file) return; // the picker was cancelled
  playing++;
  canvas.style.opacity = '0'; // the demo fades away while the file loads; the next frame drawn brings the map back
  $('play').disabled = $('go').disabled = $('card').disabled = $('year').disabled = true;
  timeline = null; // forget the previous file before reading the next
  $('options').close();
  await showStudio(false);
  try {
    say('Reading file…');
    // Keep only the trips and visits. The rest of the export (raw location signals, saved home and
    // work) is dropped at once. Nothing is stored or uploaded; closing the tab forgets it all.
    const text = await file.text();
    if (!text.trim()) throw new Error(`Your phone gave an empty ${file.name}. Choose it again: tap ☰, then your phone's name, then Download. Not Downloads.`);
    const { semanticSegments } = normalize(JSON.parse(text)) ?? {};
    timeline = { semanticSegments };
    $('file').value = '';
    const list = years(timeline);
    if (!list.length) throw new Error('No trips found in this file.');
    $('year').lastElementChild.replaceChildren(...list.map((y, i) => {
      const label = document.createElement('label');
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'year', value: y, checked: !i });
      label.append(input, Object.assign(document.createElement('span'), { textContent: y }));
      return label;
    }));
    busy(false);
    await showStudio(true);
    say('');
    play();
  } catch (e) {
    // Name the file, its size and the reason, so a half-copied or wrong file can be told apart.
    const which = `${file.name} (${(file.size / 1e6).toFixed(1)} MB)`;
    say(e instanceof SyntaxError ? `${which} is not a complete JSON file. ${e.message.slice(0, 90)} [v4]` : e.message, true);
    playDemo();
  }
});

// The image sheet: the whole year first, then one story image per city. An image is drawn when its slide
// is in view or next in line, so a phone never draws more than it shows.
$('card').addEventListener('click', async () => {
  const run = ++playing, inYear = year(); // closing the sheet starts the preview, which bumps `playing` and stops this
  const track = $('slides'), status = $('imageStatus'), save = $('saveImage');
  let slides = [], now = 0, drawing = false;
  const show = () => {
    const { name, png } = slides[now];
    save.disabled = !png;
    status.textContent = (png ? name : 'Drawing…') + (slides.length > 1 ? ` · ${now + 1} of ${slides.length}` : '');
    [...$('dots').children].forEach((dot, i) => dot.setAttribute('aria-current', i === now));
  };
  const draw = async () => {
    if (drawing) return;
    drawing = true;
    try {
      for (let s; (s = [slides[now], slides[now + 1]].find((s) => s && !s.png)); ) {
        const frame = card(s.data, inYear);
        await drawMap(frame);
        if (run !== playing) return;
        if (s.centre) {
          s.name = cityName(s.centre) ?? s.name;
          Object.assign(frame.summary, { title: s.name, sub: frame.period });
        }
        compose(frame);
        const png = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
        if (run !== playing) return;
        s.img.src = URL.createObjectURL(png);
        s.img.alt = `Story image: ${s.name}`;
        s.png = png;
        show();
      }
    } catch (e) {
      status.textContent = e.message;
    }
    drawing = false;
  };
  const step = () => track.children[1].offsetLeft - track.children[0].offsetLeft;
  track.onscroll = () => {
    const at = slides.length > 1 ? Math.round(track.scrollLeft / step()) : 0;
    if (at === now || !slides[at]) return;
    now = at;
    show();
    draw();
  };
  save.onclick = () => {
    const { name, png, centre } = slides[now];
    const city = centre ? `-${name.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')}` : '';
    deliver(png, `travel-${inYear}${city}-story.png`, 'image/png');
  };
  $('images').onclose = () => {
    track.onscroll = null; // emptying the track scrolls it
    for (const { img } of slides) URL.revokeObjectURL(img.src);
    track.replaceChildren();
    play();
  };
  save.disabled = true;
  status.textContent = 'Drawing…';
  $('dots').replaceChildren();
  $('images').showModal();
  try {
    const data = await loadData(inYear);
    if (run !== playing) return;
    say('');
    slides = [{ name: 'Whole year', data }, ...cities(data).map((c, i) => ({ name: `City ${i + 1}`, ...c }))];
    for (const s of slides) s.img = Object.assign(new Image(), { alt: '' });
    track.replaceChildren(...slides.map((s) => s.img));
    if (slides.length > 1) $('dots').replaceChildren(...slides.map(({ name }, i) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', onclick: () => track.scrollTo({ left: i * step() }) });
      button.setAttribute('aria-label', name);
      return button;
    }));
    web = 0;
    setScale(2);
    show();
    draw();
  } catch (e) {
    status.textContent = e.message;
  }
});

// The name of the city at a spot, from the place names in the map tiles that are already loaded.
// rank is 1 for a world city and grows as places get smaller. Each km away counts as one rank, not being a city as ten.
function cityName(centre) {
  let name, best = 50;
  for (const { properties: p, geometry } of map.querySourceFeatures(map.getLayer('roads-main').source, { sourceLayer: 'place' })) {
    const score = (p.rank ?? 25) + maplibregl.LngLat.convert(geometry.coordinates).distanceTo(maplibregl.LngLat.convert(centre)) / 1000 + (p.class === 'city' ? 0 : 10);
    if (['city', 'town', 'village'].includes(p.class) && score < best) [name, best] = [p.name_en ?? p['name:latin'] ?? p.name, score];
  }
  return name;
}

$('year').addEventListener('change', () => { $('options').close(); play(); });
$('play').addEventListener('click', play);

let encoding = false, cancelled = false;
$('go').addEventListener('click', async () => {
  if (encoding) { say('Cancelling…'); return void (cancelled = true); }
  [encoding, cancelled] = [true, false];
  playing++;
  busy(true);
  $('go').disabled = false;
  $('go').lastElementChild.textContent = 'Cancel';
  // Keeps a phone screen awake while encoding; not every browser has it.
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  try {
    await generate(year());
  } catch (e) {
    say(e.message, true);
  }
  lock?.release();
  encoding = false;
  $('go').lastElementChild.textContent = 'Download video';
  busy(false);
  $('progress').hidden = true;
});

// Charcoal map with a fixed level of detail: water, borders, main roads and city names only,
// so nothing pops into view while the camera zooms.
function charcoal(m) {
  let source;
  for (const layer of m.getStyle().layers) {
    const { id, type } = layer, from = layer['source-layer'];
    if (type === 'background') m.setPaintProperty(id, 'background-color', '#27292c');
    else if (from === 'water' && type === 'fill') m.setPaintProperty(id, 'fill-color', '#1a1b1e');
    else if (from === 'boundary') m.setPaintProperty(id, 'line-color', '#55585d');
    else if (from === 'place' && /city/.test(id)) {
      m.setPaintProperty(id, 'text-color', '#b4b6ba');
      m.setPaintProperty(id, 'text-halo-color', '#1f2023');
    } else {
      if (from === 'transportation') source = layer.source;
      m.removeLayer(id);
    }
  }
  const road = (id, classes, width, opacity) => m.addLayer({
    id, type: 'line', source, 'source-layer': 'transportation',
    filter: ['match', ['get', 'class'], classes, true, false],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#4b4e54', 'line-width': width, 'line-opacity': opacity },
  });
  road('roads-secondary', ['secondary', 'tertiary'], 1, ['interpolate', ['linear'], ['zoom'], 10.5, 0, 12.5, 1]);
  road('roads-main', ['motorway', 'trunk', 'primary'], 1.6, 1);
}

async function makeMap() {
  const m = new maplibregl.Map({
    container: 'map', style: 'https://tiles.openfreemap.org/styles/dark', center: [0, 0], zoom: 2,
    interactive: false, attributionControl: false, fadeDuration: 0, pixelRatio: 2, preserveDrawingBuffer: true,
  });
  // The map style asks for icons it does not ship; hand it an empty pixel.
  m.on('styleimagemissing', (e) => m.hasImage(e.id) || m.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) }));
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('The map did not load. Check your connection and keep this tab visible.')), 30000);
    m.once('load', () => { clearTimeout(timer); ok(); });
  });
  const empty = { type: 'FeatureCollection', features: [] };
  charcoal(m);
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  m.addSource('path', { type: 'geojson', data: empty });
  // Sits between the map and the routes; fades in on the end card so the routes stand out.
  m.addLayer({ id: 'veil', type: 'background', paint: { 'background-color': '#141517', 'background-opacity': 0 } });
  // Colour = travel mode. Rarely travelled = faint, often travelled = bright, almost white. Width never changes.
  const layout = { ...round, 'line-sort-key': ['get', 'heat'] };
  for (const source of ['path']) {
    m.addLayer({ id: `${source}-glow`, type: 'line', source, layout, paint: { 'line-color': byMode(0), 'line-width': 12, 'line-blur': 9, 'line-opacity': byHeat(0, 0.12, 0.75) } });
    m.addLayer({ id: `${source}-line`, type: 'line', source, layout, paint: { 'line-color': byHeat(byMode(0), byMode(0), byMode(2)), 'line-width': 3, 'line-opacity': byHeat(0.28, 0.75, 1) } });
  }
  // City names go on top of the roads and routes.
  for (const { id, type } of m.getStyle().layers) if (type === 'symbol') m.moveLayer(id);
  return m;
}

const byHeat = (cold, warm, hot) => ['interpolate', ['linear'], ['get', 'heat'], 0, cold, 0.5, warm, 1, hot];

// End card (end goes 0 to 1): dim the map and lift the routes, the rarely travelled ones most.
function highlight(end) {
  if (end === sentEnd) return;
  sentEnd = end;
  map.setPaintProperty('veil', 'background-opacity', 0.6 * end);
  map.setPaintProperty('path-line', 'line-opacity', byHeat(mix(0.28, 0.85, end), mix(0.75, 0.95, end), 1));
  // Seen from far out, many nearly equal routes melt into a blob: tighten the lines and calm the glow.
  map.setPaintProperty('path-line', 'line-width', mix(3, 2.2, end));
  map.setPaintProperty('path-glow', 'line-width', mix(12, 6, end));
  map.setPaintProperty('path-glow', 'line-blur', mix(9, 5, end));
  map.setPaintProperty('path-glow', 'line-opacity', byHeat(0.04 * end, mix(0.12, 0.08, end), mix(0.75, 0.25, end)));
}

// Moves the camera and, once a day, hands the map the finished days.
function applyToMap(f) {
  if (f.past !== sentPast) {
    const features = (sentPast = f.past).map(([mode, coordinates, heat]) => ({ type: 'Feature', properties: { mode, heat }, geometry: { type: 'LineString', coordinates } }));
    map.getSource('path').setData({ type: 'FeatureCollection', features });
  }
  highlight(f.end || 0);
  map.jumpTo(f.camera);
}

async function drawMap(f) {
  applyToMap(f);
  map.triggerRepaint();
  // "idle" = every tile in view is loaded. The timeout keeps one bad tile from hanging the video.
  await new Promise((ok) => {
    const timer = setTimeout(ok, 8000);
    map.once('idle', () => { clearTimeout(timer); ok(); });
  });
}

// Today's lines and the moving dot, drawn straight on the canvas so they never wait for the map.
function drawToday(lines, head, mode) {
  const scale = canvas.width / map.getContainer().clientWidth;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.lineCap = ctx.lineJoin = 'round';
  // Only what is near the view; see clip.js.
  const { lng, lat } = map.getCenter();
  const reach = (1.5 * Math.max(canvas.width, canvas.height) / scale) * (360 / (512 * 2 ** map.getZoom()));
  const tall = reach * Math.cos((lat * Math.PI) / 180);
  const box = [lng - reach, lat - tall, lng + reach, lat + tall];
  for (const [lineMode, coords] of lines) {
    ctx.beginPath();
    for (const run of clipLine(coords, box)) run.forEach((c, i) => {
      const { x, y } = map.project(c);
      ctx[i ? 'lineTo' : 'moveTo'](x, y);
    });
    ctx.strokeStyle = modeInfo(lineMode)[0];
    for (const [width, alpha] of [[12, 0.12], [7, 0.2], [3, 1]]) {
      ctx.lineWidth = width;
      ctx.globalAlpha = alpha;
      ctx.stroke();
    }
  }
  if (head) {
    const { x, y } = map.project(head);
    const circle = (radius, color, alpha) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 7);
      ctx.fill();
    };
    circle(17, modeInfo(mode)[0], 0.3);
    circle(11, modeInfo(mode)[0], 1);
    circle(7, '#fff', 1);
  }
  ctx.globalAlpha = 1;
}

const mix = (a, b, t) => a + (b - a) * t;

// The first part (t, 0 to 1) of a path, ending exactly there.
function along(path, t) {
  const steps = path.slice(1).map((c, i) => Math.hypot(c[0] - path[i][0], c[1] - path[i][1]));
  let left = t * steps.reduce((a, b) => a + b, 0), i = 0;
  while (i < steps.length - 1 && left > steps[i]) left -= steps[i++];
  const part = steps[i] ? Math.min(1, left / steps[i]) : 1;
  return [...path.slice(1, i + 1), [mix(path[i][0], path[i + 1][0], part), mix(path[i][1], path[i + 1][1], part)]];
}

// Plays a script in real time at the screen's refresh rate, blending between the 30 fps video frames.
async function animate(script, run, { speed = 1, from = 0, demo = false, zoom = 0 } = {}) {
  const frames = script.frames();
  let index = -1, a, b, start, ghost = [], ghostFor = 0, shownLines = [];
  const next = () => { a = b; b = frames.next().value; index++; };
  while (index <= from) next();
  while (run === playing) {
    const now = await new Promise(requestAnimationFrame);
    if (run !== playing) return;
    start ??= now;
    const at = from + ((now - start) / 1000) * FPS * speed;
    while (index < Math.min(script.total - 1, Math.floor(at) + 1)) next();
    if (demo && b.finale) return;
    const t = Math.min(1, Math.max(0, at - (index - 1)));
    // Between two frames the dot follows the road it passed (trail), not the straight line.
    const glide = a.head && b.trail?.length && a.date === b.date && a.trip === b.trip;
    const passed = glide ? along([a.head, ...b.trail], t) : [b.head];
    const head = passed.at(-1);
    const camera = {
      center: [mix(a.camera.center[0], b.camera.center[0], t), mix(a.camera.center[1], b.camera.center[1], t)],
      zoom: mix(a.camera.zoom, b.camera.zoom, t), pitch: mix(a.camera.pitch, b.camera.pitch, t),
    };
    camera.zoom += zoom;
    // Yesterday's lines stay on the canvas for a moment while the map takes them over.
    if (b.past !== sentPast) [ghost, ghostFor] = [shownLines, 12];
    // The last line ends at the dot, so it grows with it.
    let lines = b.lines;
    const tip = lines.at(-1);
    if (glide) lines = [...lines.slice(0, -1), [tip[0], [...tip[1].slice(0, -b.trail.length), ...passed]]];
    shownLines = lines.slice();
    if (!demo && stageSize() !== fitted) { // the stage changed size: fit again, so no bars show
      camera.zoom -= zoom;
      camera.zoom += (zoom = fitStage());
    }
    applyToMap({ past: b.past, end: b.end, camera });
    map.redraw();
    compose({ ...b, head, lines: ghostFor-- > 0 ? [...ghost, ...lines] : lines }, demo);
    if (index >= script.total - 1 && t >= 1) {
      if (demo) return;
      // Hold the last picture, and draw it again only if the stage changes size.
      while (run === playing && stageSize() === fitted) await new Promise(requestAnimationFrame);
    }
  }
}

// Text is laid out on a 540x960 grid. Top ~14% and bottom ~22% stay clear for the Reels buttons.
const CREDIT = '© OpenStreetMap contributors · OpenMapTiles · OpenFreeMap';

// Draws a line of text, shrinking it until it fits maxWidth. Returns the width drawn.
function text(str, x, y, size, { weight = 400, color = '#fff', alpha = 1, maxWidth = 468 } = {}) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  do ctx.font = `${weight} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  while (ctx.measureText(str).width > maxWidth && --size > 12);
  ctx.fillText(str, x, y);
  ctx.globalAlpha = 1;
  return ctx.measureText(str).width;
}

// Darkens a horizontal band so text stays readable: alpha goes from `from` to `to`.
function shade(y0, y1, from, to, width) {
  const gradient = ctx.createLinearGradient(0, y0, 0, y1);
  gradient.addColorStop(0, `rgba(20,21,23,${from})`);
  gradient.addColorStop(1, `rgba(20,21,23,${to})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, y0, width, y1 - y0);
}

function dot(x, y, mode, alpha) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = modeInfo(mode)[0];
  ctx.beginPath();
  ctx.arc(x, y, 6, 0, 7);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function compose(f, mapOnly = false) {
  canvas.style.opacity = '';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(map.getCanvas(), 0, 0, canvas.width, canvas.height);
  drawToday(f.lines, f.head, f.mode);
  if (mapOnly) return;
  // The video is a 540x960 grid. The page uses its own size, with the header pulled up to the
  // top edge and the footer pushed down to the bottom edge.
  const unit = web ? (web * canvas.width) / map.getContainer().clientWidth : canvas.width / 540;
  const width = canvas.width / unit, height = canvas.height / unit;
  const [x0, top, bottom] = web ? [-16, -106, height - 802] : [0, 0, 0];
  const at = (y, x = x0) => ctx.setTransform(unit, 0, 0, unit, unit * x, unit * y);

  const show = 1 - f.end;
  at(0, 0); // shades span the whole width
  shade(0, 290 + top, 0.85 * show, 0, width);
  shade(595 + bottom, height, 0, 0.85 * show, width);
  if (show > 0) {
    at(top);
    text(f.date, 36, 158, 44, { weight: 800, alpha: show });
    text(f.sub, 36, 188, 19, { alpha: 0.7 * show });
    let x = 36; // legend
    for (const [mode] of f.modes) {
      dot(x + 6, 213, mode, show);
      x += 18 + text(modeInfo(mode)[1], x + 18, 219, 16, { alpha: 0.9 * show, maxWidth: 110 }) + 18;
    }
    at(bottom);
    const drawn = text(f.km, 36, 732, 62, { weight: 800, alpha: show });
    text('km', 36 + drawn + 12, 732, 22, { alpha: 0.7 * show });
    if (f.mode) text(modeInfo(f.mode)[1], 36, 766, 20, { weight: 700, color: modeInfo(f.mode)[0], alpha: show });
    text(CREDIT, 36, 792, 10, { alpha: 0.55 * show });
  }
  if (!f.end) return;

  // End card: the route stays visible, six numbers sit under it.
  at(0, 0);
  shade(0, 260 + top, 0.9 * f.end, 0, width);
  shade(460 + bottom, 566 + bottom, 0, 0.94 * f.end, width);
  shade(566 + bottom, height, 0.94 * f.end, 0.97 * f.end, width);
  at(top);
  text(f.summary.title, 36, 158, 44, { weight: 800, alpha: f.end });
  text(f.summary.sub ?? 'My travels', 36, 188, 19, { alpha: 0.7 * f.end });
  at(bottom);
  ctx.globalAlpha = f.end;
  ctx.fillStyle = ACCENT;
  ctx.fillRect(36, 552, 40, 4);
  ctx.globalAlpha = 1;
  f.summary.stats.forEach(([label, value], i) => {
    const x = 36 + (i % 3) * 160, y = 588 + Math.floor(i / 3) * 66;
    text(label, x, y, 14, { alpha: 0.65 * f.end });
    text(value, x, y + 32, 28, { weight: 800, alpha: f.end, maxWidth: 148 });
  });
  // Distance per way of travelling.
  f.modes.forEach(([mode, km], i) => {
    const x = 36 + (i % 2) * 240, y = 732 + Math.floor(i / 2) * 28;
    dot(x + 6, y - 6, mode, f.end);
    text(modeInfo(mode)[1], x + 20, y, 17, { alpha: f.end, maxWidth: 100 });
    text(km, x + 124, y, 17, { weight: 800, color: modeInfo(mode)[0], alpha: f.end, maxWidth: 100 });
  });
  text(CREDIT, 36, 792, 10, { alpha: 0.55 * f.end });
}

// Saves the finished file to the device's downloads.
function deliver(data, name, type) {
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(new Blob([data], { type }));
  $('download').href = url;
  $('download').download = name;
  $('download').click();
}

async function generate(year) {
  const video = { codec: 'avc1.640028', width: W, height: H, bitrate: 10_000_000, framerate: FPS };
  if (!window.VideoEncoder || !(await VideoEncoder.isConfigSupported(video)).supported) {
    throw new Error('This browser cannot make MP4 video. Use a recent Chrome or Edge on a computer.');
  }
  // Silent audio track, because Instagram handles videos with one more reliably.
  const audio = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 96000 };
  const hasAudio = !!window.AudioEncoder && (await AudioEncoder.isConfigSupported(audio)).supported;

  const script = await loadScript(year);
  web = 0;
  setScale(2);

  const muxer = new Muxer({
    target: new ArrayBufferTarget(), fastStart: 'in-memory',
    video: { codec: 'avc', width: W, height: H },
    audio: hasAudio ? { codec: 'aac', sampleRate: 48000, numberOfChannels: 2 } : undefined,
  });
  let failure;
  const error = (e) => { failure = e; };
  const videoEncoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error });
  videoEncoder.configure(video);

  $('progress').hidden = false;
  let i = 0;
  for (const f of script.frames()) {
    if (cancelled) {
      videoEncoder.close();
      return say('Cancelled.');
    }
    await drawMap(f);
    compose(f);
    const frame = new VideoFrame(canvas, { timestamp: (i * 1e6) / FPS, duration: 1e6 / FPS });
    videoEncoder.encode(frame, { keyFrame: i % (2 * FPS) === 0 });
    frame.close();
    while (videoEncoder.encodeQueueSize > 4) await new Promise((ok) => setTimeout(ok, 5));
    if (failure) throw failure;
    $('progress').value = ++i / script.total;
    // Every 5%, so screen readers are not flooded.
    if (i % Math.round(script.total / 20) === 1) say(`Making video… ${Math.floor((20 * i) / script.total) * 5}%. Keep this tab visible.`);
  }
  await videoEncoder.flush();
  videoEncoder.close();

  if (hasAudio) {
    const audioEncoder = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error });
    audioEncoder.configure(audio);
    const samples = Math.round((i / FPS) * 48000);
    for (let at = 0; at < samples; at += 1024) {
      const n = Math.min(1024, samples - at);
      const data = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfChannels: 2, numberOfFrames: n, timestamp: (at / 48000) * 1e6, data: new Float32Array(n * 2) });
      audioEncoder.encode(data);
      data.close();
    }
    await audioEncoder.flush();
    audioEncoder.close();
  }
  if (failure) throw failure;
  muxer.finalize();

  deliver(muxer.target.buffer, `travel-${year}-reel.mp4`, 'video/mp4');
  say('Done.');
}

let resized;
// Coming back with the Back button must not bring the old file back with it.
addEventListener('pageshow', (e) => e.persisted && location.reload());

addEventListener('resize', () => {
  clearTimeout(resized);
  resized = setTimeout(() => { if ($('studio').hidden) playDemo(); }, 300);
});
playDemo();
