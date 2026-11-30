/**
 * LocalVault Viewer: one self-contained HTML file for phones and other computers.
 * It opens a .lvault export on the device, decrypts it in memory, and never connects anywhere
 * (its own Content-Security-Policy sets connect-src 'none'). It is read-only and forgets everything when locked.
 */
import { h, render, Fragment } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { openExport } from '../vault/backup';
import { parseTotp, totpCode } from '../crypto/totp';
import { Collector } from '../qr/transfer';
import { TYPES, type Entry, type FieldDef } from '../vault/schema';

declare const STICKERS: Record<string, string>;
const Sticker = ({ name, size = 120, cls = '' }: { name: string; size?: number; cls?: string }) => <img class={'sticker ' + cls} src={STICKERS[name]} alt="" width={size} height={size} draggable={false} />;

const LOCK_AFTER = 5 * 60e3, HIDDEN_LOCK = 60e3, CLIP_CLEAR = 30e3;
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const mailOf = (e: Entry) => e.fields.email || (/^\S+@\S+\.\S+$/.test(e.fields.username ?? '') ? e.fields.username : '');

let clipTimer = 0;
async function copy(text: string) {
  await navigator.clipboard.writeText(text);
  clearTimeout(clipTimer);
  clipTimer = window.setTimeout(() => void navigator.clipboard.writeText('').catch(() => {}), CLIP_CLEAR);
}

function Copy({ get, label }: { get: () => string; label: string }) {
  const [m, set] = useState('');
  return <button type="button" class="small" aria-label={`Copy ${label}`} onClick={async () => { try { await copy(get()); set('Copied'); } catch { set('Failed'); } setTimeout(() => set(''), 1500); }}>{m || 'Copy'}</button>;
}

function Totp({ secret }: { secret: string }) {
  const [v, set] = useState<{ code: string; left: number } | null>(null), [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    const tick = async () => { try { const c = await totpCode(parseTotp(secret)); if (live) set(c); } catch (e) { if (live) setErr((e as Error).message); } };
    void tick(); const t = setInterval(tick, 1000);
    return () => { live = false; clearInterval(t); };
  }, [secret]);
  if (err) return <p class="error">{err}</p>;
  return v ? <div class="row"><span class="totp">{v.code}</span><span class="muted">{v.left}s</span><Copy label="2FA code" get={() => v.code} /></div> : null;
}

function Value({ def, value }: { def: FieldDef; value: string }) {
  const [show, setShow] = useState(false);
  if (def.key === 'url' && /^https?:/i.test(value)) return <div class="row wrap"><a class="value" href={value} target="_blank" rel="noopener noreferrer">{value}</a><Copy label={def.label} get={() => value} /></div>;
  return <div class="row wrap"><span class="value">{def.secret && !show ? '••••••••••' : value}</span>
    {def.secret && <button type="button" class="small" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>}<Copy label={def.label} get={() => value} /></div>;
}

function Detail({ e, back }: { e: Entry; back: () => void }) {
  const defs = TYPES[e.type]?.fields ?? [];
  return <section class="stack">
    <button type="button" class="link" onClick={back}>‹ All entries</button>
    <div class="row"><span class="avatar">{(host(e.fields.url ?? '') || e.title || '?')[0].toUpperCase()}</span><div><h1>{e.title}</h1><p class="muted">{TYPES[e.type]?.label}</p></div></div>
    <div class="card stack">
      {e.fields.totp && <div class="field"><span class="label">Current 2FA code</span><Totp secret={e.fields.totp} /></div>}
      {defs.filter(d => e.fields[d.key] && d.key !== 'totp').map(d => <div class="field" key={d.key}><span class="label">{d.label}</span><Value def={d} value={e.fields[d.key]} /></div>)}
      {e.notes && <div class="field"><span class="label">Notes</span><p class="pre">{e.notes}</p></div>}
    </div>
  </section>;
}

function List({ entries, open }: { entries: Entry[]; open: (e: Entry) => void }) {
  const [q, setQ] = useState(''), [mail, setMail] = useState('');
  const mails = [...new Set(entries.map(mailOf).filter(Boolean).map(x => x.toLowerCase()))].sort();
  const rows = entries.filter(e => {
    if (mail && mailOf(e).toLowerCase() !== mail) return false;
    const hay = [e.title, e.fields.url, e.fields.username, e.fields.email, ...e.tags].join(' ').toLowerCase();
    return q.toLowerCase().split(/\s+/).every(w => hay.includes(w));
  }).sort((a, b) => a.title.localeCompare(b.title));
  return <section class="stack">
    <input type="search" placeholder={`Search ${entries.length} entries`} aria-label="Search" autocomplete="off" value={q} onInput={e => setQ(e.currentTarget.value)} />
    {mails.length > 1 && <select aria-label="Email" value={mail} onChange={e => setMail(e.currentTarget.value)}><option value="">All emails</option>{mails.map(m => <option key={m} value={m}>{m}</option>)}</select>}
    <ul class="list">{rows.slice(0, 200).map(e => <li key={e.id}><button type="button" class="entry" onClick={() => open(e)}>
      <span class="avatar">{(host(e.fields.url ?? '') || e.title || '?')[0].toUpperCase()}</span>
      <span class="grow"><span class="strong">{e.title}</span><span class="muted sub">{e.fields.username || e.fields.email || host(e.fields.url ?? '') || TYPES[e.type]?.label}</span></span>
      {e.type === 'login' && e.fields.password && <span onClick={ev => ev.stopPropagation()}><Copy label={`password for ${e.title}`} get={() => e.fields.password} /></span>}
    </button></li>)}</ul>
    {!rows.length && <div class="hero"><Sticker name="searching" size={110} cls="bob" /><p class="muted">Nothing matches.</p></div>}
  </section>;
}

declare class BarcodeDetector { constructor(o: { formats: string[] }); detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> }
const canScan = () => typeof BarcodeDetector !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

/** Reads the moving QR codes from the laptop screen with the camera. The camera stream never leaves the page. */
function Scan({ onText, cancel }: { onText: (text: string) => void; cancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null), [p, setP] = useState({ got: 0, total: 0 }), [err, setErr] = useState('');
  useEffect(() => {
    let stream: MediaStream | null = null, live = true, timer = 0;
    const col = new Collector(), det = new BarcodeDetector({ formats: ['qr_code'] });
    const tick = async () => {
      if (!live) return;
      try {
        const v = video.current;
        if (v && v.readyState >= 2) for (const c of await det.detect(v)) if (col.add(c.rawValue)) setP({ got: col.got, total: col.total });
        if (col.done) { try { const text = await col.result(); live = false; stop(); onText(text); return; } catch (e) { setErr((e as Error).message); setP({ got: 0, total: col.total }); } }
      } catch { /* a frame that could not be read; keep going */ }
      timer = window.setTimeout(tick, 60);
    };
    const stop = () => { clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); };
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (!live) return stop();
        video.current!.srcObject = stream; await video.current!.play(); void tick();
      } catch { setErr('The camera could not be opened. Allow camera access for this page and try again.'); }
    })();
    return () => { live = false; stop(); };
  }, []);
  const pct = p.total ? Math.round(p.got / p.total * 100) : 0;
  return <section class="stack">
    <video ref={video} class="camera" muted playsInline />
    <div class="bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><span class={'fill w' + Math.round(pct / 5) * 5} /></div>
    <p class="center" role="status">{p.total ? `${p.got} of ${p.total} codes read` : 'Point the camera at the QR codes on your laptop.'}</p>
    {err && <p class="error" role="alert">{err}</p>}
    <button type="button" onClick={cancel}>Cancel</button>
  </section>;
}

function Open({ onOpen }: { onOpen: (entries: Entry[], name: string) => void }) {
  const [text, setText] = useState(''), [name, setName] = useState(''), [scan, setScan] = useState(false), [scanned, setScanned] = useState(false), [secret, setSecret] = useState(''), [rec, setRec] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const mode = text ? (/"mode"\s*:\s*"passphrase"/.test(text) ? 'passphrase' : 'vault') : '';
  const fileUrl = useMemo(() => scanned ? URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' })) : '', [scanned, text]);
  useEffect(() => () => { if (fileUrl) URL.revokeObjectURL(fileUrl); }, [fileUrl]);
  if (scan) return <Scan cancel={() => setScan(false)} onText={t => { setScan(false); setText(t); setScanned(true); setName('Scanned from laptop'); setErr(''); }} />;
  return <form class="stack" onSubmit={async ev => {
    ev.preventDefault(); setBusy(true); setErr('');
    try { const all = await openExport(text, secret, rec); setSecret(''); onOpen(all.filter(e => !e.deletedAt), name); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }}>
    <div class="hero"><Sticker name={busy ? "processing" : err ? "error" : text ? "locked" : "waving"} size={140} cls={busy ? "spin" : "bob"} /><h1>LocalVault Viewer</h1><p class="muted">Opens your encrypted LocalVault file on this device. Nothing is uploaded and this page cannot connect to the internet.</p></div>
    <label class="file">{name || 'Choose your .lvault file'}<input type="file" accept=".lvault,application/octet-stream,application/json" onChange={async e => { const f = e.currentTarget.files?.[0]; setErr(''); if (f) { setName(f.name); setText(await f.text()); setScanned(false); } }} /></label>
    {canScan() ? <button type="button" onClick={() => setScan(true)}>Scan from laptop</button> : <p class="muted small-print">Scanning QR codes from the laptop needs Chrome on Android. Here, choose the file instead.</p>}
    {scanned && <a class="button" download={`LocalVault-${new Date().toISOString().slice(0, 10)}.lvault`} href={fileUrl}>Save this file on the phone</a>}
    {text && <Fragment>
      <div class="field"><label for="s">{mode === 'passphrase' ? 'Passphrase for this file' : rec ? 'Recovery key' : 'Master password'}</label>
        <input id="s" type="password" autocomplete="off" autofocus value={secret} onInput={e => setSecret(e.currentTarget.value)} /></div>
      {mode === 'vault' && <button type="button" class="link" onClick={() => { setRec(!rec); setSecret(''); }}>{rec ? 'Use master password' : 'Use recovery key instead'}</button>}
      {err && <p class="error" role="alert">{err}</p>}
      <button class="primary" disabled={busy || !secret}>{busy ? 'Unlocking… (a few seconds)' : 'Unlock'}</button>
    </Fragment>}
    <p class="muted small-print">Read-only. Locks after 5 minutes, or 1 minute after you switch away. Copied values clear from the clipboard after 30 seconds where the browser allows it.</p>
  </form>;
}

function App() {
  const [entries, setEntries] = useState<Entry[] | null>(null), [name, setName] = useState(''), [cur, setCur] = useState<Entry | null>(null);
  const last = useRef(Date.now()), hiddenAt = useRef(0);
  const lock = () => { setEntries(null); setCur(null); };
  useEffect(() => {
    const touch = () => { last.current = Date.now(); };
    const vis = () => { if (document.hidden) hiddenAt.current = Date.now(); else if (hiddenAt.current && Date.now() - hiddenAt.current > HIDDEN_LOCK) lock(); };
    const t = setInterval(() => { if (Date.now() - last.current > LOCK_AFTER) lock(); }, 5000);
    for (const ev of ['pointerdown', 'keydown', 'scroll']) addEventListener(ev, touch, { passive: true });
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); for (const ev of ['pointerdown', 'keydown', 'scroll']) removeEventListener(ev, touch); document.removeEventListener('visibilitychange', vis); };
  }, []);
  if (!entries) return <main><Open onOpen={(e, n) => { last.current = Date.now(); setEntries(e); setName(n); }} /></main>;
  return <main>
    <header class="row between"><div class="row"><Sticker name="happy" size={44} cls="wave" /><div><strong>LocalVault</strong><div class="muted sub">{name}</div></div></div><button type="button" class="small" onClick={lock}>Lock</button></header>
    {cur ? <Detail e={cur} back={() => setCur(null)} /> : <List entries={entries} open={setCur} />}
  </main>;
}

render(<App />, document.getElementById('app')!);
