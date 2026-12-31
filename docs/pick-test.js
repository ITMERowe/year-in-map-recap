// Shows what the phone's file picker hands to the browser. Only names and sizes, never file contents.
const out = document.getElementById('out');
const say = (line) => (out.textContent += line + '\n');
say(navigator.userAgent);
const ways = {
  text: async (f) => (await f.text()).length,
  buffer: async (f) => (await f.arrayBuffer()).byteLength,
  reader: (f) => new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(r.result.byteLength);
    r.onerror = () => fail(r.error);
    r.readAsArrayBuffer(f);
  }),
  stream: async (f) => {
    let total = 0;
    const reader = f.stream().getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) total += part.value.length;
    return total;
  },
};
document.querySelectorAll('input').forEach((input, i) => input.addEventListener('change', async () => {
  for (const f of input.files) {
    say(`\nWay ${i + 1}: ${f.name} | size ${f.size} | type "${f.type}"`);
    for (const [name, read] of Object.entries(ways)) {
      try {
        say(`  ${name}: ${await read(f)}`);
      } catch (e) {
        say(`  ${name}: ${e.name} ${e.message}`);
      }
    }
  }
}));
