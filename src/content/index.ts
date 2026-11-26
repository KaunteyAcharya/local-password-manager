import { classify, identity } from './classify';
import { readForm, formlessScope } from './read-form';
import { api } from '../lib/browser';
import { initKeyButton } from './key-button';

initKeyButton();

// Scripts can trigger a trusted submit with requestSubmit(), so a recent real key press or click is also required.
let lastGesture = -Infinity;
const onGesture = (e: Event) => { if (e.isTrusted) lastGesture = performance.now(); };
for (const t of ['pointerdown', 'keydown'] as const) window.addEventListener(t, onGesture, { capture: true, passive: true });

function capture(root: HTMLFormElement | HTMLElement, submitter: HTMLElement | null) {
  const { fields, context } = readForm(root, submitter);
  const found = classify(fields, context);
  if (found) { void api.runtime.sendMessage({ t: 'capture', found }).catch(() => {}); return; }
  const who = identity(fields);
  if (who) void api.runtime.sendMessage({ t: 'signedIn', who }).catch(() => {});
}

window.addEventListener('submit', e => {
  if (!e.isTrusted || performance.now() - lastGesture > 10000 || !(e.target instanceof HTMLFormElement)) return;
  capture(e.target, e.submitter);
}, true);

// Sites without a <form> (Instagram, many single-page apps) submit from a click or Enter handled by script.
window.addEventListener('click', e => {
  if (!e.isTrusted || !(e.target instanceof Element)) return;
  const s = formlessScope(e.target);
  if (s) capture(s.root, s.submitter);
}, true);
window.addEventListener('keydown', e => {
  if (!e.isTrusted || e.key !== 'Enter' || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
  const s = formlessScope(e.target);
  if (s) capture(s.root, null);
}, true);
