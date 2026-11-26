import type { Field } from './classify';

const TYPES = ['text', 'email', 'tel', 'password', 'search', ''];
const LIMIT = 1024;

/** Rejects invisible, tiny, transparent, clipped and off-page fields. */
export function isVisible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect(), d = el.ownerDocument, root = d.documentElement, w = d.defaultView!;
  if (r.width < 20 || r.height < 8) return false;
  if (r.right + w.scrollX <= 0 || r.bottom + w.scrollY <= 0 || r.left + w.scrollX >= Math.max(root.scrollWidth, w.innerWidth) || r.top + w.scrollY >= Math.max(root.scrollHeight, w.innerHeight)) return false;
  let opacity = 1;
  for (let e: HTMLElement | null = el; e; e = e.parentElement) {
    const s = w.getComputedStyle(e);
    if (s.display === 'none') return false;
    opacity *= +s.opacity;
    if (/inset\((100|5\d|[6-9]\d)%|rect\((0|1)px,? (0|1)px,? (0|1)px,? (0|1)px\)/.test(s.clipPath + s.clip)) return false;
    if (e !== el && s.overflow !== 'visible' && s.display !== 'contents') {
      const b = e.getBoundingClientRect();
      if (b.width < 4 || b.height < 4) return false;
    }
  }
  return opacity > 0.1 && w.getComputedStyle(el).visibility === 'visible';
}

const text = (e: Element | null | undefined) => (e?.textContent ?? '').trim();

/** `root` is a form, or for sites without one, the nearest container holding the password box. */
export function readForm(root: HTMLFormElement | HTMLElement, submitter: HTMLElement | null, visible = isVisible): { fields: Field[]; context: string } {
  const fields: Field[] = [], d = root.ownerDocument;
  const isForm = root.tagName === 'FORM';
  const inputs = isForm ? Array.from((root as HTMLFormElement).elements) : Array.from(root.querySelectorAll('input'));
  for (const el of inputs) {
    if (el.tagName !== 'INPUT') continue;
    const i = el as HTMLInputElement;
    if (!TYPES.includes(i.type) || i.disabled || !i.value || i.value.length > LIMIT || i.closest('[aria-hidden="true"],[inert]')) continue;
    // Change-password forms often carry the account name in an invisible username box, as browsers recommend. Only identity is read that way, never passwords.
    const ident = i.type !== 'password' && /\b(username|email)\b/.test(i.getAttribute('autocomplete') ?? '');
    if (!ident && !visible(i)) continue;
    const label = Array.from(i.labels ?? []).map(text).join(' ');
    const named = (i.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map(id => text(d.getElementById(id))).join(' ');
    fields.push({ type: i.type === 'search' ? 'text' : i.type, autocomplete: (i.getAttribute('autocomplete') ?? '').toLowerCase(), hint: [i.name, i.id, i.placeholder, i.getAttribute('aria-label'), label, named].join(' ').slice(0, 300), value: i.value });
    if (fields.length > 40) break;
  }
  const form = isForm ? root as HTMLFormElement : null;
  const buttons = submitter ? [submitter] : Array.from(root.querySelectorAll('button:not([type=button]):not([type=reset]),input[type=submit]'));
  const words = [...buttons.map(b => b.textContent || b.getAttribute('value') || b.getAttribute('aria-label') || ''), form?.id, form?.getAttribute('name'), form?.getAttribute('action'), form?.className, text(root.querySelector('h1,h2,legend')), text(d.querySelector('h1')), d.location?.pathname];
  return { fields, context: words.filter(Boolean).join(' ').slice(0, 1000) };
}

const SUBMIT = /submit|sign[\s_-]?up|regist|create|join|next|continue|save|change|update|reset|confirm|done|agree|finish|get[\s_-]started/i;
const NOT_SUBMIT = /show|hide|reveal|toggle|eye|cancel|back|close|already|log[\s_-]?in|sign[\s_-]?in|google|apple|facebook|microsoft/i;

/** For sites that submit with script instead of a form. Returns the container to read, or null. */
export function formlessScope(target: Element): { root: HTMLElement; submitter: HTMLElement | null } | null {
  const input = target.tagName === 'INPUT' ? target as HTMLInputElement : null;
  const btn = input ? null : target.closest<HTMLElement>('button,[role=button],input[type=submit],input[type=button]');
  if (!input && !btn) return null;
  const el = (input ?? btn)!;
  // A real form fires its own submit event, which is handled separately.
  const form = (el as HTMLInputElement).form ?? el.closest('form');
  if (form && (input || (btn && /^(BUTTON|INPUT)$/.test(btn.tagName) && (btn as HTMLButtonElement).type === 'submit'))) return null;
  if (btn) {
    const label = [btn.textContent, btn.getAttribute('aria-label'), btn.getAttribute('value'), btn.title].join(' ').trim();
    if (!label || label.length > 60 || !SUBMIT.test(label) || NOT_SUBMIT.test(label)) return null;
  }
  let root: HTMLElement | null = el.parentElement;
  for (let n = 0; root && n < 15; n++, root = root.parentElement) if (root.querySelector('input[type=password],input[autocomplete~="new-password"]') && root.querySelectorAll('input').length > 1) return { root, submitter: btn };
  return null;
}
