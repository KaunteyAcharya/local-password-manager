import { h, render, Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api, ask } from '../lib/browser';
import { useStatus, Unlock, Review, CopyButton, TotpView, matches, enableCapture, Sticker, Empty, Avatar, ThemeSwitch } from './shared';
import type { Entry, Pending, Summary } from '../vault/schema';

const openDash = (hash = '') => { void api.tabs.create({ url: api.runtime.getURL(`dashboard.html${hash}`) }); window.close(); };

function Item({ e, here }: { e: Summary; here?: boolean }) {
  const [totp, setTotp] = useState<string | null>(null), [err, setErr] = useState('');
  const field = async (k: string) => (await ask<Entry>('get', { id: e.id })).fields[k] ?? '';
  const user = e.username || e.email;
  return <li class="card">
    <div class="row"><Avatar text={e.domain || e.title} /><div class="grow"><button type="button" class="link strong plain" onClick={() => openDash(`#/entry/${e.id}`)}>{e.title}</button>
    <div class="muted">{user || e.domain}</div></div>{here && e.type === 'login' && <button type="button" class="primary small" onClick={async () => { const r = await api.runtime.sendMessage({ t: 'fill', id: e.id }); if (r?.error) setErr(r.error); else window.close(); }}>Fill</button>}</div>{err && <p class="error">{err}</p>}
    {e.type === 'login' && <div class="row wrap">
      {user && <span class="row">User <CopyButton label={`username for ${e.title}`} get={() => user} /></span>}
      <span class="row">Password <CopyButton label={`password for ${e.title}`} get={() => field('password')} /></span>
      <button type="button" class="small" aria-expanded={totp !== null} onClick={async () => setTotp(totp === null ? await field('totp') : null)}>2FA</button>
    </div>}
    {totp !== null && (totp ? <TotpView secret={totp} /> : <p class="muted">No TOTP secret saved.</p>)}
  </li>;
}

function Popup() {
  const [s, reload] = useStatus(), [list, setList] = useState<Summary[]>([]), [pending, setPending] = useState<Pending[]>([]), [q, setQ] = useState(''), [site, setSite] = useState('');
  const load = async () => { try { setList(await ask('list')); setPending(await ask('pending')); setSite(await ask('site')); } catch { /* locked meanwhile */ } };
  useEffect(() => { if (s?.unlocked) void load(); else { setList([]); setPending([]); } }, [s?.unlocked, s?.pending]);
  if (!s) return <p class="muted">Loading…</p>;
  if (!s.exists) return <div class="stack hero"><Sticker name="waving" /><h1>LocalVault</h1><p class="muted">Create your vault to get started.</p><button class="primary" onClick={() => openDash()}>Set up</button></div>;
  if (!s.unlocked) return <div class="stack"><div class="hero"><Sticker name="sleeping" size={96} /><h1>LocalVault is locked</h1></div>{s.pending > 0 && <p class="warn">{s.pending} sealed capture{s.pending > 1 ? 's' : ''} waiting. Unlock to review.</p>}<Unlock onDone={reload} /></div>;
  if (!s.recoveryConfirmed) return <div class="stack"><h1>LocalVault</h1><p>Finish saving your recovery key first.</p><button class="primary" onClick={() => openDash()}>Continue setup</button></div>;
  const found = list.filter(e => !e.deletedAt && matches(e, q)).sort((a, b) => +(b.domain === site) - +(a.domain === site) || b.updatedAt - a.updatedAt);
  return <Fragment>
    <header class="row between"><h1 class="row"><Sticker name="happy" size={30} />LocalVault</h1><div class="row"><button class="small" onClick={() => openDash()}>Dashboard</button><button class="small" onClick={async () => { await ask('lock'); await reload(); }}>Lock</button></div></header>
    {s.damaged && <p class="error" role="alert">The vault failed its integrity check. Open the dashboard.</p>}
    {!s.capture && <p class="warn">Automatic capture is off. <button class="link" onClick={async () => { await enableCapture(); await reload(); }}>Turn on</button></p>}
    {pending.length > 0 && <section aria-label="Pending captures" class="stack"><h2>Waiting for review ({pending.length})</h2>{pending.map(p => <Review key={p.id} p={p} list={list} done={async () => { await load(); await reload(); }} />)}</section>}
    <div class="field"><label for="q">Search</label><input id="q" type="search" autocomplete="off" value={q} onInput={e => setQ(e.currentTarget.value)} /></div>
    <ul class="list">{found.slice(0, 30).map(e => <Item key={e.id} e={e} here={!!site && e.domain === site} />)}</ul>
    {!found.length && (q ? <Empty name="searching" title="Nothing matches" /> : <Empty name="relaxing" title="No entries yet"><button type="button" class="link" onClick={() => openDash('#/backup/google')}>Import from Google Passwords</button></Empty>)}
    <ThemeSwitch />
  </Fragment>;
}
render(<Popup />, document.getElementById('app')!);
