import { defaultPhases, phaseNames } from '../src/phases.mjs';
import { products } from '../src/engine.mjs';
import { operationalReports, buildOperationalReport, businessUpdates } from '../src/operational-reports.mjs';
import { createMessageSounds } from '../src/message-sounds.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../app.mjs', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').split("\nawait startWorkspace();")[0];
function setup(role, query = '') {
  const root = {}, values = new Map();
  const storage = { getItem: k => values.get(k), setItem: (k,v) => values.set(k,v) };
  const location = { hostname: 'localhost', href: 'https://example.test/simulation/' + query };
  const context = vm.createContext({ defaultPhases, phaseNames, products, operationalReports, buildOperationalReport, businessUpdates, createMessageSounds, URL, Blob, history: { replaceState: (_, __, href) => { location.href = href; } }, document: { querySelector: s => s === '#app' ? root : {}, addEventListener() {} },
    localStorage: storage, sessionStorage: storage, location, classroomBackend: '', FEATURES: [],
    role, opened: 0, sampleSessions: [{id:'active-code',name:'Class <one>',status:'paused',hour:0},{id:'past-code',name:'Old class',status:'completed',hour:72}] });
  vm.runInContext(source, context);
  vm.runInContext("api = async () => ({user:{name:'Test instructor',role},sessions:sampleSessions}); load = async () => { opened++; };", context);
  return {root,context,run: code => vm.runInContext(code,context)};
}
test('instructor login opens session management without fetching a company workspace', async () => {
  const h=setup('instructor'); await h.run('enter()');
  assert.equal(h.context.opened,0);
  assert.match(h.root.innerHTML,/Active sessions/);
  assert.match(h.root.innerHTML,/Past sessions/);
  assert.match(h.root.innerHTML,/Class &lt;one&gt;/);
  assert.doesNotMatch(h.root.innerHTML,/workspace-tools/);
  assert.equal(h.run('sessionId'),null);
});
test('explicit session links open the selected classroom for either role', async () => {
  for(const role of ['instructor','student']) {
    const h=setup(role, '?session=active-code');await h.run('enter()');
    assert.equal(h.context.opened,1);assert.equal(h.run('sessionId'),'active-code');
  }
});
test('account actions are role-aware and theme slot precedes the name', () => {
  const h=setup('student');const html=h.run("accountControls({name:'Student <name>',role:'student'})");
  assert.ok(html.indexOf('data-theme-slot')<html.indexOf('account-menu'));
  assert.match(html,/Student &lt;name&gt;/);assert.match(html,/Join a company/);
  assert.doesNotMatch(html,/Create a session|Student directory/);
});

test('creation form offers familiar cities and a separate custom ID', () => {
 const h=setup('instructor');const html=h.run('createSessionFields()');
 assert.match(html,/name="sessionCity"/);assert.match(html,/value="london"/);
 assert.match(html,/name="customSessionId"/);assert.match(html,/data-custom-session hidden/);
 assert.match(html,/name="name"/);assert.match(html,/session-setup/);
});
test('registered students without a session link see only the entry gate, ignoring saved sessions', async () => {
 const h=setup('student'); h.run("sessionStorage.setItem('studio-session', 'active-code')"); await h.run('enter()');
 assert.equal(h.context.opened,0); assert.match(h.root.innerHTML,/Enter your session ID/); assert.doesNotMatch(h.root.innerHTML,/Class &lt;one&gt;|workspace-tools/);
});
test('links preserve the deployment subpath and opening and leaving update the URL', async () => {
 const h=setup('instructor'); await h.run('enter()');
 assert.equal(h.run("sessionLink('SUST-2026-A')"),'https://example.test/simulation/?session=SUST-2026-A');
 await h.run("action('open-session', 'active-code')"); assert.equal(h.run("new URL(location.href).searchParams.get('session')"),'active-code');
 await h.run("action('sessions')"); assert.equal(h.run("new URL(location.href).searchParams.has('session')"),false); assert.equal(h.run('state'),null);
});
test('unknown links never fall back to another membership', async () => {
 const h=setup('student','?session=missing'); h.run("api = async path => { if (path === '/enter') throw new Error('Session not found.'); return {user:{name:'Student',role},sessions:sampleSessions}; }");
 await h.run('enter()'); assert.equal(h.context.opened,0); assert.match(h.root.innerHTML,/Session not found/);
});

test('dashboard keeps secondary session actions inside More and uses one creation form', async () => {
  const h = setup('instructor');
  await h.run('enter()');
  const html = h.root.innerHTML;
  assert.match(html, /faculty-hero[^]*data-action="create"/);
  assert.match(html, /data-action="open-session"[^]*data-action="copy-session"[^]*data-action="session-codes"[^]*<details class="session-more">[^]*data-action="session-close"[^]*data-action="session-delete"/);
  assert.doesNotMatch(html, /id="create-session-form"/);
});

test('classroom setup suggests an unused city and keeps custom entry usable when all are taken', () => {
  const h = setup('instructor');
  assert.match(h.run("sessions=[{id:'Athens'}];createSessionFields()"), /value="berlin" selected/);
  const html = h.run("sessions=sessionCities.map(id=>({id}));createSessionFields()");
  assert.match(html, /value="custom" selected/);
  assert.match(html, /data-custom-session>Custom session ID<input name="customSessionId" required/);
  assert.match(html, /<details class="setup-choices">[^]*name="include-training" type="checkbox" checked/);
  assert.match(html, /<details class="session-advanced">[^]*name="seed"/);
});
