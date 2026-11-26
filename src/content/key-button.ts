import { api } from '../lib/browser';

/**
 * A small key button inside sign-in boxes. It lives in a closed shadow root so the page cannot read or restyle it,
 * reacts only to real clicks, and asks the background to fill. The background checks the site again before filling.
 */
interface Item { id: string; label: string }

let host: HTMLElement | null = null, target: HTMLInputElement | null = null, hideTimer = 0;
const ask = (m: object) => api.runtime.sendMessage(m).catch(() => null) as Promise<any>;

const isLoginBox = (el: Element): el is HTMLInputElement => {
  if (el.tagName !== 'INPUT') return false;
  const i = el as HTMLInputElement;
  if (i.type === 'password') return !/new-password/.test(i.autocomplete);
  if (!['text', 'email', 'tel', ''].includes(i.type) || !/user|email|login|phone|account/i.test(i.name + i.id + i.autocomplete + (i.getAttribute('aria-label') ?? '') + i.placeholder)) return false;
  const scope = i.form ?? i.closest('div,section,main') ?? document;
  return !!scope.querySelector('input[type=password]') || /username|email/.test(i.autocomplete);
};

function hide() { host?.remove(); host = null; target = null; }

async function show(input: HTMLInputElement) {
  const r = await ask({ t: 'suggest' });
  const items: Item[] = Array.isArray(r?.items) ? r.items : [];
  if (!items.length || document.activeElement !== input) return;
  hide();
  target = input;
  host = document.createElement('localvault-key');
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `:host{all:initial;position:fixed;z-index:2147483647}button{all:unset;cursor:pointer;font:13px/1.3 "Segoe UI Variable Text","Segoe UI",-apple-system,BlinkMacSystemFont,Roboto,"Helvetica Neue",Arial,sans-serif;color:#2a2622}
.key{width:22px;height:22px;border-radius:6px;display:grid;place-items:center;background:#3f7d3a;color:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25)}
.menu{position:absolute;top:26px;right:0;min-width:220px;background:#fffdf9;border:1px solid #e9e2d8;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.18);padding:4px}
.menu button{display:block;width:100%;box-sizing:border-box;padding:7px 10px;border-radius:7px}.menu button:hover,.menu button:focus{background:#e3efdf}
.head{font:600 11px "Segoe UI Variable Text","Segoe UI",-apple-system,BlinkMacSystemFont,Roboto,"Helvetica Neue",Arial,sans-serif;color:#736b62;padding:6px 10px 2px;text-transform:uppercase;letter-spacing:.04em}`;
  const key = document.createElement('button');
  key.className = 'key'; key.title = 'Fill with LocalVault'; key.setAttribute('aria-label', 'Fill with LocalVault');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '14'); svg.setAttribute('height', '14');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M8 14a4 4 0 1 1 3.5-6H21v3h-2v2h-3v-2h-4.5A4 4 0 0 1 8 14z'); path.setAttribute('fill', 'currentColor');
  svg.append(path); key.append(svg);
  const menu = document.createElement('div');
  menu.className = 'menu'; menu.hidden = true;
  const head = document.createElement('div'); head.className = 'head'; head.textContent = 'LocalVault'; menu.append(head);
  for (const it of items.slice(0, 8)) {
    const b = document.createElement('button');
    b.textContent = it.label;
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', e => { if (!e.isTrusted) return; void ask({ t: 'fillMe', id: it.id }); hide(); });
    menu.append(b);
  }
  key.addEventListener('mousedown', e => e.preventDefault());
  key.addEventListener('click', e => { if (!e.isTrusted) return; if (items.length === 1) { void ask({ t: 'fillMe', id: items[0].id }); hide(); } else menu.hidden = !menu.hidden; });
  root.append(style, key, menu);
  document.documentElement.append(host);
  place();
}

function place() {
  if (!host || !target) return;
  const r = target.getBoundingClientRect();
  if (!r.width || r.bottom < 0 || r.top > innerHeight) { hide(); return; }
  host.style.top = `${Math.round(r.top + (r.height - 22) / 2)}px`;
  host.style.left = `${Math.round(r.right - 28)}px`;
}

export function initKeyButton() {
  document.addEventListener('focusin', e => {
    if (!e.isTrusted || !(e.target instanceof Element) || !isLoginBox(e.target)) return;
    clearTimeout(hideTimer);
    if (target !== e.target) void show(e.target);
  }, true);
  document.addEventListener('focusout', () => { hideTimer = window.setTimeout(hide, 200); }, true);
  addEventListener('scroll', place, { capture: true, passive: true });
  addEventListener('resize', place, { passive: true });
}
