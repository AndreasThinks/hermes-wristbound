const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { createService, normaliseBase } = require(path.join(__dirname, '../src/plugin/index.js'));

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
  };
  f.service = createService(f.env);
  // Most tests run as a user who signed in with a password in an earlier plugin version: those
  // bearer tokens must keep working and refreshing now that new sign-ins take the session token.
  f.signIn = async () => {
    local.set('hermes.settings.v1', JSON.stringify({ base: BASE, destination: 'new', routingEpoch: 'epoch-1' }));
    secure.set('hermes.credentials.v1', JSON.stringify({ base: BASE, kind: 'native', provider: 'basic', username: 'andreas',
      access_token: 'AT1', refresh_token: 'RT1', expires_at: now / 1000 + 3600 }));
    return f.service.config({ type: 'status' });
  };
  return f;
}

test('addresses: https by default, http only inside a tailnet', () => {
  assert.equal(normaliseBase('hermes.tail1234.ts.net:10443/'), BASE);
  assert.equal(normaliseBase('http://hermes.tail1234.ts.net:9119'), 'http://hermes.tail1234.ts.net:9119');
  assert.throws(() => normaliseBase('http://192.168.1.4:9119'), /https/);
  assert.throws(() => normaliseBase('https://user@evil.example'), /not a dashboard/);
});

test('sign-in takes only the dashboard session token and keeps it in secure storage', async () => {
  const f = fixture({});
  await assert.rejects(f.service.config({ type: 'connect', base: BASE, username: 'u', password: 'p' }), /session token/);
  assert.equal(f.calls.length, 0);
  const status = await f.service.config({ type: 'connect', base: BASE, token: 'TOK' });
  assert.equal(status.signedIn, true);
  assert.equal(status.kind, 'token');
  assert.equal(JSON.parse(f.secure.get('hermes.credentials.v1')).token, 'TOK');
  assert.ok(!JSON.stringify([...f.local.values()]).includes('TOK'));
  assert.ok(!JSON.stringify(status).includes('TOK'));
});

test('a password sign-in saved by an earlier version keeps working', async () => {
  const f = fixture({});
  const status = await f.signIn();
  assert.equal(status.signedIn, true);
  assert.equal(status.kind, 'native');
  await f.service.action({ action: 'send_to_agent', args: { message: 'hi' } });
  assert.equal(f.calls.find((c) => c.key === 'POST /api/auth/ws-ticket').init.headers.Authorization, 'Bearer AT1');
});

test('session.resume sends only params the canonical gateway accepts', async () => {
  const f = fixture({});
  await f.signIn();
  await f.service.action({ action: 'send_to_agent', args: { message: 'hi', chat_id: 's-repo2' } });
  const resume = f.socketLog.find((x) => x.method === 'session.resume');
  assert.ok(resume, 'resumed');
  assert.deepEqual(Object.keys(resume.params).sort(), ['omit_messages', 'session_id']);
});

test('session-token dashboards sign in with the token', async () => {
  const f = fixture({ routes: { 'GET /api/status': () => json({ auth_required: false }) } });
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


// --- Watch face item and quick actions ---

const APPROVAL = { kind: 'approval', prompt_id: 'ap-1', execution_generation: 4, choices: ['once', 'deny', 'session'],
  command: 'rm -rf build\n  && make', description: 'Delete the build folder', created_at: 1_799_999_990 };
const live = (...rows) => ({ 'session.active_list': () => ({ sessions: rows.map(([id, status]) => ({ id, status, title: id })) }) });
const holding = (prompts) => ({
  'session.resume': (p) => ({ session_id: p.session_id, running: true, prompts: prompts[p.session_id] || [] }),
});
const MESSAGES = 'GET /api/sessions/s-groceries/messages';
const answers = (f) => f.socketLog.filter((x) => x.method === 'approval.respond').map((x) => x.params);

test('hermes/watch gives unread count, state and the start of the latest reply', async () => {
  const rows = [
    { id: 's-cron', title: 'Nightly', source: 'cron', unread: true },
    { id: 's-groceries', title: 'Groceries', source: 'telegram', unread: true },
    { id: 's-repo', title: 'Repo', source: 'cli', unread: false },
    { id: 's-hidden', title: 'Hidden', source: 'gui', hidden: true, unread: true },
  ];
  const long = '## Done\n\n**All** the [shopping](https://x.example) is `sorted` MEDIA:/a.ogg ' + 'and more words '.repeat(40);
  const f = fixture({
    routes: { 'GET /api/sessions': () => json({ sessions: rows }), [MESSAGES]: () => json({ messages: [{ id: 1, role: 'assistant', content: long }] }) },
    gateway: live(['s-repo', 'idle'], ['s-groceries', 'working']),
  });
  await f.signIn();
  const out = await f.service.source({ category: 'hermes', item: 'watch' });
  assert.equal(out.instances.length, 1);
  const p = out.instances[0].properties;
  assert.deepEqual(p.unread, { numericValue: { value: 1, min: 0 }, shortText: { text: '1' }, longText: { text: '1 unread' } });
  assert.equal(p.state.shortText.text, 'Working');
  assert.match(p.reply.longText.text, /^Done All the shopping is sorted and more .*\.\.\.$/);
  assert.ok(p.reply.longText.text.length <= 400);
});

test('hermes/watch: waiting outranks working, and no live chats is idle', async () => {
  for (const [rows, short, long] of [
    [[['a', 'working'], ['b', 'waiting']], 'Waiting', 'Waiting on you'],
    [[['a', 'starting']], 'Working', 'Working'],
    [[], 'Idle', 'Idle'],
  ]) {
    const f = fixture({ gateway: live(...rows) });
    await f.signIn();
    const p = (await f.service.source({ category: 'hermes', item: 'watch', properties: ['state'] })).instances[0].properties;
    assert.deepEqual(p.state, { shortText: { text: short }, longText: { text: long } });
    assert.ok(!f.calls.some((c) => c.key === MESSAGES), 'the reply is not fetched when not asked for');
  }
});

test('hermes/watch leaves out what Hermes cannot answer and keeps the rest', async () => {
  const f = fixture({
    routes: { [MESSAGES]: () => json({ messages: [{ id: 1, role: 'assistant', content: 'Hi' }] }) },
    gateway: { ready: 'hang' }, timeouts: { ready: 30, call: 30, submit: 30, read: 30 },
  });
  await f.signIn();
  const p = (await f.service.source({ category: 'hermes', item: 'watch' })).instances[0].properties;
  assert.deepEqual(Object.keys(p).sort(), ['name', 'reply']); // no gateway: no state; no read marks: no count
});

test('hermes/approvals lists what is waiting, oldest first, without answering it', async () => {
  const f = fixture({ gateway: {
    ...live(['s-repo', 'waiting'], ['s-groceries', 'waiting'], ['s-old', 'working']),
    ...holding({ 's-repo': [{ ...APPROVAL, prompt_id: 'ap-2', created_at: 1_799_999_995 }], 's-groceries': [APPROVAL, { kind: 'clarify', prompt_id: 'q', question: '?' }] }),
  } });
  await f.signIn();
  const out = await f.service.source({ category: 'hermes', item: 'approvals' });
  assert.deepEqual(out.instances.map((i) => [i.instanceId, i.properties.name.shortText.text]), [['ap-1', 'Groceries'], ['ap-2', 'Repo cleanup']]);
  assert.equal(out.instances[0].properties.command.longText.text, 'rm -rf build && make');
  assert.equal(out.instances[0].properties.asked.timestamp.value, 1_799_999_990);
  assert.deepEqual(f.socketLog.filter((x) => x.method === 'session.resume').map((x) => x.params),
    ['s-repo', 's-groceries'].map((session_id) => ({ session_id, omit_messages: true })));
  assert.equal(answers(f).length, 0);
});

test('a tap on a shown approval answers exactly that one, once', async () => {
  const f = fixture({ gateway: { ...live(['s-repo', 'waiting']), ...holding({ 's-repo': [APPROVAL, { ...APPROVAL, prompt_id: 'ap-2' }] }),
    'approval.respond': () => ({ status: 'resolved' }) } });
  await f.signIn();
  const out = await f.service.action({ action: 'approve', args: { instanceId: 'ap-2' } });
  assert.match(out.text, /^Approved once: rm -rf build/);
  assert.deepEqual(out.refreshed, ['hermes/approvals', 'hermes/watch']);
  assert.deepEqual(answers(f), [{ session_id: 's-repo', execution_generation: 4, prompt_id: 'ap-2', choice: 'once' }]);
  assert.match((await f.service.action({ action: 'approve', args: { instanceId: 'gone' } })).text, /already answered or has expired/);
  assert.equal(answers(f).length, 1);
});

test('a bare Approve never answers an approval the watch has not shown', async () => {
  let prompts = [APPROVAL];
  const f = fixture({ gateway: { ...live(['s-repo', 'waiting']),
    'session.resume': (p) => ({ session_id: p.session_id, prompts }),
    'approval.respond': (p) => { prompts = prompts.filter((x) => x.prompt_id !== p.prompt_id); return { status: 'resolved' }; } } });
  await f.signIn();
  const press = (action) => f.service.action({ action, args: {} });
  assert.match((await press('approve')).text, /^Check first: rm -rf build && make\. Approve again/);
  f.clock.now += 1000;
  assert.match((await press('approve')).text, /^Check first/, 'a double tap is not a confirmation');
  f.clock.now += 1500;
  assert.match((await press('approve')).text, /^Approved once/);
  // The next one arrives and is read by the watch: a stray second tap must not take it.
  prompts = [{ ...APPROVAL, prompt_id: 'ap-2', command: 'git push' }];
  await f.service.source({ category: 'hermes', item: 'approvals' });
  assert.match((await press('approve')).text, /^Check first: git push/);
  // Answering a different one by id leaves the one on show where it was.
  prompts.push({ ...APPROVAL, prompt_id: 'ap-3', command: 'ls', created_at: 1_799_999_999 });
  await f.service.action({ action: 'deny', args: { instanceId: 'ap-3' } });
  f.clock.now += 3000;
  assert.equal((await press('deny')).text, 'Denied: git push');
  assert.deepEqual(answers(f).map((p) => [p.prompt_id, p.choice]), [['ap-1', 'once'], ['ap-3', 'deny'], ['ap-2', 'deny']]);
  assert.equal((await press('approve')).text, 'Hermes is waiting for an answer, not an approval. Reply in Hermes.');
});

test('approving a batch of scheduled jobs names every job; denying names none', async () => {
  const f = fixture({ gateway: { ...live(['s-repo', 'waiting']), ...holding({ 's-repo': [{ ...APPROVAL, jobs: [{ index: 1 }, { index: 2 }] }] }),
    'approval.respond': () => ({ status: 'resolved' }) } });
  await f.signIn();
  await f.service.action({ action: 'approve', args: { instanceId: 'ap-1' } });
  await f.service.action({ action: 'deny', args: { instanceId: 'ap-1' } });
  assert.deepEqual(answers(f).map((p) => p.include), [[1, 2], undefined]);
});

test('approval failures say whether anything was answered', async () => {
  const run = async (gateway) => {
    const f = fixture({ gateway: { ...live(['s-repo', 'waiting']), ...holding({ 's-repo': [APPROVAL] }), ...gateway } });
    await f.signIn();
    return f.service.action({ action: 'approve', args: { instanceId: 'ap-1' } }).then(() => assert.fail(), (e) => e.message);
  };
  assert.match(await run({ 'approval.respond': () => 'hang' }), /did not confirm the answer; check Hermes/);
  assert.match(await run({ 'approval.respond': () => ({ error: { code: 4009, message: 'stale_generation' } }) }), /did not take the answer \(stale_generation\)/);
  assert.match(await run({ 'session.active_list': () => 'hang' }), /; nothing was answered$/);
  assert.match(await run({ sessionAuthority: false }), /too old to answer approvals/);
});

test('an older gateway is never resumed just to look for approvals', async () => {
  const f = fixture({ gateway: { ...live(['s-repo', 'waiting']), sessionAuthority: false } });
  await f.signIn();
  await assert.rejects(f.service.source({ category: 'hermes', item: 'approvals' }), /too old/);
  assert.equal(f.socketLog.filter((x) => x.method === 'session.resume').length, 0);
});

test('continue_last_chat picks up the latest chat whatever the destination, and ignores a double tap', async () => {
  const f = fixture({});
  await f.signIn(); // destination: new
  const submits = () => f.socketLog.filter((x) => x.method === 'prompt.submit').map((x) => [x.params.session_id, x.params.text]);
  assert.match((await f.service.action({ action: 'continue_last_chat' })).text, /^Sent to "Groceries"/);
  assert.match((await f.service.action({ action: 'continue_last_chat', args: {} })).text, /^Already asked/);
  assert.deepEqual(submits(), [['rt-s-groceries', 'Continue.']]);
  await f.service.action({ action: 'continue_last_chat', args: { message: 'Add milk' } });
  f.clock.now += 16000;
  await f.service.action({ action: 'continue_last_chat', args: {} });
  assert.deepEqual(submits().slice(1), [['rt-s-groceries', 'Add milk'], ['rt-s-groceries', 'Continue.']]);
  assert.equal(JSON.parse(f.local.get('hermes.settings.v1')).ongoingSessionId, undefined);
});

test('continue_last_chat can be pressed again when it was certainly not sent, but not when unsure', async () => {
  for (const [gateway, retry] of [[{ 'session.resume': () => 'hang' }, true], [{ 'prompt.submit': () => 'hang' }, false]]) {
    const f = fixture({ gateway });
    await f.signIn();
    await assert.rejects(f.service.action({ action: 'continue_last_chat' }));
    const again = f.service.action({ action: 'continue_last_chat' });
    if (retry) await assert.rejects(again, /not sent/);
    else assert.match((await again).text, /^Already asked/);
  }
});

const readLog = (f) => f.service.config({ type: 'debugLog' });

test('the debug log is off by default, and turning it off deletes it', async () => {
  const f = fixture();
  await f.signIn();
  await f.service.action({ action: 'send_to_agent', args: { message: 'one' } });
  assert.deepEqual(await readLog(f), { on: false, entries: [] });
  assert.ok(!f.local.has('hermes.debug.v1'));
  await f.service.config({ type: 'debugLog', on: true });
  const result = await f.service.action({ action: 'send_to_agent', args: { message: 'two' } });
  assert.deepEqual(Object.keys(result).sort(), ['refreshed', 'session_id', 'text']);
  await f.service.config({ type: 'debugLog', on: true });
  assert.equal((await readLog(f)).entries.length, 1, 'turning it on again keeps it');
  assert.deepEqual((await f.service.config({ type: 'debugLog', clear: true })), { on: true, entries: [] });
  await f.service.config({ type: 'debugLog', on: false });
  assert.ok(!f.local.has('hermes.debug.v1'));
  await f.service.config({ type: 'debugLog', clear: true });
  assert.equal((await readLog(f)).on, false, 'clearing does not turn it on');
});

test('the debug log follows a send without keeping its words, chat title, address or token', async () => {
  const f = fixture();
  await f.signIn();
  await f.service.config({ type: 'debugLog', on: true });
  await f.service.action({ action: 'send_to_agent', args: { message: 'Buy secret milk', chat_id: 'Groceries' } });
  await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x', chat_id: 'repo' } }), /Repo cleanup/);
  const [failed, sent] = (await readLog(f)).entries;
  assert.equal(sent.result, 'accepted');
  assert.equal(sent.length, 15);
  assert.equal(sent.steps.at(-1).text, 'Hermes answered: started');
  assert.equal(failed.result, 'not sent');
  assert.equal(failed.detail, 'INVALID_ARGS: More than one Hermes chat matches "..."');
  assert.doesNotMatch(f.local.get('hermes.debug.v1'), /secret|Groceries|Repo|tail1234|AT1|TICKET/);
});

test('the debug log tells not sent from uncertain, and names an unreachable Hermes', async () => {
  const lost = fixture({ gateway: { 'prompt.submit': () => 'drop' } });
  const early = fixture({ gateway: { 'session.create': () => 'drop' } });
  const offline = fixture({ routes: { 'POST /api/auth/ws-ticket': () => { throw new Error('offline'); } } });
  for (const [f, result] of [[lost, 'uncertain'], [early, 'not sent'], [offline, 'not sent']]) {
    await f.signIn();
    await f.service.config({ type: 'debugLog', on: true });
    await assert.rejects(f.service.action({ action: 'send_to_agent', args: { message: 'x' } }));
    assert.equal((await readLog(f)).entries[0].result, result);
  }
  assert.equal((await readLog(offline)).entries[0].detail, 'PLUGIN_UNAVAILABLE: Could not reach Hermes at the saved address');
});

test('a run the phone app ends part-way still shows where it stopped', async () => {
  for (const [method, result] of [['session.create', 'not sent'], ['prompt.submit', 'uncertain']]) {
    const f = fixture({ gateway: { [method]: () => 'hang' }, timeouts: { ready: 1e6, call: 1e6, submit: 1e6 } });
    f.env.setTimeout = () => null; f.env.clearTimeout = () => {}; // as on the phone: no timers
    f.service = createService(f.env);
    await f.signIn();
    await f.service.config({ type: 'debugLog', on: true });
    f.service.action({ action: 'send_to_agent', args: { message: 'x' } }); // never settles
    await new Promise((done) => setTimeout(done, 20));
    assert.equal((await readLog(f)).entries[0].result, 'in progress');
    f.clock.now += 30000;
    const [entry] = (await readLog(f)).entries;
    assert.equal(entry.result, result);
    assert.match(entry.detail, /ended the run/);
  }
});

test('the debug log keeps the newest 30, and a full store never stops a send', async () => {
  const f = fixture();
  await f.signIn();
  await f.service.config({ type: 'debugLog', on: true });
  for (let i = 1; i <= 32; i++) await f.service.action({ action: 'send_to_agent', args: { message: 'x'.repeat(i) } });
  const { entries } = await readLog(f);
  assert.equal(entries.length, 30);
  assert.equal(entries[0].length, 32);
  f.env.local.setItem = () => { throw new Error('quota'); };
  assert.match((await f.service.action({ action: 'send_to_agent', args: { message: 'still goes' } })).text, /^Sent to/);
});

test('button actions take no required arguments, and every handled source and action is declared', () => {
  const { plugin } = require('../package.json').pebble;
  const action = (name) => plugin.actions.find((a) => a.name === name);
  for (const name of ['approve', 'deny', 'continue_last_chat']) assert.equal(action(name).parameters.required, undefined, name);
  // Watch apps offer the first action bound to a reading as its default tap: that must not be Approve.
  assert.equal(plugin.actions.find((a) => (a.targets || []).includes('hermes/approvals')).name, 'deny');
  assert.equal(action('approve').requiresConfirmation, true);
  for (const name of ['approve', 'deny']) assert.deepEqual(action(name).callerPermissions, ['AnswerApprovals']);
  for (const item of ['watch', 'approvals']) {
    assert.deepEqual(plugin.sources.find((s) => s.items.includes(item)).callerPermissions, ['ReadHermes']);
  }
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
