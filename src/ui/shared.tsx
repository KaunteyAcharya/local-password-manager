import { h, Fragment, type ComponentChildren } from 'preact';
import { useEffect, useState, useCallback } from 'preact/hooks';
import zxcvbn from '../../vendor/zxcvbn/zxcvbn.js';
import { api, ask, SITES } from '../lib/browser';
import { parseTotp, totpCode } from '../crypto/totp';
import { TYPES, type Entry, type EntryType, type FieldDef, type Pending, type Settings, type Config, type Summary } from '../vault/schema';

export interface Status { exists: boolean; unlocked: boolean; recoveryConfirmed: boolean; pending: number; damaged: boolean; unreadable: number; settings: Settings | null; config: Config; capture: boolean; kdf: { memKiB: number; iterations: number } | null }

export function useStatus(): [Status | null, () => Promise<void>] {
  const [s, set] = useState<Status | null>(null);
  const load = useCallback(async () => { try { set(await ask<Status>('status')); } catch { /* worker restarting */ } }, []);
  useEffect(() => {
    void load();
    const on = (m: any, sender: chrome.runtime.MessageSender) => { if (sender.id === api.runtime.id && m?.t === 'changed') void load(); };
    api.runtime.onMessage.addListener(on);
    const t = setInterval(load, 5000);
    return () => { clearInterval(t); api.runtime.onMessage.removeListener(on); };
  }, []);
  return [s, load];
}

/** Runs an async action with busy and error state. */
export function useAction(): { busy: boolean; error: string; run: (fn: () => Promise<unknown>) => Promise<void> } {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return { busy, error, run: async fn => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } } };
}
export const ErrorText = ({ text }: { text: string }) => <p role="alert" class="error" hidden={!text}>{text}</p>;

export const passwordScore = (pw: string, ctx: string[] = []) => zxcvbn(pw.slice(0, 100), ctx).score;

export async function copy(text: string) {
  await navigator.clipboard.writeText(text);
  await ask('clipboard');
}
export function CopyButton({ label, get }: { label: string; get: () => Promise<string> | string }) {
  const [msg, setMsg] = useState('');
  return <button type="button" class="small" aria-label={`Copy ${label}`} onClick={async () => {
    try { await copy(await get()); setMsg('Copied'); } catch { setMsg('Failed'); }
    setTimeout(() => setMsg(''), 1500);
  }}><span aria-live="polite">{msg || 'Copy'}</span></button>;
}

export const enableCapture = () => api.permissions.request({ origins: SITES });

export function PasswordInput({ id, label, value, onInput, autofocus }: { id: string; label: string; value: string; onInput: (v: string) => void; autofocus?: boolean }) {
  const [show, setShow] = useState(false);
  return <div class="field"><label for={id}>{label}</label><div class="row">
    <input id={id} type={show ? 'text' : 'password'} autocomplete="off" spellcheck={false} autofocus={autofocus} value={value} onInput={e => onInput(e.currentTarget.value)} />
    <button type="button" class="small" aria-label={show ? `Hide ${label}` : `Show ${label}`} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
  </div></div>;
}

export function Unlock({ onDone }: { onDone: () => void }) {
  const [rec, setRec] = useState(false), [secret, setSecret] = useState(''), a = useAction();
  return <form class="stack" onSubmit={e => { e.preventDefault(); void a.run(async () => { await ask('unlock', { kind: rec ? 'recovery' : 'master', secret }); setSecret(''); onDone(); }); }}>
    <PasswordInput key={String(rec)} id="unlock" label={rec ? 'Recovery key' : 'Master password'} value={secret} onInput={setSecret} autofocus />
    <ErrorText text={a.error} />
    <button class="primary" disabled={a.busy || !secret}>{a.busy ? 'Unlocking…' : 'Unlock'}</button>
    <button type="button" class="link" onClick={() => { setRec(!rec); setSecret(''); }}>{rec ? 'Use master password' : 'Use recovery key'}</button>
  </form>;
}

export function TotpView({ secret }: { secret: string }) {
  const [v, set] = useState<{ code: string; left: number } | null>(null), [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    const tick = async () => { try { const c = await totpCode(parseTotp(secret)); if (live) { set(c); setErr(''); } } catch (e) { if (live) { set(null); setErr((e as Error).message); } } };
    void tick();
    const t = setInterval(tick, 1000);
    return () => { live = false; clearInterval(t); };
  }, [secret]);
  if (err) return <p class="error">{err}</p>;
  if (!v) return null;
  return <div class="row"><span class="totp">{v.code}</span><span class="muted">{v.left}s</span><CopyButton label="2FA code" get={() => v.code} /></div>;
}

const SETS = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!#$%&*+-=?@^_'];
/** Random password with every character class, drawn without modulo bias. */
export function generatePassword(length = 20): string {
  const all = SETS.join(''), pick = (set: string) => { const lim = 256 - (256 % set.length), b = new Uint8Array(1); do crypto.getRandomValues(b); while (b[0] >= lim); return set[b[0] % set.length]; };
  for (;;) { const p = Array.from({ length }, () => pick(all)).join(''); if (SETS.every(s => [...p].some(c => s.includes(c)))) return p; }
}

function FieldInput({ def, value, set }: { def: FieldDef; value: string; set: (v: string) => void }) {
  const id = `f-${def.key}`;
  if (def.key === 'password') return <div class="stack tight"><PasswordInput id={id} label={def.label} value={value} onInput={set} /><div class="row"><button type="button" class="small" onClick={() => set(generatePassword())}>Generate strong password</button>{value && <span class="muted">{['Very weak', 'Weak', 'Fair', 'Good', 'Strong'][passwordScore(value)]}</span>}</div></div>;
  if (def.secret && !def.multi) return <PasswordInput id={id} label={def.label} value={value} onInput={set} />;
  return <div class="field"><label for={id}>{def.label}</label>{def.multi
    ? <textarea id={id} rows={3} value={value} autocomplete="off" spellcheck={false} onInput={e => set(e.currentTarget.value)} />
    : <input id={id} type={def.kind === 'date' ? 'date' : 'text'} autocomplete="off" spellcheck={false} value={value} onInput={e => set(e.currentTarget.value)} />}</div>;
}

export type Draft = Pick<Entry, 'type' | 'title' | 'fields' | 'tags' | 'notes'> & { id?: string };

export function EntryForm({ draft, onSave, onCancel, compact }: { draft: Draft; onSave: (d: Draft) => Promise<unknown>; onCancel: () => void; compact?: boolean }) {
  const [d, setD] = useState(draft), [tags, setTags] = useState(draft.tags.join(', ')), [ok, setOk] = useState(false), a = useAction();
  const t = TYPES[d.type];
  const shown = compact ? t.fields.filter(f => ['url', 'username', 'email', 'phone', 'password'].includes(f.key)) : t.fields;
  const needsOk = !!t.warn && !draft.id;
  return <form class="stack" onSubmit={e => { e.preventDefault(); void a.run(() => onSave({ ...d, title: d.title.trim() || 'Untitled', tags: tags.split(',').map(x => x.trim()).filter(Boolean) })); }}>
    {t.warn && <p class="warn">{t.warn}</p>}
    <div class="field"><label for="title">Title</label><input id="title" required value={d.title} autocomplete="off" onInput={e => setD({ ...d, title: e.currentTarget.value })} /></div>
    {shown.map(f => <FieldInput key={f.key} def={f} value={d.fields[f.key] ?? ''} set={v => setD(c => ({ ...c, fields: { ...c.fields, [f.key]: v } }))} />)}
    {!compact && <div class="field"><label for="tags">Tags, separated by commas</label><input id="tags" value={tags} autocomplete="off" onInput={e => setTags(e.currentTarget.value)} /></div>}
    <div class="field"><label for="notes">Notes</label><textarea id="notes" rows={compact ? 2 : 4} value={d.notes} onInput={e => setD({ ...d, notes: e.currentTarget.value })} /></div>
    {needsOk && <label class="check"><input type="checkbox" checked={ok} onChange={e => setOk(e.currentTarget.checked)} /> I understand the risk and want to store this card</label>}
    <ErrorText text={a.error} />
    <div class="row"><button class="primary" disabled={a.busy || (needsOk && !ok)}>Save</button><button type="button" onClick={onCancel}>{compact ? 'Discard' : 'Cancel'}</button></div>
  </form>;
}

const mask = (def: FieldDef, v: string) => def.key === 'number' || def.key === 'account' ? `•••• ${v.slice(-4)}` : '••••••••••';
export function SecretValue({ def, value }: { def: FieldDef; value: string }) {
  const [show, setShow] = useState(false);
  return <div class="row wrap"><span class="value">{def.secret && !show ? mask(def, value) : value}</span>
    {def.secret && <button type="button" class="small" aria-label={`${show ? 'Hide' : 'Reveal'} ${def.label}`} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Reveal'}</button>}
    <CopyButton label={def.label} get={() => value} /></div>;
}

export function EntryView({ entry }: { entry: Entry }) {
  const defs = TYPES[entry.type].fields, def = (k: string): FieldDef => defs.find(d => d.key === k) ?? { key: k, label: k === 'notes' ? 'Notes' : k, secret: true };
  return <Fragment>
    {entry.fields.totp && <div class="field"><span class="label">Current 2FA code</span><TotpView secret={entry.fields.totp} /></div>}
    {defs.filter(d => entry.fields[d.key]).map(d => <div class="field" key={d.key}><span class="label">{d.label}</span>{d.key === 'url' && /^https?:/i.test(entry.fields.url) ? <div class="row wrap"><a class="value" href={entry.fields.url} target="_blank" rel="noopener noreferrer">{entry.fields.url}</a><CopyButton label={d.label} get={() => entry.fields.url} /></div> : <SecretValue def={d} value={entry.fields[d.key]} />}</div>)}
    {entry.notes && <div class="field"><span class="label">Notes</span><p class="pre">{entry.notes}</p></div>}
    {entry.tags.length > 0 && <p class="muted">Tags: {entry.tags.join(', ')}</p>}
    <p class="muted">Saved {new Date(entry.createdAt).toLocaleString()}. Updated {new Date(entry.updatedAt).toLocaleString()}.</p>
    {entry.history.length > 0 && <details><summary>History ({entry.history.length})</summary>
      {[...entry.history].reverse().map((x, i) => <div class="field" key={i}><span class="label">{def(x.field).label}, replaced {new Date(x.at).toLocaleString()}</span><SecretValue def={def(x.field)} value={x.value} /></div>)}
    </details>}
  </Fragment>;
}

export function Review({ p, list, done }: { p: Pending; list: Summary[]; done: () => void }) {
  const same = list.filter(e => e.type === 'login' && !e.deletedAt && e.domain === p.domain);
  const who = [p.username, p.email].filter(Boolean).map(x => x.toLowerCase());
  const hits = same.filter(e => who.includes(e.username.toLowerCase()) || who.includes(e.email.toLowerCase()));
  const [target, setTarget] = useState(hits.length === 1 ? hits[0].id : p.kind === 'change' && same.length === 1 ? same[0].id : '');
  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    let live = true;
    setDraft(null);
    void (async () => {
      const today = new Date(p.at).toISOString().slice(0, 10);
      if (!target) { setDraft({ type: 'login', title: p.domain, tags: [], notes: '', fields: { url: p.url, username: p.username, email: p.email, phone: p.phone, password: p.password, passwordChanged: today, ...(p.kind === 'signup' ? { accountCreated: today } : {}) } }); return; }
      const e = await ask<Entry>('get', { id: target });
      if (live) setDraft({ ...e, fields: { ...e.fields, ...Object.fromEntries((['username', 'email', 'phone'] as const).filter(k => p[k] && !e.fields[k]).map(k => [k, p[k]])), password: p.password, passwordChanged: today } });
    })().catch(() => {});
    return () => { live = false; };
  }, [target]);
  return <article class="card stack review">
    <div class="row"><Sticker name="storing" size={56} /><div><strong>{p.kind === 'signup' ? 'New account' : 'Password change'} on {p.domain}</strong><div class="muted">{p.url}<br />{new Date(p.at).toLocaleString()}</div></div></div>
    {p.url.startsWith('http:') && <p class="warn">This page was not encrypted (http).</p>}
    {p.frame && <p class="warn">This form was inside a frame on {p.topUrl || 'another page'}.</p>}
    {same.length > 0 && <div class="field"><label for={`t-${p.id}`}>Save to</label><select id={`t-${p.id}`} value={target} onChange={e => setTarget(e.currentTarget.value)}>
      <option value="">A new entry</option>{same.map(e => <option key={e.id} value={e.id}>Update: {e.title} ({e.username || e.email || 'no username'})</option>)}</select></div>}
    {draft && <EntryForm key={target} compact draft={draft} onCancel={async () => { await ask('discardPending', { id: p.id }); done(); }} onSave={async d => { await ask('savePending', { id: p.id, entry: d }); done(); }} />}
    <button type="button" class="link" onClick={async () => { await ask('neverSave', { domain: p.domain }); done(); }}>Never save for {p.domain}</button>
  </article>;
}

export const typeLabel = (t: EntryType) => TYPES[t].label;
export function matches(e: Summary, q: string) {
  const hay = [e.title, e.domain, e.url, e.username, e.email, e.phone, e.plan, ...e.tags].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every(w => hay.includes(w));
}

export type StickerName = 'waving' | 'sleeping' | 'locked' | 'searching' | 'relaxing' | 'storing' | 'celebrate' | 'processing' | 'error' | 'thinking' | 'reading' | 'typing' | 'idle' | 'saved' | 'sad' | 'happy';
/** Decorative mascot; hidden from screen readers. */
export const Sticker = ({ name, size = 120 }: { name: StickerName; size?: number }) => <img class="sticker" src={`stickers/${name}.png`} alt="" width={size} height={size} draggable={false} />;

/** Empty or info state with a mascot. */
export const Empty = ({ name, title, children }: { name: StickerName; title: string; children?: ComponentChildren }) => <div class="empty"><Sticker name={name} size={110} /><p class="strong">{title}</p>{children && <div class="muted">{children}</div>}</div>;

/** Letter avatar coloured from the site name, since logos cannot be fetched offline. */
export function Avatar({ text }: { text: string }) {
  const t = (text || '?').replace(/^www\./, ''), k = [...t].reduce((n, c) => n + c.charCodeAt(0), 0) % 8;
  return <span class={`avatar a${k}`} aria-hidden="true">{t[0].toUpperCase()}</span>;
}

const PATHS: Record<string, string> = {
  entries: 'M4 6h16M4 12h16M4 18h10', pending: 'M12 3v12m-5-5 5 5 5-5M5 21h14', inventory: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  health: 'M3 12h4l3-7 4 14 3-7h4', recovery: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', backup: 'M4 7h16v13H4zM8 7V4h8v3M9 13h6',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2', proof: 'M9 12l2 2 4-4M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  renewals: 'M4 6h16v14H4zM4 10h16M8 3v5m8-5v5', lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', plus: 'M12 5v14M5 12h14', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5',
};
export const Icon = ({ name }: { name: string }) => <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d={PATHS[name]} /></svg>;

type Theme = 'system' | 'light' | 'dark';
const readTheme = (): Theme => { try { const t = localStorage.getItem('theme'); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; } };
const applyTheme = (t: Theme) => { if (t === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; };
applyTheme(readTheme());
// Keeps the popup and every dashboard tab in step.
addEventListener('storage', e => { if (e.key === 'theme') applyTheme(readTheme()); });
export function ThemeSwitch() {
  const [t, set] = useState<Theme>(readTheme());
  const pick = (v: Theme) => { try { localStorage.setItem('theme', v); } catch { /* private mode */ } applyTheme(v); set(v); };
  return <div class="theme" role="group" aria-label="Theme">{(['light', 'dark', 'system'] as Theme[]).map(v => <button key={v} type="button" aria-pressed={t === v} onClick={() => pick(v)}>{v === 'light' ? 'Light' : v === 'dark' ? 'Dark' : 'Auto'}</button>)}</div>;
}
