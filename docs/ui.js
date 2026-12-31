import { createLiquidPill } from './lib/liquid.js';
import { introOnce } from './lib/motion.js';

introOnce();
const tabs = [...document.querySelectorAll('[role="tab"]')];
const pill = createLiquidPill(document.querySelector('.tabs'), { axis: 'x', items: () => tabs });
const pick = (tab) => (pill.set(tabs.indexOf(tab)), tabs.forEach((t) => {
  t.setAttribute('aria-selected', t === tab);
  t.tabIndex = t === tab ? 0 : -1;
  document.getElementById(t.getAttribute('aria-controls')).hidden = t !== tab;
}));
tabs.forEach((t, i) => {
  t.onclick = () => pick(t);
  // Arrow keys move between the two tabs, as screen reader and keyboard users expect.
  t.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const next = tabs[(i + 1) % tabs.length];
    pick(next);
    next.focus();
  };
});
pick(tabs[/iPhone|iPad/.test(navigator.userAgent) ? 1 : 0]);
document.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => {
  document.getElementById(b.dataset.open).showModal();
  pill.refresh(); // the tabs have no size until their sheet is open
}));
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => e.target === d && d.close()));

// Android's "Downloads" list can report a file as 0 B, so show the working route before the picker opens.
const file = document.getElementById('file');
const help = document.getElementById('pickhelp');
let shown = false;
file.addEventListener('click', (e) => {
  if (shown || !/Android/.test(navigator.userAgent)) return;
  e.preventDefault();
  document.getElementById('options').close();
  help.showModal();
});
document.getElementById('pickgo').onclick = () => {
  help.close();
  shown = true;
  file.click();
  shown = false;
};
