// The camera is tilted: a point far outside the view can lie behind it and then projects to nonsense,
// which shows as long lines flashing across the screen. Cut lines to a box around the view first.
export function clipLine(coords, [west, south, east, north]) {
  const runs = [];
  for (let i = 1; i < coords.length; i++) {
    const [x, y] = coords[i - 1], dx = coords[i][0] - x, dy = coords[i][1] - y;
    let from = 0, to = 1;
    for (const [p, q] of [[-dx, x - west], [dx, east - x], [-dy, y - south], [dy, north - y]]) {
      if (p === 0) { if (q < 0) to = -1; }
      else if (p < 0) from = Math.max(from, q / p);
      else to = Math.min(to, q / p);
    }
    if (from > to) continue;
    const a = [x + from * dx, y + from * dy], b = [x + to * dx, y + to * dy];
    const run = runs.at(-1);
    if (run && from === 0 && String(run.at(-1)) === String(a)) run.push(b);
    else runs.push([a, b]);
  }
  return runs;
}
