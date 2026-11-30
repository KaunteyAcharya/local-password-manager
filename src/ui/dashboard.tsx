import { h, render, Fragment, type ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { encodeQR } from '../qr/qr';
import { makeFrames, QR_ECL, QR_VERSION } from '../qr/transfer';
import { api, ask, SITES } from '../lib/browser';
import { domainOf } from '../lib/domain';
import { normalizeRecovery } from '../crypto/crypto';
import { health, type Health, type Issue } from '../vault/health';
import { useStatus, useAction, Unlock, Review, EntryForm, EntryView, ErrorText, PasswordInput, passwordScore, enableCapture, matches, typeLabel, Sticker, Empty, Avatar, Icon, ThemeSwitch, type Draft, type Status } from './shared';
import { TYPES, IMPORTED, type Entry, type EntryType, type Pending, type Settings, type Summary } from '../vault/schema';

interface Ctx { s: Status; list: Summary[]; reload: () => Promise<void> }
declare global { interface Window { LOCALVAULT_BUILD?: { hash: string; target: string } } }

const go = (p: string) => { location.hash = `#/${p}`; };
const download = (name: string, text: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
};

function Meter({ pw }: { pw: string }) {
  const score = pw ? passwordScore(pw, ['localvault']) : 0;
  return <div><meter min={0} max={4} low={2} high={3} optimum={4} value={score} aria-label="Password strength" /> <span class="muted" aria-live="polite">{pw ? ['Very weak', 'Weak', 'Fair', 'Good', 'Strong'][score] : ''}</span></div>;
}
function Memory({ value, set }: { value: number; set: (n: number) => void }) {
  return <details><summary>Advanced: key derivation</summary><div class="field"><label for="mem">Memory used for each unlock</label>
    <select id="mem" value={value} onChange={e => set(+e.currentTarget.value)}><option value={65536}>64 MB (recommended)</option><option value={131072}>128 MB</option><option value={262144}>256 MB</option></select>
    <span class="muted">Iterations are measured on this computer so an unlock takes about 0.6 seconds.</span></div></details>;
}

function RecoveryKey({ value, onDone }: { value: string; onDone: () => void }) {
  const [check, setCheck] = useState(''), a = useAction(), last = normalizeRecovery(value).slice(-8);
  return <section class="stack narrow">
    <div class="hero"><Sticker name="locked" /><h1>Save your recovery key</h1></div>
    <div class="card print-page"><h2>LocalVault recovery key</h2><p class="recovery">{value}</p><p>Created {new Date().toLocaleDateString()}. Anyone with this key and your computer or a backup can open your vault. Keep it somewhere safe and offline.</p></div>
    <p class="warn">If you lose both your master password and this key, nobody can recover your data. That is by design.</p>
    <button onClick={() => window.print()}>Print this page</button>
    <form class="stack" onSubmit={e => { e.preventDefault(); void a.run(async () => { if (normalizeRecovery(check) !== last) throw new Error('Those characters do not match'); await ask('confirmRecovery'); onDone(); }); }}>
      <div class="field"><label for="rk">Type the last 8 characters of the key you saved</label><input id="rk" autocomplete="off" spellcheck={false} value={check} onInput={e => setCheck(e.currentTarget.value)} /></div>
      <ErrorText text={a.error} /><button class="primary" disabled={a.busy || !check}>I saved it</button>
    </form>
  </section>;
}

function Setup({ onKey }: { onKey: (k: string) => void }) {
  const [pw, setPw] = useState(''), [again, setAgain] = useState(''), [mem, setMem] = useState(65536), a = useAction();
  const strong = pw.length >= 10 && passwordScore(pw, ['localvault']) >= 3;
  return <section class="stack narrow">
    <div class="hero"><Sticker name="waving" /><h1>Set up LocalVault</h1><p class="muted">Your passwords, encrypted and kept on this computer.</p></div>
    <ul><li>Everything you save is encrypted on this computer. Nothing is sent anywhere.</li><li>Your master password unlocks the vault. It is never stored.</li><li>Captures wait for your approval. Nothing is saved without it.</li><li>It cannot protect you from malware on this computer or someone who knows your master password.</li></ul>
    <form class="stack" onSubmit={e => { e.preventDefault(); void a.run(async () => { if (pw !== again) throw new Error('The passwords do not match'); onKey(await ask('setup', { password: pw, memKiB: mem })); }); }}>
      <PasswordInput id="pw" label="Master password" value={pw} onInput={setPw} autofocus /><Meter pw={pw} />
      <p class="muted">At least 10 characters and rated Good. Four or more random words work well.</p>
      <PasswordInput id="pw2" label="Master password again" value={again} onInput={setAgain} />
      <Memory value={mem} set={setMem} />
      <ErrorText text={a.error} /><button class="primary" disabled={a.busy || !strong || !again}>{a.busy ? 'Creating vault…' : 'Create vault'}</button>
    </form>
  </section>;
}

function NewRecovery({ onKey }: { onKey: (k: string) => void }) {
  const [pw, setPw] = useState(''), [rec, setRec] = useState(false), a = useAction();
  return <section class="stack narrow"><div class="hero"><Sticker name="thinking" /><h1>Recovery key not confirmed</h1></div><p>You have not confirmed saving your recovery key. Create a new one to continue. Any earlier key stops working for this vault.</p>
    <form class="stack" onSubmit={e => { e.preventDefault(); void a.run(async () => onKey(await ask('rekey', { secret: pw, useRecovery: rec, recovery: true }))); }}>
      <PasswordInput id="pw" label={rec ? 'Current recovery key' : 'Master password'} value={pw} onInput={setPw} /><ErrorText text={a.error} /><button class="primary" disabled={a.busy || !pw}>Create recovery key</button>
      <button type="button" class="link" onClick={() => { setRec(!rec); setPw(''); }}>{rec ? 'Use master password' : 'Use current recovery key'}</button></form></section>;
}

function ScoreCard({ h: hs, n }: { h: Health; n: number }) {
  if (!n) return null;
  const ids = (k: Exclude<keyof Health, 'groups'>) => new Set(hs[k].map(i => i.id)).size;
  const [reused, weak, old, no2fa, dup] = [ids('reused'), ids('weak'), ids('old'), ids('no2fa'), hs.groups.length];
  const score = Math.max(0, Math.round(100 - (100 * (reused * 30 + weak * 30 + old * 10 + no2fa * 10)) / (n * 80)));
  const parts = [[weak, 'weak'], [reused, 'reused'], [old, 'old'], [dup, dup === 1 ? 'duplicate' : 'duplicates'], [no2fa, 'without 2FA']].filter(([x]) => x).map(([x, l]) => `${x} ${l}`);
  return <a class="score card" href="#/health"><span class={`ring ${score >= 80 ? 'good' : score >= 50 ? 'fair' : 'poor'}`}>{score}</span><span><span class="strong">Vault health</span><span class="muted sub">{parts.length ? parts.join(' · ') : 'Everything looks good'}</span></span><span class="muted">View checks ›</span></a>;
}

type Sort = 'name' | 'site' | 'new' | 'updated';
const SORTS: Record<Sort, [string, (a: Summary, b: Summary) => number]> = {
  name: ['Name', (a, b) => a.title.localeCompare(b.title)],
  site: ['Site, grouped', (a, b) => (a.domain || a.title).localeCompare(b.domain || b.title) || a.title.localeCompare(b.title)],
  new: ['Newest first', (a, b) => b.createdAt - a.createdAt],
  updated: ['Recently changed', (a, b) => b.updatedAt - a.updatedAt],
};
const isMail = (s: string) => /^\S+@\S+\.\S+$/.test(s.trim());

function Entries({ c }: { c: Ctx }) {
  const [q, setQ] = useState(''), [type, setType] = useState(''), [trash, setTrash] = useState(false), [add, setAdd] = useState<EntryType>('login'), [sel, setSel] = useState(''), [mail, setMail] = useState(''), [fillMail, setFillMail] = useState(''), [hl, setHl] = useState<Health | null>(null), k = useAction();
  const [sort, setSort] = useState<Sort>(() => { try { return (localStorage.getItem('sort') as Sort) || 'name'; } catch { return 'name'; } });
  const [picked, setPicked] = useState<Set<string>>(new Set()), [bulkMail, setBulkMail] = useState(''), [bulkTag, setBulkTag] = useState(''), [msg, setMsg] = useState('');
  useEffect(() => { ask<Entry[]>('all').then(all => setHl(health(all, passwordScore, domainOf)), () => {}); }, [c.list]);
  useEffect(() => { try { localStorage.setItem('sort', sort); } catch { /* private mode */ } }, [sort]);
  const mailOf = (e: Summary) => (e.email || (isMail(e.username) ? e.username : '')).toLowerCase();
  const live = c.list.filter(e => !e.deletedAt), mails = [...new Set(live.map(mailOf).filter(Boolean))].sort(), noMail = live.filter(e => e.type === 'login' && !mailOf(e));
  const rows = c.list.filter(e => !!e.deletedAt === trash && (!type || e.type === type) && (!mail || (mail === '-' ? e.type === 'login' && !mailOf(e) : mailOf(e) === mail)) && matches(e, q)).sort(SORTS[sort][1]);
  const opts = (Object.keys(TYPES) as EntryType[]).map(t => <option key={t} value={t}>{typeLabel(t)}</option>);
  const own = rows.filter(e => !e.imported), imported = rows.filter(e => e.imported), mine = new Set(c.list.filter(e => !e.imported && !e.deletedAt && e.domain).map(e => e.domain));
  const grouped = imported.length > 0 && !trash, order = grouped ? [...own, ...imported] : rows;
  const pickedRows = order.filter(e => picked.has(e.id));

  const edit = (list: Summary[], fn: (e: Entry) => Entry) => k.run(async () => {
    for (const s of list) await ask('save', { entry: fn(await ask<Entry>('get', { id: s.id })) });
    await c.reload();
  });
  const keep = (list: Summary[]) => edit(list, e => ({ ...e, tags: e.tags.filter(t => !t.startsWith(IMPORTED)), fields: { ...e.fields, ...(e.type === 'login' && !e.fields.passwordChanged ? { passwordChanged: new Date(e.createdAt).toISOString().slice(0, 10) } : {}) } }));
  const drop = (list: Summary[]) => k.run(async () => { for (const s of list) await ask('trash', { id: s.id, deleted: true }); if (list.some(s => s.id === sel)) setSel(''); setPicked(new Set()); await c.reload(); });
  const login = (e: Summary) => k.run(async () => { await ask('login', { id: e.id }); });
  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // Keyboard: / searches, arrow keys move through the list, Escape closes the details.
  useEffect(() => {
    const f = (ev: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((ev.target as HTMLElement).tagName);
      if (ev.key === '/' && !typing) { ev.preventDefault(); document.getElementById('q')?.focus(); return; }
      if (ev.key === 'Escape') { if (typing) (ev.target as HTMLElement).blur(); else setSel(''); return; }
      if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && !typing && order.length) {
        ev.preventDefault();
        const i = order.findIndex(e => e.id === sel), next = order[Math.max(0, Math.min(order.length - 1, i < 0 ? 0 : i + (ev.key === 'ArrowDown' ? 1 : -1)))];
        setSel(next.id); document.getElementById(`row-${next.id}`)?.scrollIntoView({ block: 'nearest' });
      }
    };
    addEventListener('keydown', f); return () => removeEventListener('keydown', f);
  }, [order, sel]);

  const row = (e: Summary) => {
    const web = e.type === 'login' && /^https?:/i.test(e.url) && !e.deletedAt;
    return <li key={e.id} id={`row-${e.id}`} class={`row-item${sel === e.id ? ' selected' : ''}`}>
      <input type="checkbox" class="pick" aria-label={`Select ${e.title}`} checked={picked.has(e.id)} onChange={() => toggle(e.id)} />
      <a class="entry" href={`#/entry/${e.id}`} onClick={ev => { if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return; ev.preventDefault(); setSel(e.id); }}><Avatar text={e.domain || e.title} /><span class="grow"><span class="strong">{e.title}</span><span class="muted sub">{e.username || e.email || e.domain || typeLabel(e.type)}</span></span>
        {e.imported && mine.has(e.domain) ? <span class="pill clash">Also in LocalVault</span> : e.type !== 'login' && <span class="pill">{typeLabel(e.type)}</span>}</a>
      <span class="row-actions">
        {e.imported && !e.deletedAt && <Fragment><button class="small primary" disabled={k.busy} onClick={() => keep([e])}>Keep</button><button class="small" disabled={k.busy} aria-label={`Delete ${e.title}`} onClick={() => drop([e])}>Delete</button></Fragment>}
        {web && <button class="small" title="Opens the site in a new tab, fills in this login and presses sign in" onClick={() => login(e)}>Log in</button>}
        <button class="small" onClick={() => setSel(e.id)}>Details</button>
      </span></li>;
  };
  const list = (items: Summary[]) => <ul class="list rows">{items.flatMap((e, i) => sort === 'site' && (i === 0 || items[i - 1].domain !== e.domain)
    ? [<li key={`h-${e.domain}-${i}`} class="site-head">{e.domain || 'No website'} <span class="muted">({items.filter(x => x.domain === e.domain).length})</span></li>, row(e)] : [row(e)])}</ul>;

  return <div class={sel ? 'split' : ''}><section class="stack"><h1>{trash ? 'Trash' : 'Entries'}</h1>
    {!trash && hl && <ScoreCard h={hl} n={c.list.filter(e => e.type === 'login' && !e.deletedAt).length} />}
    <div class="row wrap end"><div class="field grow"><label for="q">Search <kbd>/</kbd></label><input id="q" type="search" autocomplete="off" value={q} onInput={e => setQ(e.currentTarget.value)} /></div>
      <div class="field"><label for="mail">Email</label><select id="mail" value={mail} onChange={e => setMail(e.currentTarget.value)}><option value="">All emails</option>{mails.map(m => <option key={m} value={m}>{m} ({live.filter(e => mailOf(e) === m).length})</option>)}{noMail.length > 0 && <option value="-">No email ({noMail.length})</option>}</select></div>
      <div class="field"><label for="type">Type</label><select id="type" value={type} onChange={e => setType(e.currentTarget.value)}><option value="">All</option>{opts}</select></div>
      <div class="field"><label for="sort">Sort</label><select id="sort" value={sort} onChange={e => setSort(e.currentTarget.value as Sort)}>{(Object.keys(SORTS) as Sort[]).map(s => <option key={s} value={s}>{SORTS[s][0]}</option>)}</select></div>
      <div class="field"><label for="add">Add</label><div class="row"><select id="add" value={add} onChange={e => setAdd(e.currentTarget.value as EntryType)}>{opts}</select><button class="primary" onClick={() => go(`new/${add}`)}>Add</button></div></div>
      <label class="check"><input type="checkbox" checked={trash} onChange={e => { setTrash(e.currentTarget.checked); setPicked(new Set()); }} /> Show trash</label></div>
    <ErrorText text={k.error} />
    {mail === '-' && rows.length > 0 && !trash && <div class="card stack"><p>These {rows.length} logins have no email saved, only a username. If you know which email they belong to, add it to all of them at once, or select some below and use the bar that appears.</p>
      <div class="row wrap end"><div class="field grow"><label for="fm">Email to add</label><input id="fm" list="known-mails" type="email" autocomplete="off" value={fillMail} onInput={e => setFillMail(e.currentTarget.value)} /></div>
        <button class="primary" disabled={k.busy || !isMail(fillMail)} onClick={() => { const m = fillMail.trim(); void edit(rows, e => ({ ...e, fields: { ...e.fields, email: m } })).then(() => { setFillMail(''); setMail(m.toLowerCase()); }); }}>Add to all {rows.length}</button></div></div>}
    <datalist id="known-mails">{mails.map(m => <option key={m} value={m} />)}</datalist>
    {order.length > 0 && <div class="bulk row wrap">
      <label class="check"><input type="checkbox" checked={pickedRows.length === order.length} onChange={e => setPicked(e.currentTarget.checked ? new Set(order.map(x => x.id)) : new Set())} /> {pickedRows.length ? `${pickedRows.length} selected` : 'Select all'}</label>
      {pickedRows.length > 0 && <Fragment>
        {!trash && <button class="small danger" disabled={k.busy} onClick={() => drop(pickedRows)}>Move to trash</button>}
        {pickedRows.some(e => e.imported) && <button class="small" disabled={k.busy} onClick={() => keep(pickedRows.filter(e => e.imported))}>Keep imported</button>}
        <span class="row"><input class="mini" list="known-mails" placeholder="Email" aria-label="Email to add to selected" value={bulkMail} onInput={e => setBulkMail(e.currentTarget.value)} /><button class="small" disabled={k.busy || !isMail(bulkMail)} onClick={() => { const m = bulkMail.trim(); void edit(pickedRows, e => ({ ...e, fields: { ...e.fields, email: m } })).then(() => { setBulkMail(''); setMsg(`Email added to ${pickedRows.length}.`); }); }}>Set email</button></span>
        <span class="row"><input class="mini" placeholder="Tag" aria-label="Tag to add to selected" value={bulkTag} onInput={e => setBulkTag(e.currentTarget.value)} /><button class="small" disabled={k.busy || !bulkTag.trim()} onClick={() => { const t = bulkTag.trim(); void edit(pickedRows, e => ({ ...e, tags: [...new Set([...e.tags, t])] })).then(() => { setBulkTag(''); setMsg(`Tag added to ${pickedRows.length}.`); }); }}>Add tag</button></span>
        <button class="small" onClick={() => setPicked(new Set())}>Clear</button>
      </Fragment>}
      <span class="muted" role="status">{msg}</span></div>}
    {rows.length > 0 && (grouped ? <Fragment>
      <div class="group-head"><h2>Saved in LocalVault <span class="muted">({own.length})</span></h2></div>
      {own.length ? list(own) : <p class="muted">Nothing saved here yet.</p>}
      <div class="group-head"><h2>Imported <span class="muted">({imported.length})</span></h2><div class="row"><button class="small" onClick={() => keep(imported.filter(e => !mine.has(e.domain)))}>Keep all new sites</button><button class="small" onClick={() => keep(imported)}>Keep all</button></div></div>
      <p class="muted">These came from {[...new Set(imported.map(e => e.imported))].join(', ')}. Keep the ones you still use and delete the rest. Rows marked <span class="pill clash">Also in LocalVault</span> have a login for the same site above.</p>
      {list(imported)}
    </Fragment> : list(rows))}
    {!rows.length && (q || type || mail ? <Empty name="searching" title="Nothing matches">Try another search or filter.</Empty> : trash ? <Empty name="relaxing" title="Trash is empty" /> : <Empty name="relaxing" title="No entries yet">Create an account on any site and LocalVault will offer to save it, or add one above. Already using Chrome? <a href="#/backup/google">Move your passwords from Google</a>.</Empty>)}
    <p class="muted keys"><kbd>/</kbd> search · <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Esc</kbd> close · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> opens the popup from any tab</p></section>
    {sel && <aside class="drawer" aria-label="Entry details"><EntryPage key={sel} c={c} id={sel} onClose={() => setSel('')} /></aside>}</div>;
}

function EntryPage({ c, id, onClose }: { c: Ctx; id: string; onClose?: () => void }) {
  const [e, setE] = useState<Entry | null>(null), [edit, setEdit] = useState(false), [purge, setPurge] = useState(false), a = useAction();
  const load = async () => setE(await ask('get', { id }));
  useEffect(() => { setE(null); setEdit(false); setPurge(false); void a.run(load); }, [id]);
  if (!e) return <ErrorText text={a.error} />;
  const trash = (deleted: boolean) => a.run(async () => { await ask('trash', { id, deleted }); await c.reload(); await load(); });
  return <section class="stack narrow">{onClose ? <div class="row between"><a href={`#/entry/${id}`}>Open full page</a><button type="button" class="small" onClick={onClose} aria-label="Close">Close</button></div> : <a href="#/entries">Back to entries</a>}<h1>{e.title}</h1><p class="muted">{typeLabel(e.type)}{e.deletedAt ? ', in trash' : ''}</p>
    {edit ? <EntryForm draft={e} onCancel={() => setEdit(false)} onSave={async d => { await ask('save', { entry: d }); await c.reload(); await load(); setEdit(false); }} /> : <Fragment>
      <EntryView entry={e} /><ErrorText text={a.error} />
      <div class="row wrap">{e.deletedAt ? <Fragment><button onClick={() => trash(false)}>Restore</button>{purge ? <button class="danger" onClick={() => a.run(async () => { await ask('purge', { id }); await c.reload(); if (onClose) onClose(); else go('entries'); })}>Delete forever, including history</button> : <button onClick={() => setPurge(true)}>Delete forever…</button>}</Fragment>
        : <Fragment><button class="primary" onClick={() => setEdit(true)}>Edit</button><button onClick={() => trash(true)}>Move to trash</button></Fragment>}</div></Fragment>}
  </section>;
}

function NewEntry({ c, type }: { c: Ctx; type: string }) {
  if (!Object.hasOwn(TYPES, type)) return <p>Unknown type.</p>;
  const draft: Draft = { type: type as EntryType, title: '', fields: {}, tags: [], notes: '' };
  return <section class="stack narrow"><h1>New {typeLabel(draft.type).toLowerCase()}</h1><EntryForm draft={draft} onCancel={() => go('entries')} onSave={async d => { const e = await ask<Entry>('save', { entry: d }); await c.reload(); go(`entry/${e.id}`); }} /></section>;
}

function PendingPage({ c }: { c: Ctx }) {
  const [items, set] = useState<Pending[]>([]);
  const load = async () => set(await ask('pending'));
  useEffect(() => { void load(); }, [c.s.pending]);
  return <section class="stack narrow"><h1>Waiting for review</h1>{items.map(p => <Review key={p.id} p={p} list={c.list} done={async () => { await load(); await c.reload(); }} />)}{!items.length && <Empty name="idle" title="All caught up">No captures are waiting for review.</Empty>}</section>;
}

function Table({ head, rows }: { head: string[]; rows: ComponentChildren[][] }) {
  return <div class="scroll"><table><thead><tr>{head.map(x => <th scope="col" key={x}>{x}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((x, j) => <td key={j}>{x}</td>)}</tr>)}</tbody></table></div>;
}

function Inventory({ c }: { c: Ctx }) {
  const rows = c.list.filter(e => e.type === 'login' && !e.deletedAt).sort((a, b) => (a.domain || a.title).localeCompare(b.domain || b.title));
  return <section class="stack"><h1>Account inventory</h1><p>{rows.length} account{rows.length === 1 ? '' : 's'} on {new Set(rows.map(r => r.domain).filter(Boolean)).size} sites.</p>
    <Table head={['Site', 'Account', 'Username', 'Email', 'Phone', 'Plan', 'Created']} rows={rows.map(e => [e.domain, <a href={`#/entry/${e.id}`}>{e.title}</a>, e.username, e.email, e.phone, e.plan, e.accountCreated || new Date(e.createdAt).toISOString().slice(0, 10)])} /></section>;
}

const CHECKS: [Exclude<keyof Health, 'groups'>, string][] = [['reused', 'Reused passwords'], ['weak', 'Weak passwords'], ['old', 'Old passwords'], ['no2fa', 'No 2FA recorded'], ['noRecovery', 'No recovery details'], ['duplicate', 'Possible duplicates'], ['stale', 'Possibly unused accounts']];
function HealthPage({ c }: { c: Ctx }) {
  const [r, set] = useState<Health | null>(null), a = useAction();
  const load = () => a.run(async () => set(health(await ask<Entry[]>('all'), passwordScore, domainOf)));
  useEffect(() => { void load(); }, []);
  const title = (id: string) => c.list.find(e => e.id === id);
  return <section class="stack"><div class="hero row"><Sticker name="thinking" size={72} /><div><h1>Health checks</h1><p class="muted">All checks run on this computer.</p></div></div><ErrorText text={a.error} />
    {r && CHECKS.map(([k, label]) => <details key={k} open={r[k].length > 0 && k !== 'no2fa' && k !== 'noRecovery'}><summary>{label} ({r[k].length})</summary>{k === 'duplicate' ? <ul class="list">{r.groups.map(g => <li key={g.join()} class="row wrap between"><span>{g.map(id => { const e = title(id); return e ? `${e.title} (${e.username || e.email || 'no username'})` : ''; }).join(' and ')}</span><button class="small" onClick={() => a.run(async () => { const e = await ask<Entry>('merge', { ids: g }); await c.reload(); await load(); go(`entry/${e.id}`); })}>Merge into one</button></li>)}</ul> : <ul>{r[k].map((i: Issue) => <li key={i.id}><a href={`#/entry/${i.id}`}>{i.title}</a> <span class="muted">{i.detail}</span></li>)}</ul>}</details>)}</section>;
}

function Recovery() {
  const [rows, set] = useState<Entry[]>([]), a = useAction();
  useEffect(() => { void a.run(async () => set((await ask<Entry[]>('all')).filter(e => e.type === 'login' && !e.deletedAt).sort((x, y) => x.title.localeCompare(y.title)))); }, []);
  const yes = (v?: string) => (v ? 'Yes' : 'No');
  return <section class="stack"><h1>Recovery tracker</h1><ErrorText text={a.error} /><Table head={['Account', 'TOTP', 'Backup codes', 'Recovery email', 'Recovery phone', 'Security questions', 'Passkey']} rows={rows.map(e => [<a href={`#/entry/${e.id}`}>{e.title}</a>, yes(e.fields.totp), yes(e.fields.backupCodes), e.fields.recoveryEmail ?? 'No', e.fields.recoveryPhone ?? 'No', yes(e.fields.securityQA), yes(e.fields.passkeyNotes)])} /></section>;
}

/** Shows the encrypted export as a loop of QR codes for the phone viewer's camera. Nothing leaves this screen. */
function SendToPhone() {
  const [frames, setFrames] = useState<string[] | null>(null), [n, setN] = useState(0), [slow, setSlow] = useState(false), x = useAction();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!frames) return;
    const t = setInterval(() => setN(i => (i + 1) % frames.length), slow ? 450 : 220);
    return () => clearInterval(t);
  }, [frames, slow]);
  useEffect(() => {
    const cv = canvas.current; if (!frames || !cv) return;
    const m = encodeQR(frames[n], QR_VERSION, QR_ECL), quiet = 4, px = 6, size = (m.length + quiet * 2) * px, g = cv.getContext('2d')!;
    cv.width = cv.height = size;
    g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#000';
    m.forEach((row, y) => row.forEach((d, xx) => { if (d) g.fillRect((xx + quiet) * px, (y + quiet) * px, px, px); }));
  }, [frames, n]);
  useEffect(() => { const stop = () => { if (document.hidden) setFrames(null); }; document.addEventListener('visibilitychange', stop); return () => document.removeEventListener('visibilitychange', stop); }, []);
  if (!frames) return <div class="stack"><p class="muted">Shows your encrypted vault as moving QR codes. On your phone, open the LocalVault Viewer (kaunteyacharya.com/local-password-manager) in Chrome for Android, tap <strong>Scan from laptop</strong> and point the camera at this screen. No Wi-Fi, Bluetooth or other apps are used. The codes open with your master password or recovery key.</p>
    <ErrorText text={x.error} /><button class="primary" disabled={x.busy} onClick={() => x.run(async () => { const r = await ask<{ text: string }>('export', { pass: null }); setN(0); setFrames(await makeFrames(r.text)); })}>{x.busy ? 'Preparing…' : 'Show QR codes'}</button></div>;
  return <div class="card stack qr-send">
    <canvas ref={canvas} class="qr" aria-label="QR codes for the phone viewer" />
    <p class="center muted" role="status">Code {n + 1} of {frames.length}. Keep the phone pointed here until it says it is done.</p>
    <div class="row center-row"><label class="check"><input type="checkbox" checked={slow} onChange={e => setSlow(e.currentTarget.checked)} /> Slower</label><button onClick={() => setFrames(null)}>Stop</button></div>
  </div>;
}

function Backup({ c }: { c: Ctx }) {
  const [mode, setMode] = useState<'vault' | 'pass'>('vault'), [pass, setPass] = useState(''), [again, setAgain] = useState(''), x = useAction(), [msg, setMsg] = useState('');
  const [file, setFile] = useState(''), [plain, setPlain] = useState(false), [secret, setSecret] = useState(''), [rec, setRec] = useState(false), [policy, setPolicy] = useState('newer');
  const [plan, setPlan] = useState<{ add: string[]; update: string[]; same: number; conflicts: number } | null>(null), [imp, setImp] = useState(''), i = useAction();
  const req = { text: file, plain, secret, recovery: rec, policy };
  const reset = () => { setPlan(null); setImp(''); };
  const last = c.s.settings?.lastExport;
  return <section class="stack narrow"><h1>Backup</h1>
    <p class="warn">Browser storage can be wiped by clearing browsing data, removing the extension or losing the profile. Export regularly.</p>
    <h2>Export</h2><p class="muted">{last ? `Last export: ${new Date(last).toLocaleString()}.` : 'You have not exported yet.'}</p>
    <form class="stack" onSubmit={e => { e.preventDefault(); void x.run(async () => {
      if (mode === 'pass' && pass !== again) throw new Error('The passphrases do not match');
      const r = await ask<{ name: string; text: string }>('export', { pass: mode === 'pass' ? pass : null });
      download(r.name, r.text); await ask('exported'); setPass(''); setAgain(''); setMsg(`Exported ${r.name}. Check that the file was saved.`); await c.reload(); }); }}>
      <fieldset><legend>Protect the file with</legend>
        <label class="check"><input type="radio" name="m" checked={mode === 'vault'} onChange={() => setMode('vault')} /> My current master password or recovery key</label>
        <label class="check"><input type="radio" name="m" checked={mode === 'pass'} onChange={() => setMode('pass')} /> A separate export passphrase</label></fieldset>
      {mode === 'pass' && <Fragment><PasswordInput id="xp" label="Export passphrase" value={pass} onInput={setPass} /><Meter pw={pass} /><PasswordInput id="xp2" label="Export passphrase again" value={again} onInput={setAgain} /></Fragment>}
      <ErrorText text={x.error} /><p role="status">{msg}</p><button class="primary" disabled={x.busy || (mode === 'pass' && passwordScore(pass) < 3)}>Export encrypted file</button>
    </form>
    <h2 id="phone">Send to phone</h2><SendToPhone />
    <h2>Import</h2>
    <details class="guide" id="google" open={location.hash.includes('google')}><summary>Moving from Google Password Manager (Chrome)</summary>
      <ol>
        <li>In Chrome, open <code>chrome://password-manager/settings</code> (copy it into the address bar). On a phone or another browser, use passwords.google.com.</li>
        <li>Under <strong>Export passwords</strong>, choose <strong>Download file</strong> and confirm with your computer PIN or password. Chrome saves <code>Google Passwords.csv</code> to Downloads.</li>
        <li>Choose that file below, press <strong>Preview import</strong>, check the numbers, then press <strong>Import</strong>.</li>
        <li><strong>Delete the CSV file and empty the Recycle Bin.</strong> It holds every password in plain text.</li>
        <li>Open a few entries here to check them, then make an encrypted export above so you have a backup.</li>
        <li>Only when you are happy: in the same Chrome page, turn off <strong>Offer to save passwords</strong> and use <strong>Delete Google Password Manager data</strong> so Google no longer keeps a copy.</li>
      </ol>
      <p class="muted">Passkeys and notes attached to passkeys are not included in Google's export. Android app logins are imported with their app address.</p>
    </details>
    <form class="stack" onSubmit={e => { e.preventDefault(); void i.run(async () => { reset(); setPlan(await ask('importPreview', req)); }); }}>
      <div class="field"><label for="file">File (.lvault, CSV from Chrome, Edge, Firefox, Bitwarden or KeePass, or Bitwarden JSON)</label><input id="file" type="file" accept=".lvault,.csv,.json" onChange={e => { const f = e.currentTarget.files?.[0]; reset(); void i.run(async () => { const t = f ? await f.text() : ''; setFile(t); setPlain(!!f && !/^\s*\{\s*"format"\s*:\s*"localvault-export"/.test(t)); }); }} /></div>
      {file && !plain && <Fragment><PasswordInput id="is" label={rec ? 'Recovery key' : 'Password or passphrase for this file'} value={secret} onInput={v => { setSecret(v); reset(); }} /><label class="check"><input type="checkbox" checked={rec} onChange={e => { setRec(e.currentTarget.checked); reset(); }} /> Use a recovery key</label></Fragment>}
      <div class="field"><label for="pol">When an entry exists on both sides and differs</label><select id="pol" value={policy} onChange={e => { setPolicy(e.currentTarget.value); reset(); }}><option value="newer">Keep the newer one</option><option value="local">Keep mine</option><option value="both">Keep both</option></select><span class="muted">Values that lose are kept in history.</span></div>
      <ErrorText text={i.error} /><button disabled={i.busy || !file || (!plain && !secret)}>Preview import</button>
    </form>
    {plan && <div class="card stack"><p>{plan.add.length} new, {plan.update.length} updated, {plan.same} already here, {plan.conflicts} conflicting. Nothing has changed yet.</p>
      <details><summary>Titles</summary><ul>{plan.add.map((t, n) => <li key={`a${n}`}>New: {t}</li>)}{plan.update.map((t, n) => <li key={`u${n}`}>Update: {t}</li>)}</ul></details>
      <button class="primary" disabled={i.busy || !(plan.add.length + plan.update.length)} onClick={() => i.run(async () => { const n = await ask<number>('importRun', req); setPlan(null); setFile(''); setSecret(''); setImp(`Imported ${n} entries.${plain ? ' Now delete the CSV file you imported and empty the Recycle Bin: it holds your passwords in plain text. Then make an encrypted export as a backup.' : ''}`); await c.reload(); })}>Import</button></div>}
    <p role="status" class={imp && plain ? 'warn' : ''}>{imp}</p>
  </section>;
}

function SettingsPage({ c, onKey }: { c: Ctx; onKey: (k: string) => void }) {
  const s = c.s.settings!, a = useAction(), k = useAction(), [pw, setPw] = useState(''), [next, setNext] = useState(''), [again, setAgain] = useState(''), [useRec, setUseRec] = useState(false), [mem, setMem] = useState(c.s.kdf?.memKiB ?? 65536), [msg, setMsg] = useState('');
  const save = (settings: Partial<Settings>) => a.run(async () => { await ask('settings', { settings }); await c.reload(); });
  const num = (key: keyof Settings, label: string) => <div class="field"><label for={key}>{label}</label><input id={key} type="number" min={1} value={s[key] as number} onChange={e => save({ [key]: +e.currentTarget.value })} /></div>;
  const cfg = (config: object) => a.run(async () => { await ask('config', { config }); await c.reload(); });
  return <section class="stack narrow"><h1>Settings</h1><ErrorText text={a.error} />
    <h2>Capture</h2>
    <p>Automatic capture is <strong>{c.s.capture ? 'on' : 'off'}</strong>. It needs permission to run on websites, so it can see a sign-up or password-change form when you submit it.</p>
    <button onClick={() => a.run(async () => { if (c.s.capture) await api.permissions.remove({ origins: SITES }); else await enableCapture(); await c.reload(); })}>{c.s.capture ? 'Turn off' : 'Turn on'}</button>
    <p class="muted">Tabs that are already open need a reload after you turn it on.</p>
    <label class="check"><input type="checkbox" checked={c.s.config.allowIncognito} onChange={e => cfg({ allowIncognito: e.currentTarget.checked })} /> Also capture in private windows (the browser must allow the extension there too)</label>
    <div class="field"><label for="pd">Delete unreviewed captures after (days)</label><input id="pd" type="number" min={1} max={90} value={c.s.config.pendingDays} onChange={e => cfg({ pendingDays: +e.currentTarget.value })} /></div>
    <h3>Never save for</h3>{s.neverSave.length ? <ul>{s.neverSave.map(d => <li key={d}>{d} <button class="small" aria-label={`Remove ${d}`} onClick={() => save({ neverSave: s.neverSave.filter(x => x !== d) })}>Remove</button></li>)}</ul> : <p class="muted">No sites.</p>}
    <h2>Locking</h2>{num('autoLockMin', 'Lock after inactivity (minutes)')}
    <label class="check"><input type="checkbox" checked={s.lockOnSystemLock} onChange={e => save({ lockOnSystemLock: e.currentTarget.checked })} /> Lock when the computer locks or sleeps, where the browser reports it</label>
    {num('clipboardSec', 'Clear clipboard after (seconds)')}
    <h2>Backup reminders</h2>{num('backupDays', 'Remind after (days)')}{num('backupEntries', 'Remind after (new entries)')}
    <label class="check"><input type="checkbox" checked={s.autoExport} onChange={e => { const on = e.currentTarget.checked; void a.run(async () => { if (on && !(await api.permissions.request({ permissions: ['downloads'] }))) { await c.reload(); throw new Error('The browser did not grant permission to save downloads'); } await ask('settings', { settings: { autoExport: on } }); if (!on) await api.permissions.remove({ permissions: ['downloads'] }); await c.reload(); }); }} /> Save an encrypted export to Downloads/LocalVault automatically when a backup is due</label>
    <h2>Master password and recovery key</h2>
    <p class="muted">Older export files still open with the password or recovery key they were made with.</p>
    <form class="stack" onSubmit={e => { e.preventDefault(); void k.run(async () => { if (next !== again) throw new Error('The new passwords do not match'); await ask('rekey', { secret: pw, useRecovery: useRec, password: next, memKiB: mem }); setPw(''); setNext(''); setAgain(''); setMsg('Master password changed.'); await c.reload(); }); }}>
      <PasswordInput key={String(useRec)} id="cur" label={useRec ? 'Recovery key' : 'Current master password'} value={pw} onInput={setPw} />
      <label class="check"><input type="checkbox" checked={useRec} onChange={e => { setUseRec(e.currentTarget.checked); setPw(''); }} /> I forgot it. Use my recovery key</label>
      <PasswordInput id="nx" label="New master password" value={next} onInput={setNext} /><Meter pw={next} /><PasswordInput id="nx2" label="New master password again" value={again} onInput={setAgain} /><Memory value={mem} set={setMem} />
      <ErrorText text={k.error} /><p role="status">{msg}</p>
      <div class="row wrap"><button class="primary" disabled={k.busy || !pw || next.length < 10 || passwordScore(next) < 3}>Change master password</button>
        <button type="button" disabled={k.busy || !pw} onClick={() => k.run(async () => onKey(await ask('rekey', { secret: pw, useRecovery: useRec, recovery: true })))}>Create new recovery key</button></div>
    </form></section>;
}

const WHY: Record<string, string> = {
  storage: 'Keeps lock and capture preferences. The vault itself is in IndexedDB.', alarms: 'Deletes expired captures.', idle: 'Locks the vault when the computer is idle or locked.',
  scripting: 'Registers the capture script, only if you turn capture on.', activeTab: 'Fills a login into the tab you are on, only when you press Fill in the popup.', clipboardWrite: 'Copies a value you ask for, and clears it later.', offscreen: 'Clears the clipboard after the popup is closed.',
  downloads: 'Optional. Saves automatic encrypted exports.', '*://*/*': 'Optional. Lets capture see sign-up and password-change forms you submit.',
};
/** Every date that matters: subscriptions, cards, licences, keys and documents, soonest first. */
function Renewals() {
  const [all, set] = useState<Entry[] | null>(null), a = useAction();
  useEffect(() => { void a.run(async () => set(await ask<Entry[]>('all'))); }, []);
  const day = 864e5, today = new Date(new Date().toDateString()).getTime();
  const card = (v: string) => { const m = /^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/.exec(v.trim()); if (!m) return NaN; const y = +m[2] < 100 ? 2000 + +m[2] : +m[2]; return new Date(y, +m[1], 0).getTime(); };
  const items = (all ?? []).filter(e => !e.deletedAt).flatMap(e => {
    const f = e.fields, out: { e: Entry; what: string; at: number; cost: string }[] = [];
    if (f.renews) out.push({ e, what: f.plan ? `${f.plan} renews` : 'Renews', at: Date.parse(f.renews), cost: f.cost ?? '' });
    if (f.expires) out.push({ e, what: e.type === 'identity' ? `${f.docType || 'Document'} expires` : 'Expires', at: Date.parse(f.expires), cost: '' });
    if (e.type === 'card' && f.expiry) out.push({ e, what: 'Card expires', at: card(f.expiry), cost: '' });
    return out;
  }).filter(x => Number.isFinite(x.at)).sort((x, y) => x.at - y.at);
  const when = (at: number) => { const d = Math.round((at - today) / day); return d < 0 ? `${-d} days ago` : d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `In ${d} days`; };
  const tone = (at: number) => at < today ? 'overdue' : at - today <= 30 * day ? 'soon' : '';
  return <section class="stack"><div class="hero row"><Sticker name="thinking" size={72} /><div><h1>Renewals</h1><p class="muted">Subscriptions, cards, licences, keys and documents, soonest first. Add a date with Edit: "Renews or expires" on logins, "Expires" on the others.</p></div></div><ErrorText text={a.error} />
    {all && (items.length ? <ul class="list rows">{items.map((x, i) => <li key={i} class={`renew ${tone(x.at)}`}><a class="entry" href={`#/entry/${x.e.id}`}><Avatar text={x.e.fields.url ? domainOf(x.e.fields.url) || x.e.title : x.e.title} /><span class="grow"><span class="strong">{x.e.title}</span><span class="muted sub">{x.what} {new Date(x.at).toLocaleDateString()}{x.cost ? ` · ${x.cost}` : ''}</span></span><span class="pill">{when(x.at)}</span></a></li>)}</ul>
      : <Empty name="relaxing" title="Nothing to renew">Open a login and add "Renews or expires" and a cost to track subscriptions here.</Empty>)}
  </section>;
}

function Proof() {
  const [p, set] = useState<string[]>([]), [net, setNet] = useState<number | null>(null), m = api.runtime.getManifest(), b = window.LOCALVAULT_BUILD;
  const load = async () => {
    const g = await api.permissions.getAll();
    set([...(g.permissions ?? []), ...(g.origins ?? [])]);
    const own = api.runtime.getURL('');
    setNet(await ask<number>('network') + performance.getEntriesByType('resource').filter(e => !e.name.startsWith(own) && /^(https?|wss?):/.test(e.name)).length);
  };
  useEffect(() => { void load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, []);
  const csp = (m.content_security_policy as { extension_pages?: string } | undefined)?.extension_pages ?? '';
  return <section class="stack"><div class="hero row"><Sticker name="reading" size={72} /><h1>Proof</h1></div>
    <dl><dt>Version</dt><dd>{m.version}</dd><dt>Build</dt><dd>{b?.target}</dd><dt>Build hash (SHA-256)</dt><dd class="mono">{b?.hash}</dd><dt>Network requests seen</dt><dd><strong>{net ?? '…'}</strong> (should always be 0)</dd></dl>
    <p class="muted">The counter reads the browser's own resource timing for this page and for the background worker since each started. The stronger guarantee is the policy below: connect-src 'none' makes the browser block connections from extension pages and the worker. The capture script runs inside web pages, where that policy does not apply, so check its code and the release hash.</p>
    <h2>Permissions granted now</h2><Table head={['Permission', 'Why']} rows={p.map(x => [<code>{x}</code>, WHY[x] ?? 'Not expected. Please report this.'])} />
    <h2>Content security policy</h2><p class="mono">{csp}</p><p class="muted">'wasm-unsafe-eval' allows the bundled Argon2id code to run as WebAssembly. JavaScript eval stays blocked.</p>
    <h2>Check it yourself</h2><ol><li>Open your browser's extensions page and turn on developer mode.</li><li>Under LocalVault, open the service worker (Firefox: Inspect) and choose the Network tab.</li><li>Use the extension. The list should show only files from the extension itself.</li><li>Press F12 on this page and check its Network tab too.</li><li>Compare the build hash with the release page, or build from source and run <code>npm run verify</code>. The README explains how.</li></ol></section>;
}

const NAV: [string, string][] = [['entries', 'Entries'], ['pending', 'Review'], ['inventory', 'Inventory'], ['health', 'Health'], ['renewals', 'Renewals'], ['recovery', 'Recovery'], ['backup', 'Backup'], ['settings', 'Settings'], ['proof', 'Proof']];

function ResetPassword({ onDone }: { onDone: () => void }) {
  const [rk, setRk] = useState(''), [pw, setPw] = useState(''), [again, setAgain] = useState(''), a = useAction();
  const strong = pw.length >= 10 && passwordScore(pw, ['localvault']) >= 3;
  return <form class="stack" onSubmit={e => { e.preventDefault(); void a.run(async () => {
    if (pw !== again) throw new Error('The new passwords do not match');
    await ask('unlock', { kind: 'recovery', secret: rk });
    await ask('rekey', { secret: rk, useRecovery: true, password: pw, memKiB: 65536 });
    onDone();
  }); }}>
    <p class="muted">Your entries stay as they are. Only the password that opens them changes. The recovery key keeps working.</p>
    <PasswordInput id="rk-reset" label="Recovery key" value={rk} onInput={setRk} autofocus />
    <PasswordInput id="np" label="New master password" value={pw} onInput={setPw} /><Meter pw={pw} />
    <PasswordInput id="np2" label="New master password again" value={again} onInput={setAgain} />
    <ErrorText text={a.error} /><button class="primary" disabled={a.busy || !rk || !strong || !again}>{a.busy ? 'Resetting…' : 'Reset master password'}</button>
  </form>;
}

function App() {
  const [s, reloadS] = useStatus(), [list, setList] = useState<Summary[]>([]), [route, setRoute] = useState(location.hash), [key, setKey] = useState<string | null>(null), rep = useAction(), [sure, setSure] = useState(false), [forgot, setForgot] = useState(false);
  useEffect(() => { const f = () => setRoute(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const reload = async () => { await reloadS(); try { setList(await ask('list')); } catch { setList([]); } };
  useEffect(() => { if (s?.unlocked) void reload(); else { setList([]); setKey(null); } }, [s?.unlocked, s?.pending]);
  if (!s) return <main class="center"><p class="muted">Loading…</p></main>;
  if (!s.exists) return <main class="center"><Setup onKey={async k => { await reloadS(); setKey(k); }} /></main>;
  if (!s.unlocked) return <main class="center"><section class="stack narrow lockcard"><div class="hero"><Sticker name="sleeping" /><h1>LocalVault is locked</h1><p class="muted">Enter your master password to continue.</p></div>{forgot ? <ResetPassword onDone={async () => { setForgot(false); await reload(); }} /> : <Unlock onDone={reload} />}<button type="button" class="link" onClick={() => setForgot(!forgot)}>{forgot ? 'Back to unlock' : 'Forgot master password? Reset it with your recovery key'}</button></section></main>;
  if (key) return <main class="center"><RecoveryKey value={key} onDone={async () => { setKey(null); await reload(); }} /></main>;
  if (!s.recoveryConfirmed) return <main class="center"><NewRecovery onKey={setKey} /></main>;
  const [page = 'entries', arg = ''] = route.replace(/^#\//, '').split('/').filter(Boolean), c: Ctx = { s, list, reload }, st = s.settings!;
  const due = list.length > 0 && st.newSinceExport > 0 && (Date.now() - (st.lastExport || Math.min(...list.map(e => e.createdAt))) > st.backupDays * 864e5 || st.newSinceExport >= st.backupEntries);
  return <div class="shell">
    <nav aria-label="Main"><p class="brand"><Sticker name="happy" size={36} />LocalVault</p>{NAV.map(([k, l]) => <a key={k} href={`#/${k}`} aria-current={page === k ? 'page' : undefined}><Icon name={k} />{l}{k === 'pending' && s.pending > 0 && <span class="badge">{s.pending}</span>}</a>)}<span class="spacer" /><ThemeSwitch /><button class="navlock" onClick={async () => { await ask('lock'); await reloadS(); }}><Icon name="lock" />Lock</button></nav>
    <main>
      {s.damaged && <div class="error card stack" role="alert"><p>The vault failed its integrity check{s.unreadable ? ` and ${s.unreadable} entries cannot be read` : ''}. Something changed the stored data. It is read-only for now. Export what you can, or restore a backup.</p>
        {sure ? <button class="danger" onClick={() => rep.run(async () => { await ask('repair'); setSure(false); await reload(); })}>Yes, remove unreadable entries and accept the rest</button> : <button onClick={() => setSure(true)}>Repair…</button>}<ErrorText text={rep.error} /></div>}
      {due && <p class="warn">A backup is due. <a href="#/backup">Export now</a></p>}
      {!s.capture && page !== 'settings' && <p class="warn">Automatic capture is off. <button class="link" onClick={async () => { await enableCapture(); await reload(); }}>Turn it on</button> to be offered a save when you create an account.</p>}
      {page === 'entry' ? <EntryPage c={c} id={arg} /> : page === 'new' ? <NewEntry key={arg} c={c} type={arg} /> : page === 'pending' ? <PendingPage c={c} /> : page === 'inventory' ? <Inventory c={c} /> : page === 'health' ? <HealthPage c={c} /> : page === 'recovery' ? <Recovery /> : page === 'backup' ? <Backup c={c} /> : page === 'settings' ? <SettingsPage c={c} onKey={setKey} /> : page === 'renewals' ? <Renewals /> : page === 'proof' ? <Proof /> : <Entries c={c} />}
    </main></div>;
}
render(<App />, document.getElementById('app')!);
