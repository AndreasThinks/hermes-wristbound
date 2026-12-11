const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { createService, normaliseBase, sha256, base64Url, cookieHeader } = require(path.join(__dirname, '../src/plugin/index.js'));

const BASE = 'https://hermes.tail1234.ts.net:10443';
const json = (value, status = 200, headers = {}) => ({
  status, json: async () => value, text: async () => JSON.stringify(value),
  headers: { get: (name) => headers[name.toLowerCase()] || null },
});

// A scripted gateway socket: answers JSON-RPC calls from `handlers`, records what it was sent.
function socketClass(handlers, log) {
  return class FakeSocket {
    constructor(url) {
      this.url = url; log.push({ open: url });
      if (handlers.ready === 'hang') return;
      setImmediate(() => this.onmessage({ data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: handlers.sessionAuthority !== false } } }) }));
    }
    send(raw) {
      const frame = JSON.parse(raw); log.push(frame);
      if (!frame.method) return;
      const handler = handlers[frame.method];
      setImmediate(() => {
        if (!handler) return this.onclose({ code: 1006 });
        let out = handler(frame.params, this);
        if (out === 'drop') return this.onclose({ code: 1006 });
        if (out === 'hang') return;
        // Normalize older scenario shorthand into canonical receipts at the mock boundary.
        // The plugin itself only sees the real server's admission contract.
        if (frame.method === 'session.create' && out && !out.error) {
          assert.ok(['cli', 'tui', 'gui', 'acp', 'tool', 'oneshot'].includes(frame.params.source));
        }
        if (frame.method === 'prompt.submit' && out && !out.error) {
          if (handlers.sessionAuthority !== false) {
            assert.equal(typeof frame.params.submission_id, 'string');
            assert.ok(frame.params.submission_id.length > 0);
          }
          const legacy = { streaming: 'started', queued: 'queued' };
          if (legacy[out.status]) out = { admission_id: 'a-test', ref: { profile_id: 'default', session_id: frame.params.session_id }, sequence: 1, status: legacy[out.status], outcome: null, authority_epoch: 1, execution_generation: 1 };
          if (handlers.sessionAuthority !== false) assert.ok(['queued', 'started', 'unknown', 'terminal'].includes(out.status), 'canonical admission status');
        }
        this.onmessage({ data: JSON.stringify(out.error ? { jsonrpc: '2.0', id: frame.id, error: out.error } : { jsonrpc: '2.0', id: frame.id, result: out }) });
      });
    }
    close() { this.closed = true; log.push({ close: true }); }
  };
}

function fixture({ routes = {}, gateway = {}, now = 1_800_000_000_000, timeouts } = {}) {
  const secure = new Map(), local = new Map(), calls = [], socketLog = [];
  const clock = { now };
  const allRoutes = {
    'GET /api/status': () => json({ auth_required: true }),
    'GET /api/auth/providers': () => json({ providers: [{ name: 'basic', display_name: 'Password', supports_password: true }] }),
    'GET /auth/native/authorize': (init, url) => { assert.equal(url.searchParams.get('response_mode'), 'json'); return json({ native_password: true }, 200, { 'set-cookie': 'hermes_pkce=abc123; Path=/; HttpOnly; SameSite=Lax' }); },
    'POST /auth/password-login': (init, url, f) => {
      assert.equal(init.headers.Cookie, 'hermes_pkce=abc123');
      assert.equal(JSON.parse(init.body).native_only, true);
      const state = f.lastAuthorize.searchParams.get('state');
      return json({ ok: true, next: 'http://127.0.0.1/wristbound?code=CODE1&state=' + state });
    },
    'POST /auth/native/token': (init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.code, 'CODE1');
      return json({ access_token: 'AT1', refresh_token: 'RT1', expires_at: now / 1000 + 3600, provider: 'basic' });
    },
    'POST /auth/native/refresh': () => json({ access_token: 'AT2', refresh_token: 'RT2', expires_at: now / 1000 + 7200 }),
    'GET /api/sessions': () => json({ sessions: [
      { id: 's-groceries', title: 'Groceries', source: 'telegram', is_active: true, last_active: now / 1000 - 30, preview: 'Milk MEDIA:/x.ogg' },
      { id: 's-repo', title: 'Repo cleanup', source: 'cli', is_active: false, last_active: now / 1000 - 9000 },
      { id: 's-repo2', title: 'Repo docs', source: 'webui', is_active: false, last_active: now / 1000 - 9900 },
      { id: 's-old', title: 'Old', archived: true },
    ] }),
    'POST /api/auth/ws-ticket': () => json({ ticket: 'TICKET', ttl_seconds: 30 }),
    ...routes,
  };
  const f = { secure, local, calls, socketLog, clock };
  const fetch = async (url, init = {}) => {
    assert.ok(url.startsWith(BASE), 'unexpected host ' + url);
    const parsed = new URL(url);
    const key = (init.method || 'GET') + ' ' + parsed.pathname;
    calls.push({ key, url, init });
    if (parsed.pathname === '/auth/native/authorize') f.lastAuthorize = parsed;
    const handler = allRoutes[key];
    assert.ok(handler, 'unexpected ' + key);
    return handler(init, parsed, f);
  };
  const gatewayHandlers = {
    'session.resume': (p) => ({ session_id: 'rt-' + p.session_id, running: false }),
    'session.create': (p) => {
      // Exact canonical Hermes create contract: source is an enum, not the Webapp's "webui" label.
      assert.deepEqual(Object.keys(p), ['source']);
      assert.ok(['cli', 'tui', 'gui', 'acp', 'tool', 'oneshot'].includes(p.source), 'canonical source enum');
      return { session_id: 'rt-new', stored_session_id: 's-new' };
    },
    'prompt.submit': () => ({ admission_id: 'a-1', ref: { profile_id: 'default', session_id: 's' }, sequence: 1, status: 'started', outcome: null, authority_epoch: 1, execution_generation: 1 }),
    ...gateway,
  };
  f.env = {
    secure: { getItem: async (k) => secure.get(k) ?? null, setItem: async (k, v) => { secure.set(k, v); }, removeItem: async (k) => { secure.delete(k); } },
    local: { getItem: (k) => local.has(k) ? local.get(k) : null, setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) },
    fetch, WebSocket: socketClass(gatewayHandlers, socketLog), crypto: crypto.webcrypto, now: () => clock.now,
    timeouts: timeouts || { ready: 30, call: 30, submit: 30 },
    passwordSignIn: true,
  };
  f.service = createService(f.env);
  f.signIn = () => f.service.config({ type: 'connect', base: 'hermes.tail1234.ts.net:10443', username: 'andreas', password: 'pw', auth_entropy: Array.from({ length: 56 }, (_, i) => i) });
  return f;
}

test('sha256 and base64url match node for PKCE', () => {
  const verifier = base64Url(crypto.randomBytes(32));
  const expected = crypto.createHash('sha256').update(verifier).digest('base64url');
  assert.equal(base64Url(sha256(verifier)), expected);
  assert.equal(base64Url(sha256('')), crypto.createHash('sha256').update('').digest('base64url'));
});

test('addresses: https by default, http only inside a tailnet', () => {
  assert.equal(normaliseBase('hermes.tail1234.ts.net:10443/'), BASE);
  assert.equal(normaliseBase('http://hermes.tail1234.ts.net:9119'), 'http://hermes.tail1234.ts.net:9119');
  assert.throws(() => normaliseBase('http://192.168.1.4:9119'), /https/);
  assert.throws(() => normaliseBase('https://user@evil.example'), /not a dashboard/);
});

test('cookie header keeps name=value pairs from joined Set-Cookie', () => {
  const r = json({}, 302, { 'set-cookie': 'a=1; Path=/; Expires=Thu, 01 Jan 2027 00:00:00 GMT, b=2; HttpOnly' });
  assert.equal(cookieHeader(r), 'a=1; b=2');
});

test('password sign-in runs the native PKCE flow and keeps tokens only in secure storage', async () => {
  const f = fixture();
  const status = await f.signIn();
  assert.equal(status.signedIn, true);
  assert.equal(status.kind, 'native');
  const authorize = f.calls.find((c) => c.key === 'GET /auth/native/authorize');
  assert.equal(authorize.init.redirect, undefined);
  assert.equal(new URL(authorize.url).searchParams.get('response_mode'), 'json');
  const challenge = new URL(authorize.url).searchParams.get('code_challenge');
  const verifier = JSON.parse(f.calls.find((c) => c.key === 'POST /auth/native/token').init.body).code_verifier;
  assert.equal(crypto.createHash('sha256').update(verifier).digest('base64url'), challenge);
  assert.ok(!JSON.stringify([...f.local.values()]).includes('AT1'));
  assert.equal(JSON.parse(f.secure.get('hermes.credentials.v1')).refresh_token, 'RT1');
  assert.ok(!JSON.stringify(status).includes('AT1'));
});

test('the Pebble host only takes a session token for now', async () => {
  const f = fixture({});
  const service = createService({ ...f.env, passwordSignIn: undefined });
  await assert.rejects(service.config({ type: 'connect', base: BASE, username: 'u', password: 'p', auth_entropy: Array.from({ length: 56 }, (_, i) => i) }), /session token/);
  const status = await service.config({ type: 'connect', base: BASE, token: 'TOK' });
  assert.equal(status.signedIn, true);
});

test('session.resume sends only params the canonical gateway accepts', async () => {
  const f = fixture({});
  await f.signIn();
  await f.service.action({ action: 'send_to_agent', args: { message: 'hi', chat_id: 's-repo2' } });
  const resume = f.socketLog.find((x) => x.method === 'session.resume');
  assert.ok(resume, 'resumed');
  assert.deepEqual(Object.keys(resume.params).sort(), ['omit_messages', 'session_id']);
});

test('stock Hermes without the password patch points to the patch or session token', async () => {
  const f = fixture({ routes: { 'GET /auth/native/authorize': () => new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }) } });
  await assert.rejects(f.signIn(), /Reapply the patch, or sign in with the dashboard session token/);
  assert.equal(f.secure.size, 0);
});

test('unsafe password login without native authorize contract fails closed', async () => {
  const f = fixture({ routes: { 'GET /auth/native/authorize': () => json({ native_password: true }, 200), 'POST /auth/password-login': () => json({ next: '/' }, 200, { 'set-cookie': 'hermes_session_at=BAD' }) } });
  await assert.rejects(f.signIn(), /native sign-in code/);
  assert.equal(f.secure.size, 0);
});


test('password sign-in rejects missing trusted entropy and HTTP', async () => {
  const f = fixture();
  await assert.rejects(f.service.config({ type: 'connect', base: BASE, username: 'u', password: 'p' }), /Secure randomness/);
  await assert.rejects(f.service.config({ type: 'connect', base: 'http://hermes.tail1234.ts.net:10443', username: 'u', password: 'p', auth_entropy: Array.from({ length: 56 }, (_, i) => i) }), /requires HTTPS/);
  assert.equal(f.calls.filter((c) => c.key === 'GET /auth/native/authorize').length, 0);
});

test('a login answer with neither a code nor a session says what to do', async () => {
  const f = fixture({ routes: { 'POST /auth/password-login': () => json({ ok: true, next: '/' }) } });
  await assert.rejects(f.signIn(), /session token/);
  assert.equal(f.secure.size, 0);
});

test('session-token dashboards sign in with the token', async () => {
  const f = fixture({ routes: { 'GET /api/status': () => json({ auth_required: false }) } });
  await assert.rejects(f.signIn(), /session token/);
  const status = await f.service.config({ type: 'connect', base: BASE, token: 'TOK' });
  assert.equal(status.kind, 'token');
  assert.equal(f.calls.at(-1).init.headers['X-Hermes-Session-Token'], 'TOK');
});

test('send_to_agent with no chat starts a new session and closes the socket after the ack', async () => {
  const f = fixture();
  await f.signIn();
  const result = await f.service.action({ action: 'send_to_agent', args: { message: 'Book the dentist' } });
  assert.equal(result.text, 'Sent to a new Hermes session.');
  assert.equal(result.session_id, 's-new');
  assert.equal(f.socketLog[0].open, 'wss://hermes.tail1234.ts.net:10443/api/ws?ticket=TICKET');
  const methods = f.socketLog.filter((x) => x.method).map((x) => x.method);
  assert.deepEqual(methods, ['session.create', 'prompt.submit']);
  const submit = f.socketLog.find((x) => x.method === 'prompt.submit');
  assert.deepEqual(Object.fromEntries(Object.entries(submit.params).filter(([key]) => key !== 'submission_id')), { session_id: 'rt-new', text: 'Book the dentist', queued: true });
  assert.match(submit.params.submission_id, /^index-\d+-\d+$/);
  assert.ok(f.socketLog.at(-1).close);
});

test('canonical unknown admission keeps routing and warns against resending', async () => {
  const receipt = { admission_id: 'a-unknown', ref: { profile_id: 'default', session_id: 's-new' }, sequence: 3, status: 'unknown', outcome: null, authority_epoch: 1, execution_generation: 1 };
  const f = fixture({ gateway: { 'prompt.submit': () => receipt } });
  await f.signIn();
  await f.service.config({ type: 'destination', destination: 'ongoing' });
  const result = await f.service.action({ action: 'send_to_agent', args: { message: 'once' } });
  assert.match(result.text, /outcome unknown/);
  assert.match(result.text, /before sending again/);
  assert.equal(result.session_id, 's-new');
  assert.equal(f.socketLog.filter((x) => x.method === 'prompt.submit').length, 1);
  assert.deepEqual(f.socketLog.find((x) => x.method === 'session.create').params, { source: 'gui' });
});
test('ongoing Index mode starts, continues, switches, and continues the replacement', async () => {
  let created = 0;
  const f = fixture({ gateway: { 'session.create': () => {
    created++;
    return { session_id: 'rt-new-' + created, stored_session_id: 's-new-' + created };
  } } });
  await f.signIn();
  await f.service.config({ type: 'destination', destination: 'ongoing' });
  async function send(message, chat_id) {
    return (await f.service.action({ action: 'send_to_agent', args: { message, chat_id } })).session_id;
  }
  assert.equal(await send('first'), 's-new-1');
  assert.equal(await send('follow-up'), 's-new-1');
  assert.equal(await send('fresh', 'new'), 's-new-2');
  assert.equal(await send('named one-off', 's-repo'), 's-repo');
  assert.equal(await send('second follow-up'), 's-new-2');
  assert.equal(created, 2);
});

test('spoken fresh-session prefix overrides the default and is not forwarded', async () => {
  let created = 0;
  const f = fixture({ gateway: { 'session.create': () => {
    created++;
    return { session_id: 'rt-new-' + created, stored_session_id: 's-new-' + created };
  } } });
  await f.signIn();
  await f.service.config({ type: 'destination', destination: 'ongoing' });
  const send = (message, chat_id) => f.service.action({ action: 'send_to_agent', args: { message, chat_id } });
  await send('Start here');
  assert.equal((await send('Discuss a new Hermes session, then stay here')).session_id, 's-new-1');
  await assert.rejects(send('New Hermes session.'), /Say a message/);
  assert.equal((await send('New Hermes session, then reply with Beta', 's-repo')).session_id, 's-new-2');
  assert.equal((await send('Follow up')).session_id, 's-new-2');
  assert.deepEqual(f.socketLog.filter(x => x.method === 'prompt.submit').map(x => x.params.text), [
    'Start here', 'Discuss a new Hermes session, then stay here', 'reply with Beta', 'Follow up',
  ]);
});

test('the fresh-session phrase can be changed in settings, and cleared back to the default', async () => {
  let created = 0;
  const f = fixture({ gateway: { 'session.create': () => {
    created++;
    return { session_id: 'rt-new-' + created, stored_session_id: 's-new-' + created };
  } } });
  await f.signIn();
  await f.service.config({ type: 'destination', destination: 'ongoing' });
  const send = (message, chat_id) => f.service.action({ action: 'send_to_agent', args: { message, chat_id } });
  assert.equal((await f.service.config({ type: 'status' })).freshPhrase, 'New Hermes session');
  const saved = await f.service.config({ type: 'freshPhrase', value: '  Fresh   start, ' });
  assert.equal(saved.freshPhrase, 'Fresh start');
  await send('Start here');
  assert.equal((await send('fresh start. Then plan the week')).session_id, 's-new-2');
  assert.equal((await send('New Hermes session, then stays put')).session_id, 's-new-2');
  await assert.rejects(send('Fresh start!'), /Say a message after “Fresh start”/);
  await assert.rejects(f.service.config({ type: 'freshPhrase', value: '?!' }), /at least one letter/);
  await assert.rejects(f.service.config({ type: 'freshPhrase', value: 'x'.repeat(61) }), /60 characters/);
  assert.equal((await f.service.config({ type: 'status' })).freshPhrase, 'Fresh start');
  assert.equal((await f.service.config({ type: 'freshPhrase', value: ' ' })).freshPhrase, 'New Hermes session');
  assert.equal((await send('New Hermes session: one more')).session_id, 's-new-3');
  assert.deepEqual(f.socketLog.filter(x => x.method === 'prompt.submit').map(x => x.params.text), [
    'Start here', 'plan the week', 'New Hermes session, then stays put', 'one more',
  ]);
});

test('a phrase with pattern characters matches literally', () => {
  const { freshPattern } = require(path.join(__dirname, '../src/plugin/index.js'));
  assert.ok(freshPattern('Hey (Hermes)+').test('hey (hermes)+ then go'));
  assert.ok(!freshPattern('Hey (Hermes)+').test('hey hermes then go'));
  assert.ok(!freshPattern('Hermes new').test('Hermes newer plan'));
});

test('an uncertain fresh send keeps the ongoing destination, without replay', async () => {
  let created = 0;
  const f = fixture({ gateway: {
    'session.create': () => ({ session_id: 'rt-new-' + (++created), stored_session_id: 's-new-' + created }),
    'prompt.submit': (p) => p.text === 'uncertain' ? 'drop' : { status: 'streaming' },
  } });
  await f.signIn();
  await f.service.config({ type: 'destination', destination: 'ongoing' });
  await f.service.action({ action: 'send_to_agent', args: { message: 'first', chat_id: 'new' } });
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'uncertain', chat_id: 'new' } }), /before sending again/);
  assert.equal((await f.service.config({ type: 'status' })).ongoingSessionId, 's-new-1');
  assert.equal(f.socketLog.filter(x => x.method === 'prompt.submit' && x.params.text === 'uncertain').length, 1);
});

test('chat_id resolves by id, exact title and unique partial title', async () => {
  const f = fixture();
  await f.signIn();
  assert.equal((await f.service.action({ action: 'send_to_agent', args: { message: 'x', chat_id: 'groceries' } })).text, 'Sent to "Groceries".');
  assert.equal((await f.service.action({ action: 'send_to_agent', args: { message: 'x', chat_id: 's-repo2' } })).session_id, 's-repo2');
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x', chat_id: 'repo' } }), /More than one/);
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x', chat_id: 'Old' } }), /No recent/);
  const resumes = f.socketLog.filter((x) => x.method === 'session.resume').map((x) => x.params.session_id);
  assert.deepEqual(resumes, ['s-groceries', 's-repo2']);
});

test('the default destination and messaging read-only setting apply', async () => {
  const f = fixture();
  await f.signIn();
  await f.service.config({ type: 'destination', destination: 's-repo' });
  assert.equal((await f.service.action({ action: 'send_to_agent', args: { message: 'x' } })).text, 'Sent to "Repo cleanup".');
  await f.service.config({ type: 'messagingReadOnly', value: true });
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x', chat_id: 'Groceries' } }), /telegram chat/);
});

test('latest destination rechecks server recency and honours explicit targets', async () => {
  let rows = [{ id: 's-a', title: 'Desktop A', source: 'webui' }];
  const f = fixture({ routes: { 'GET /api/sessions': (_, url) => {
    assert.equal(url.searchParams.get('order'), 'recent');
    return json({ sessions: rows });
  } } });
  await f.signIn();
  await f.service.config({ type: 'destination', destination: 'latest' });
  const send = (message, chat_id) => f.service.action({ action: 'send_to_agent', args: { message, chat_id } });
  assert.equal((await send('First')).session_id, 's-a');
  rows = [{ id: 's-archived', archived: true }, { id: 's-cron', source: 'cron' },
    { id: 's-b', title: 'Desktop B', source: 'webui' }, ...rows];
  assert.equal((await send('After a desktop chat')).session_id, 's-b');
  assert.equal((await send('Named one-off', 's-a')).session_id, 's-a');
  assert.equal((await send('New Hermes session, then Fresh')).session_id, 's-new');
  rows.unshift({ id: 's-new', title: 'Fresh', source: 'webui' });
  assert.equal((await send('Continue fresh')).session_id, 's-new');
});

test('latest destination skips messaging chats if read-only and never guesses when only excluded chats remain', async () => {
  const rows = [{ id: 's-tg', source: 'telegram' }, { id: 's-ui', source: 'webui' }];
  const f = fixture({ routes: { 'GET /api/sessions': () => json({ sessions: rows }) } });
  await f.signIn();
  await f.service.config({ type: 'destination', destination: 'latest' });
  await f.service.config({ type: 'messagingReadOnly', value: true });
  const send = () => f.service.action({ action: 'send_to_agent', args: { message: 'hello' } });
  assert.equal((await send()).session_id, 's-ui');
  rows.pop();
  await assert.rejects(send(), /No eligible recent Hermes conversation/);
  assert.equal(f.socketLog.filter(x => x.method === 'session.create').length, 0);
});

const ARM = 'POST /api/plugins/wristbound-voice/arm';

test('reply with voice arms the exact message, then sends the stock prompt.submit', async () => {
  const armed = [];
  const f = fixture({ routes: { [ARM]: (init) => { armed.push(JSON.parse(init.body)); return json({ armed: true, expires_at: 1 }); } } });
  const initial = await f.service.config({ type: 'status' });
  assert.equal(initial.voiceReplies, false);
  await f.signIn();
  await f.service.action({ action: 'send_to_agent', args: { message: 'default' } });
  assert.equal(armed.length, 0, 'off by default: nothing is armed');
  const enabled = await f.service.config({ type: 'voiceReplies', value: true });
  assert.equal(enabled.voiceReplies, true);
  const receipt = await f.service.action({ action: 'send_to_agent', args: { message: 'New Hermes session, then what is on today?' } });
  assert.equal(receipt.text, 'Sent to a new Hermes session.');
  assert.deepEqual(armed, [{ text: 'what is on today?' }]);
  const submits = f.socketLog.filter(x => x.method === 'prompt.submit');
  assert.deepEqual(submits.map(x => x.params.text), ['default', 'what is on today?']);
  assert.equal(new Set(submits.map(x => x.params.submission_id)).size, 2, 'separate logical turns have unique IDs');
  // Armed before the send, never after.
  const order = f.calls.map(c => c.key);
  assert.ok(order.indexOf(ARM) < order.lastIndexOf('POST /api/auth/ws-ticket'));
});

test('a voice capture to a busy chat still queues', async () => {
  const f = fixture({
    routes: { [ARM]: () => json({ armed: true }) },
    gateway: { 'prompt.submit': (p) => { assert.equal(p.queued, true); return { status: 'queued' }; } },
  });
  await f.signIn();
  await f.service.config({ type: 'voiceReplies', value: true });
  const receipt = await f.service.action({ action: 'send_to_agent', args: { message: 'later' } });
  assert.match(receipt.text, /^Queued for /);
});

test('without the Hermes voice plugin the message is sent once, as text', async () => {
  const f = fixture({ routes: { [ARM]: () => json({ detail: 'Not Found' }, 404) } });
  await f.signIn();
  await f.service.config({ type: 'voiceReplies', value: true });
  const receipt = await f.service.action({ action: 'send_to_agent', args: { message: 'plain text' } });
  assert.equal(f.socketLog.filter(x => x.method === 'prompt.submit').length, 1);
  assert.equal(receipt.text, 'Sent to a new Hermes session. No voice reply: the Hermes voice plugin is not set up.');
});

test('a sign-in failure while arming stops the send', async () => {
  const f = fixture({ routes: { [ARM]: () => json({ detail: 'Unauthorized' }, 403) } });
  await f.signIn();
  await f.service.config({ type: 'voiceReplies', value: true });
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'hi' } }), /rejected the sign-in/);
  assert.equal(f.socketLog.filter(x => x.method === 'prompt.submit').length, 0);
});

test('a queued prompt says so', async () => {
  const f = fixture({ gateway: { 'prompt.submit': () => ({ status: 'queued' }) } });
  await f.signIn();
  assert.match((await f.service.action({ action: 'send_to_agent', args: { message: 'x', chat_id: 'Groceries' } })).text, /^Queued for/);
});

test('a drop before submit is "not sent"; after submit it is uncertain and never resent', async () => {
  const before = fixture({ gateway: { 'session.create': () => 'drop' } });
  await before.signIn();
  await assert.rejects(before.service.action({ action: 'send_to_agent', args: { message: 'x' } }),
    (e) => e.code === 'PLUGIN_UNAVAILABLE' && /not sent/.test(e.message));
  const after = fixture({ gateway: { 'prompt.submit': () => 'drop' } });
  await after.signIn();
  await assert.rejects(after.service.action({ action: 'send_to_agent', args: { message: 'x' } }),
    (e) => e.code === 'UNKNOWN' && /before sending again/.test(e.message));
  assert.equal(after.socketLog.filter((x) => x.method === 'prompt.submit').length, 1);
});

test('server requests (approvals) are declined so other clients can answer', async () => {
  const f = fixture({ gateway: { 'prompt.submit': (params, socket) => {
    socket.onmessage({ data: JSON.stringify({ jsonrpc: '2.0', id: 'srq-1', method: 'approval', params: {} }) });
    return { status: 'streaming' };
  } } });
  await f.signIn();
  await f.service.action({ action: 'send_to_agent', args: { message: 'x' } });
  const reply = f.socketLog.find((x) => x.id === 'srq-1');
  assert.equal(reply.error.code, 4404);
});

test('tokens near expiry are refreshed once, under a lease', async () => {
  const f = fixture();
  await f.signIn();
  f.clock.now += 3550 * 1000; // inside the refresh margin
  await f.service.source({ category: 'agent', item: 'chats' });
  assert.equal(f.calls.filter((c) => c.key === 'POST /auth/native/refresh').length, 1);
  assert.equal(f.calls.at(-1).init.headers.Authorization, 'Bearer AT2');
  assert.equal(f.local.has('hermes.refresh.v1'), false);
  // Another run holding the lease: this run keeps its token instead of replaying the refresh.
  f.clock.now += 7200 * 1000;
  f.local.set('hermes.refresh.v1', JSON.stringify({ at: f.clock.now, id: 'other' }));
  await f.service.source({ category: 'agent', item: 'configured' });
  await f.service.source({ category: 'agent', item: 'chats' });
  assert.equal(f.calls.filter((c) => c.key === 'POST /auth/native/refresh').length, 1);
});

test('a rejected refresh asks for sign-in again', async () => {
  const f = fixture({ routes: { 'POST /auth/native/refresh': () => json({ detail: 'session_expired' }, 401) } });
  await f.signIn();
  f.clock.now += 3550 * 1000;
  await assert.rejects(f.service.source({ category: 'agent', item: 'chats' }), (e) => e.code === 'AUTH_REQUIRED');
  const configured = await f.service.source({ category: 'agent', item: 'configured' });
  assert.equal(configured.instances[0].properties.configured.boolean.value, false);
});

test('sources: configured, chats and status', async () => {
  const f = fixture();
  let configured = await f.service.source({ category: 'agent', item: 'configured' });
  assert.equal(configured.instances[0].properties.configured.boolean.value, false);
  await f.signIn();
  configured = await f.service.source({ category: 'agent', item: 'configured' });
  assert.equal(configured.instances[0].properties.configured.boolean.value, true);
  const chats = await f.service.source({ category: 'agent', item: 'chats' });
  assert.deepEqual(chats.instances.map((i) => i.instanceId), ['s-groceries', 's-repo', 's-repo2']);
  assert.equal(chats.instances[0].properties.preview.longText.text, 'Milk');
  assert.equal(chats.instances[0].properties.active.boolean.value, true);
  const status = await f.service.source({ category: 'hermes', item: 'status' });
  assert.equal(status.instances[0].properties.active_chats.numericValue.value, 1);
  assert.equal(status.instances[0].properties.latest_chat.longText.text, 'Groceries');
});

test('read_latest_reply returns the newest assistant text without MEDIA tags', async () => {
  const f = fixture({ routes: { 'GET /api/sessions/s-repo/messages': () => json({ messages: [
    { id: 9, role: 'assistant', content: 'Done. MEDIA:/home/h/.hermes/cache/audio/r.ogg' },
    { id: 8, role: 'user', content: 'tidy it' },
    { id: 7, role: 'assistant', content: 'older' },
  ] }) } });
  await f.signIn();
  const result = await f.service.action({ action: 'read_latest_reply', args: { chat_id: 'Repo cleanup' } });
  assert.equal(result.text, 'Done.');
});

test('signing out removes credentials', async () => {
  const f = fixture();
  await f.signIn();
  await f.service.config({ type: 'disconnect' });
  assert.equal(f.secure.size, 0);
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x' } }), (e) => e.code === 'AUTH_REQUIRED');
});

test('a gateway that never says ready times out as "not sent"', async () => {
  const f = fixture({ gateway: { ready: 'hang' } });
  await f.signIn();
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x' } }),
    (e) => e.code === 'PLUGIN_UNAVAILABLE' && /not sent/.test(e.message));
  assert.equal(f.socketLog.filter((x) => x.method === 'prompt.submit').length, 0);
  assert.ok(f.socketLog.some((x) => x.close), 'the socket is closed');
});

test('a stalled session.resume times out as "not sent"', async () => {
  const f = fixture({ gateway: { 'session.resume': () => 'hang' } });
  await f.signIn();
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x', chat_id: 'Groceries' } }),
    (e) => e.code === 'PLUGIN_UNAVAILABLE' && /not sent/.test(e.message));
  assert.equal(f.socketLog.filter((x) => x.method === 'prompt.submit').length, 0);
});

test('an unconfirmed prompt.submit times out as uncertain and is never resent', async () => {
  const f = fixture({ gateway: { 'prompt.submit': () => 'hang' } });
  await f.signIn();
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x' } }),
    (e) => e.code === 'UNKNOWN' && /before sending again/.test(e.message));
  assert.equal(f.socketLog.filter((x) => x.method === 'prompt.submit').length, 1);
});

const CANCEL = 'DELETE /api/plugins/wristbound-voice/arms/7';

test('a voice capture to a known chat arms that chat, and a send that never went cancels the arm', async () => {
  const armed = [], cancelled = [];
  const f = fixture({
    routes: {
      [ARM]: (init) => { armed.push(JSON.parse(init.body)); return json({ armed: true, arm_id: 7, expires_at: 1 }); },
      [CANCEL]: () => { cancelled.push(7); return json({ cancelled: true }); },
    },
    gateway: { 'session.resume': () => 'hang' },
  });
  await f.signIn();
  await f.service.config({ type: 'voiceReplies', value: true });
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'hello', chat_id: 'Groceries' } }), /not sent/);
  assert.deepEqual(armed, [{ text: 'hello', session_id: 's-groceries' }]);
  assert.deepEqual(cancelled, [7]);
});

test('an uncertain voice send keeps its arm: Hermes may still run it', async () => {
  const cancelled = [];
  const f = fixture({
    routes: {
      [ARM]: () => json({ armed: true, arm_id: 7 }),
      [CANCEL]: () => { cancelled.push(7); return json({ cancelled: true }); },
    },
    gateway: { 'prompt.submit': () => 'drop' },
  });
  await f.signIn();
  await f.service.config({ type: 'voiceReplies', value: true });
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'hello' } }), /before sending again/);
  assert.deepEqual(cancelled, []);
});

test('a declined prompt cancels its arm', async () => {
  const cancelled = [];
  const f = fixture({
    routes: {
      [ARM]: () => json({ armed: true, arm_id: 7 }),
      [CANCEL]: () => { cancelled.push(7); return json({ cancelled: true }); },
    },
    gateway: { sessionAuthority: false, 'prompt.submit': () => ({ status: 'rejected' }) },
  });
  await f.signIn();
  await f.service.config({ type: 'voiceReplies', value: true });
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'hello' } }), /declined/);
  assert.deepEqual(cancelled, [7]);
});


for (const timerMode of ['missing', 'blocked']) {
  test(`the script registers every handler with ${timerMode} timer globals`, async () => {
    const vm = require('node:vm');
    const fs = require('node:fs');
    const handlers = {};
    const store = {};
    const Pebble = {
      registerActionHandler: fn => { handlers.action = fn; },
      registerSourceHandler: fn => { handlers.source = fn; },
      registerConfigHandler: fn => { handlers.config = fn; },
      secureStorage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
    };
    const localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
    const context = vm.createContext({ Pebble, localStorage, fetch: async () => { throw new Error('offline'); }, console: { log() {} } });
    if (timerMode === 'blocked') {
      // Pebble Android 2.0.0's LOCKDOWN_JS installs getters, not undefined values.
      vm.runInContext(`['setTimeout', 'clearTimeout'].forEach(function (key) {
        Object.defineProperty(globalThis, key, {
          get: function () { throw new Error(key + ' is not available to plugins'); },
          configurable: true,
        });
      });`, context);
    }
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/plugin/index.js'), 'utf8'), context);
    assert.deepEqual(Object.keys(handlers).sort(), ['action', 'config', 'source']);
    const reply = await new Promise(resolve => handlers.config({ type: 'status' }, resolve));
    assert.equal(reply.signedIn, false);
    assert.equal(reply.freshPhrase, 'New Hermes session');
  });
}
