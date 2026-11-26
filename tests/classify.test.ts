import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { classify, identity } from '../src/content/classify';
import { readForm, formlessScope } from '../src/content/read-form';

function run(html: string, url = 'https://site.example/') {
  const dom = new JSDOM(html, { url });
  const form = dom.window.document.querySelector('form')!;
  const { fields, context } = readForm(form, null, () => true);
  return classify(fields, context);
}
const pw = (v: string, attrs = '') => `<input type=password value="${v}" ${attrs}>`;

test('signup with autocomplete', () => {
  assert.deepEqual(run(`<form><input type=email value=a@b.co><input name=username value=bob>${pw('x', 'autocomplete=new-password')}${pw('x', 'autocomplete=new-password')}<button>Go</button></form>`),
    { kind: 'signup', username: 'bob', email: 'a@b.co', phone: '', password: 'x' });
});
test('signup with confirm field and no hints', () => assert.equal(run(`<form><input type=email value=a@b.co>${pw('x')}${pw('x')}</form>`)?.kind, 'signup'));
test('single-password signup by button text', () => assert.equal(run(`<form><input type=email value=a@b.co>${pw('x')}<button>Create account</button></form>`)?.kind, 'signup'));
test('single-password signup by URL', () => assert.equal(run(`<form><input type=email value=a@b.co>${pw('x')}<button>Continue</button></form>`, 'https://s.example/signup')?.kind, 'signup'));
test('phone signup', () => assert.equal(run(`<form><input type=tel value=12345>${pw('x', 'autocomplete=new-password')}<button>Sign up</button></form>`)?.phone, '12345'));

test('sign-in forms are ignored', () => {
  assert.equal(run(`<form><input type=email value=a@b.co>${pw('x', 'autocomplete=current-password')}<button>Sign in</button></form>`), null);
  assert.equal(run(`<form action=/login><input name=username value=u>${pw('x')}<button>Log in</button></form>`), null);
});
test('password change', () => {
  const f = run(`<form>${pw('old', 'autocomplete=current-password')}${pw('new', 'autocomplete=new-password')}${pw('new', 'autocomplete=new-password')}</form>`);
  assert.deepEqual([f?.kind, f?.password], ['change', 'new']);
});
test('three unlabelled boxes', () => assert.deepEqual([run(`<form>${pw('old')}${pw('new')}${pw('new')}</form>`)].map(f => [f?.kind, f?.password]), [['change', 'new']]));
test('three boxes all marked new-password', () => { const a = 'autocomplete=new-password'; assert.equal(run(`<form>${pw('old', a)}${pw('new', a)}${pw('new', a)}</form>`)?.password, 'new'); });
test('current and new, named', () => assert.equal(run(`<form>${pw('old', 'name=current_pwd')}${pw('new', 'name=new_pwd')}</form>`)?.password, 'new'));
test('reset form', () => assert.equal(run(`<form>${pw('n')}${pw('n')}<button>Reset password</button></form>`)?.kind, 'change'));
test('mismatched confirmation is ignored', () => assert.equal(run(`<form>${pw('a')}${pw('b')}</form>`), null));
test('unmasked password box', () => assert.equal(run(`<form><input type=email value=a@b.co><input type=text name=password autocomplete=new-password value=x></form>`)?.password, 'x'));
test('card and code fields are ignored', () => {
  assert.equal(run(`<form><input autocomplete=cc-number value=4111>${pw('123', 'name=cvv autocomplete=cc-csc')}<button>Create account</button></form>`), null);
  assert.equal(run(`<form><input value=u name=user>${pw('123456', 'autocomplete=one-time-code')}<button>Register</button></form>`), null);
});
test('hidden inputs are never read', () => {
  const dom = new JSDOM(`<form><input type=hidden name=token value=secret>${pw('x', 'autocomplete=new-password')}${pw('decoy', 'autocomplete=new-password class=d')}</form>`);
  const { fields } = readForm(dom.window.document.querySelector('form')!, null, el => !el.classList.contains('d'));
  assert.deepEqual(fields.map(f => f.value), ['x']);
});
test('disabled and aria-hidden inputs are not read', () => {
  const dom = new JSDOM(`<form>${pw('a', 'disabled')}<div aria-hidden=true>${pw('b')}</div>${pw('c')}</form>`);
  assert.deepEqual(readForm(dom.window.document.querySelector('form')!, null, () => true).fields.map(f => f.value), ['c']);
});

const INSTAGRAM = '<h1>Get started on Instagram</h1><div><label><span>Mobile number or email</span><input type=text autocomplete=off value=a@b.co></label><label><span>Password</span><input type=password autocomplete=off value=pw-1></label><input type=search aria-label=Username value=bob99><div role=button id=go>Submit</div><div role=button id=have>I already have an account</div><div role=button id=eye aria-label="Show password"></div></div>';
function formless(html: string, click: string, url = 'https://www.instagram.com/accounts/emailsignup/') {
  const d = new JSDOM(html, { url }).window.document, s = formlessScope(d.querySelector(click)!);
  if (!s) return null;
  const { fields, context } = readForm(s.root, s.submitter, () => true);
  return classify(fields, context);
}
test('formless sign-up page (Instagram style)', () => assert.deepEqual(formless(INSTAGRAM, '#go'), { kind: 'signup', username: 'bob99', email: 'a@b.co', phone: '', password: 'pw-1' }));
test('formless: other buttons do nothing', () => { assert.equal(formless(INSTAGRAM, '#have'), null); assert.equal(formless(INSTAGRAM, '#eye'), null); });
test('formless: sign-in pages are still ignored', () => assert.equal(formless('<div><input type=email value=a@b.co><input type=password value=p><div role=button id=go>Continue</div></div>', '#go', 'https://x.example/login'), null));
test('formless: Enter in the password box', () => assert.equal(formless(INSTAGRAM, 'input[type=password]')?.password, 'pw-1'));
test('real forms are left to the submit event', () => {
  const d = new JSDOM('<form><input type=password value=p><button>Sign up</button></form>').window.document;
  assert.equal(formlessScope(d.querySelector('button')!), null);
  assert.equal(formlessScope(d.querySelector('input')!), null);
});

test('sign-up form that mislabels its password as current-password (Himalayas)', () => {
  const html = '<h1>Create a new account</h1><form><input name=firstName value=A><input name=email autocomplete=email value=a@b.co><input type=password name=password autocomplete=current-password value=pw-2><button type=submit>Sign up</button></form>';
  assert.deepEqual(run(html, 'https://himalayas.app/signup/talent'), { kind: 'signup', username: '', email: 'a@b.co', phone: '', password: 'pw-2' });
  assert.equal(run('<h1>Welcome back</h1><form><input name=email autocomplete=email value=a@b.co><input type=password autocomplete=current-password value=pw-2><button>Log in</button></form>', 'https://himalayas.app/login'), null);
});

test('change form reads the invisible username box', () => {
  const dom = new JSDOM('<form><input autocomplete=username value=me@x.co class=h><input type=password autocomplete=current-password value=a><input type=password autocomplete=new-password value=b class=h2><input type=password autocomplete=new-password value=b></form>');
  const { fields, context } = readForm(dom.window.document.querySelector('form')!, null, el => !el.classList.contains('h'));
  assert.deepEqual([classify(fields, context)?.email, classify(fields, context)?.kind], ['me@x.co', 'change']);
});
test('sign-in identity is read but nothing is captured', () => {
  const dom = new JSDOM('<form><input type=email value=a@b.co><input type=password autocomplete=current-password value=x><button>Log in</button></form>');
  const { fields, context } = readForm(dom.window.document.querySelector('form')!, null, () => true);
  assert.equal(classify(fields, context), null);
  assert.deepEqual(identity(fields), { username: '', email: 'a@b.co', phone: '' });
});
