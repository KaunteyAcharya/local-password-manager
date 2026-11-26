export interface Field { type: string; autocomplete: string; hint: string; value: string }
export interface Found { kind: 'signup' | 'change'; username: string; email: string; phone: string; password: string }

const SIGNUP = /sign[\s_-]?up|regist|create[\s_-]?(an?[\s_-]?|your[\s_-]?|my[\s_-]?)?(new[\s_-]?)?account|join\b|new[\s_-]?account|get[\s_-]started/i;
const CHANGE = /(change|reset|update|new|forgot)[\s_-]?(your[\s_-]?|my[\s_-]?)?(password|passcode|pwd)/i;
const CURRENT = /current|old|existing|present/i;
const isPassword = (f: Field) => f.type === 'password' || /\b(new|current)-password\b/.test(f.autocomplete) || (f.type === 'text' && /passw(or)?d|passcode/i.test(f.hint));
const isIgnored = (f: Field) => /\bcc-|one-time-code/.test(f.autocomplete) || /\b(cvv|cvc|csc|otp|captcha|card.?number|security.?code|verification.?code|ssn|pin)\b/i.test(f.hint);

/** `context` is form, button and page wording. Returns null for sign-in forms, which are never captured. */
export function classify(all: Field[], context: string): Found | null {
  const fields = all.filter(f => f.value && !isIgnored(f));
  const pws = fields.filter(isPassword), rest = fields.filter(f => !isPassword(f));
  if (!pws.length || pws.length > 3) return null;

  const marked = pws.filter(f => /\bnew-password\b/.test(f.autocomplete));
  let current = pws.find(f => /\bcurrent-password\b/.test(f.autocomplete)), next: Field | undefined;
  if (marked.length) {
    next = marked[0];
    if (marked.some(p => p.value !== next!.value)) {
      // Some sites mark every box new-password, including the current one.
      if (marked.length !== 3 || marked[1].value !== marked[2].value) return null;
      current = marked[0]; next = marked[1];
    }
    current ??= pws.find(p => !marked.includes(p) && p.value !== next!.value);
  } else {
    const un = pws.filter(p => p !== current);
    // Some sign-up forms wrongly mark their only password box current-password; the page wording decides.
    if (!un.length && current && SIGNUP.test(context) && !CHANGE.test(context) && rest.length) { next = current; current = undefined; }
    else if (un.length === 3) { if (un[1].value !== un[2].value) return null; current = un[0]; next = un[1]; }
    else if (un.length === 2 && un[0].value === un[1].value) next = un[0];
    else if (un.length === 2 && !current && CURRENT.test(un[0].hint)) { current = un[0]; next = un[1]; }
    else if (un.length === 1 && current) next = un[0];
    else if (un.length === 1 && SIGNUP.test(context) && rest.length) next = un[0];
    else if (un.length === 1 && CHANGE.test(context) && /new/i.test(un[0].hint)) next = un[0];
    else return null;
  }
  if (!next || next.value === current?.value) return null;

  return found(fields, rest, kindOf(current, context, rest), next.value);
}

const kindOf = (current: Field | undefined, context: string, rest: Field[]): Found['kind'] => current || (CHANGE.test(context) && !SIGNUP.test(context)) || (!rest.length && !SIGNUP.test(context)) ? 'change' : 'signup';

function found(fields: Field[], rest: Field[], kind: Found['kind'], password: string): Found {
  const pick = (fn: (f: Field) => boolean) => rest.find(fn)?.value.trim() ?? '';
  const email = pick(f => f.type === 'email' || /\bemail\b/.test(f.autocomplete)) || pick(f => /^\S+@\S+\.\S+$/.test(f.value.trim()));
  const phone = pick(f => f.type === 'tel' || /\btel\b/.test(f.autocomplete));
  const username = pick(f => /\busername\b/.test(f.autocomplete) && f.value.trim() !== email) || pick(f => ['text', ''].includes(f.type) && /user.?(name|id)|login|handle|nickname/i.test(f.hint) && f.value.trim() !== email);
  return { kind, username, email, phone, password };
}

/** Who is signing in, from a sign-in form. Used only to fill in the account on a later password change. */
export function identity(all: Field[]): { username: string; email: string; phone: string } | null {
  const fields = all.filter(f => f.value && !isIgnored(f)), rest = fields.filter(f => !isPassword(f));
  if (!fields.some(isPassword) || !rest.length) return null;
  const { username, email, phone } = found(fields, rest, 'signup', '');
  return username || email || phone ? { username, email, phone } : null;
}
