'use strict';
// Hermes for Pebble: a plugin that sends messages to Hermes Agent sessions from Index and any
// Pebble app, and serves the session list and a small status reading.
//
// It talks to the Hermes dashboard the same way the Wristbound Android companion does
// (docs/HERMES_API.md): REST for the session list and transcript, and one short-lived gateway
// WebSocket per send (session.resume or session.create, then prompt.submit). Plugins only run per
// request, so nothing here waits for Hermes' answer: a send returns once Hermes has accepted the
// prompt, and the turn carries on server-side after the socket closes.

var CREDENTIALS = 'hermes.credentials.v1'; // Pebble.secureStorage: dashboard tokens
var SETTINGS = 'hermes.settings.v1';       // localStorage: address, default destination
var SESSIONS = 'hermes.sessions.v1';       // localStorage: last session list, for name lookups
var REFRESH_LEASE = 'hermes.refresh.v1';   // localStorage: who is rotating the refresh token
var SHOWN = 'hermes.shown.v1';             // localStorage: the approval a watch was last given to show
var CONTINUED = 'hermes.continued.v1';     // localStorage: the last bare "Continue", against double taps
var DEBUG_LOG = 'hermes.debug.v1';         // localStorage: the optional log of sends; absent when off
var DEBUG_ENTRIES = 30;
// The phone app ends a run at about 20 s without telling it, so an older entry with no end was cut off.
var RUN_LIMIT_MS = 25000;
var SESSION_LIST_TTL_MS = 2 * 60 * 1000;
var REFRESH_MARGIN_S = 120;
var LEASE_MS = 15000;
var MAX_MESSAGE = 8000;
// How long a send waits on the gateway. Before prompt.submit leaves the phone a timeout means
// "not sent"; after it, "uncertain". Plugin runs are short, so these stay well inside them.
var TIMEOUTS = { ready: 10000, call: 15000, submit: 20000, read: 6000 }; // read: a source has 10 s in all
// Bare Approve and Deny buttons cannot say which approval they mean, so they answer the one the watch
// was given to show, and only once it has been there long enough to be read (not a double tap).
var SHOWN_MIN_MS = 2000;
var CONTINUE_REPEAT_MS = 15000;
var MAX_WAITING_CHATS = 8;
// Long enough to fill a watch screen; a face shows what fits and cuts the rest itself.
var REPLY_PREVIEW = 400;
var COMMAND_PREVIEW = 160;
// The companion Hermes plugin (hermes-plugin/wristbound-voice) that speaks replies on request.
var VOICE_PLUGIN = 'wristbound-voice';
var MESSAGING_SOURCES = ['telegram', 'discord', 'slack', 'whatsapp', 'signal', 'matrix', 'email', 'sms'];
var NEW = ['new', 'new session', 'new chat', 'new task'];
// The spoken command that starts a fresh session when it leads a capture. Settings can change it.
var DEFAULT_FRESH_PHRASE = 'New Hermes session';
var MAX_FRESH_PHRASE = 60;
var PHRASE_GAP = '[\\s,.:;!?]+'; // transcripts vary the punctuation between spoken words

// A tidy phrase from settings input, or null when it cannot work as a command.
function cleanFreshPhrase(value) {
  var words = String(value == null ? '' : value).split(/[\s,.:;!?]+/).filter(Boolean);
  var phrase = words.join(' ');
  if (!phrase || phrase.length > MAX_FRESH_PHRASE || !/[A-Za-z0-9\u00c0-\uffff]/.test(phrase)) return null;
  return phrase;
}

// Matches the phrase at the start of a message, then an optional "then", up to the message itself.
function freshPattern(phrase) {
  var words = (cleanFreshPhrase(phrase) || DEFAULT_FRESH_PHRASE).split(' ').map(function (w) {
    return w.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');
  });
  return new RegExp('^' + words.join(PHRASE_GAP) +
    '(?:(?:\\s*[,:.!?;]\\s*(?:then\\b\\s*[,:;]?\\s*)?)|\\s+then\\b\\s*[,:;]?\\s*|$)', 'i');
}

function PluginError(code, message) {
  var error = new Error(message);
  error.code = code;
  return error;
}

// --- Small pure helpers -------------------------------------------------------------------------

function normaliseBase(raw) {
  var text = String(raw || '').trim();
  if (!text) throw PluginError('INVALID_ARGS', 'Enter the dashboard address');
  if (!/^[a-z]+:\/\//i.test(text)) text = 'https://' + text;
  var match = /^(https?):\/\/([^\/?#@\s]+)(\/[^?#\s]*)?$/i.exec(text);
  if (!match) throw PluginError('INVALID_ARGS', 'That is not a dashboard address');
  var scheme = match[1].toLowerCase();
  var host = match[2].toLowerCase();
  var hostname = host.replace(/:\d+$/, '');
  // Same rule as the companion: plain HTTP only inside a tailnet, where WireGuard encrypts it.
  if (scheme === 'http' && !/\.ts\.net$/.test(hostname)) {
    throw PluginError('INVALID_ARGS', 'Use https, or a *.ts.net tailnet address');
  }
  var path = (match[3] || '').replace(/\/+$/, '');
  return scheme + '://' + host + path;
}

function hostOf(base) { return base.replace(/^https?:\/\//, '').replace(/[\/:].*$/, ''); }

function cleanText(text) {
  return String(text || '')
    .replace(/MEDIA:\S+/g, '')
    .replace(/\[\[audio_as_voice\]\]/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function messageText(row) {
  var content = row && row.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(function (part) { return part && (part.text || (typeof part === 'string' ? part : '')) || ''; }).join('');
  }
  return '';
}

function sessionTitle(row) {
  return String(row.title || row.preview || 'Untitled').replace(/\s+/g, ' ').trim().slice(0, 80);
}

// One plain line for a watch: no Markdown marks, cut at a word.
function preview(text, max) {
  var line = cleanText(text)
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ').trim();
  return shorten(line, max);
}

function shorten(line, max) {
  if (line.length <= max) return line;
  var cut = line.slice(0, max - 3);
  var space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : cut) + '...';
}

function isMessagingSource(source) { return MESSAGING_SOURCES.indexOf(String(source || '').toLowerCase()) >= 0; }

// --- The service ---------------------------------------------------------------------------------

function createService(env) {
  var secure = env.secure, local = env.local, http = env.fetch, Socket = env.WebSocket;
  var now = env.now || Date.now;
  var nextSubmissionId = 0;
  var timeouts = Object.assign({}, TIMEOUTS, env.timeouts || {});
  // Pebble Android blocks timer globals with throwing getters; even a typeof
  // check can fail there. Fall back to the host's own request limit.
  var schedule = env.setTimeout, cancel = env.clearTimeout;
  try {
    var candidateSchedule = schedule || globalThis.setTimeout;
    var candidateCancel = cancel || globalThis.clearTimeout;
    schedule = candidateSchedule;
    cancel = candidateCancel;
  } catch (e) { /* The host does not expose timers. */ }
  var hasTimers = typeof schedule === 'function' && typeof cancel === 'function';
  var later = hasTimers ? schedule : function () { return null; };
  var cancelLater = hasTimers ? cancel : function () {};

  function readLocal(key) { try { return JSON.parse(local.getItem(key)) || null; } catch (e) { return null; } }
  function writeLocal(key, value) {
    try { if (value == null) local.removeItem(key); else local.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  // --- Debug log ---
  // One entry per message, saved at every step, because the phone app can end a run without warning:
  // the last step saved is then where it stopped. It never holds message text, chat titles or the address.

  function startTrace(name, facts) {
    var startedAt = now();
    var id = String(startedAt) + '-' + Math.random().toString(36).slice(2, 8);
    var entry = Object.assign({ id: id, at: startedAt, action: name, steps: [] }, facts);
    function save(isNew) {
      var log = readLocal(DEBUG_LOG);
      if (!log || !Array.isArray(log.entries)) return; // off, or turned off meanwhile
      var index = log.entries.findIndex(function (e) { return e.id === id; });
      if (index >= 0) log.entries[index] = entry;
      else if (isNew) log.entries.unshift(entry);
      else return; // cleared meanwhile
      log.entries = log.entries.slice(0, DEBUG_ENTRIES);
      writeLocal(DEBUG_LOG, log);
    }
    save(true);
    return {
      step: function (text) { entry.steps.push({ ms: now() - startedAt, text: text }); save(); },
      sending: function () { entry.sending = true; this.step('Handing the message to Hermes'); },
      end: function (result, detail) {
        entry.result = result;
        entry.detail = detail || '';
        entry.ms = now() - startedAt;
        save();
      },
    };
  }

  // Error text can quote a chat title, what was asked for, or the address.
  function withoutNames(text) {
    var base = settings().base;
    text = String(text || '').replace(/".*"/g, '"..."').replace(/(matches "\.\.\."): .*/, '$1');
    return base ? text.split(hostOf(base)).join('the saved address') : text;
  }

  async function traced(name, args, run) {
    var message = String(args.message || '').trim();
    var trace = startTrace(name, { length: message.length, named: !!args.chat_id, destination: destinationKind() });
    try {
      var result = await run(trace);
      trace.end(result.uncertain ? 'uncertain' : result.skipped ? 'skipped' : 'accepted');
      delete result.uncertain;
      delete result.skipped;
      return result;
    } catch (error) {
      var known = error && error.code;
      trace.end(error && error.sent === true && !error.notSent ? 'uncertain' : 'not sent',
        known ? error.code + ': ' + withoutNames(error.message) : 'Unexpected ' + (error && error.name || 'error'));
      throw error;
    }
  }

  function destinationKind() {
    var chosen = settings().destination || 'new';
    return ['new', 'ongoing', 'latest'].indexOf(chosen) >= 0 ? chosen : 'chosen chat';
  }

  function debugLog() {
    var log = readLocal(DEBUG_LOG);
    return { on: !!log, entries: (log && log.entries || []).map(function (entry) {
      var result = entry.result;
      var detail = entry.detail || '';
      if (!result && now() - entry.at > RUN_LIMIT_MS) {
        result = entry.sending ? 'uncertain' : 'not sent';
        detail = 'The Pebble app ended the run before it finished';
      }
      return Object.assign({}, entry, { result: result || 'in progress', detail: detail });
    }) };
  }

  async function credentials() {
    try { return JSON.parse(await secure.getItem(CREDENTIALS)) || null; } catch (e) { return null; }
  }
  async function saveCredentials(value) {
    if (value == null) await secure.removeItem(CREDENTIALS);
    else await secure.setItem(CREDENTIALS, JSON.stringify(value));
  }
  function settings() { return readLocal(SETTINGS) || {}; }

  async function request(base, path, init) {
    var response;
    try {
      response = await http(base + path, init || {});
    } catch (e) {
      if (e && e.name === 'NotAllowedError') {
        throw PluginError('PERMISSION_DENIED', 'Allow Hermes to connect to ' + hostOf(base) + ' in the Pebble app');
      }
      throw PluginError('PLUGIN_UNAVAILABLE', 'Could not reach Hermes at ' + hostOf(base));
    }
    return response;
  }
  async function readJson(response, what) {
    try { return await response.json(); } catch (e) { throw PluginError('UNKNOWN', 'Hermes sent an unreadable ' + what); }
  }

  // --- Sign-in ---

  async function signInWithToken(base, token) {
    token = String(token || '').trim();
    if (!token || /[\r\n]/.test(token)) throw PluginError('INVALID_ARGS', 'Enter the dashboard session token');
    var response = await request(base, '/api/sessions?limit=1', { headers: { 'X-Hermes-Session-Token': token } });
    if (response.status === 401 || response.status === 403) throw PluginError('AUTH_REQUIRED', 'Hermes did not accept that token');
    if (response.status !== 200) throw PluginError('UNKNOWN', 'Hermes answered ' + response.status);
    return { base: base, kind: 'token', token: token };
  }

  // Hermes revokes a session whose refresh token is replayed, and two plugin runs can overlap, so a
  // run only refreshes while it holds the lease; the other one keeps the access token it has.
  async function refresh(current) {
    if (!current.refresh_token) return null;
    var lease = readLocal(REFRESH_LEASE);
    if (lease && now() - lease.at < LEASE_MS) return current;
    // Lease IDs distinguish overlapping runs, not credentials or PKCE state.
    var mine = { at: now(), id: String(now()) + '-' + Math.random().toString(36).slice(2) };
    writeLocal(REFRESH_LEASE, mine);
    if ((readLocal(REFRESH_LEASE) || {}).id !== mine.id) return current;
    try {
      var latest = await credentials();
      if (latest && latest.refresh_token !== current.refresh_token) return latest; // someone else rotated
      var response = await request(current.base, '/auth/native/refresh', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: current.refresh_token, provider: current.provider }),
      });
      if (response.status === 401) {
        var expired = Object.assign({}, current, { access_token: '', refresh_token: '', expired: true });
        await saveCredentials(expired);
        return null;
      }
      if (response.status !== 200) return current; // 5xx: keep the tokens, try next time
      var tokens = await readJson(response, 'refresh answer');
      var next = Object.assign({}, current, {
        access_token: tokens.access_token, refresh_token: tokens.refresh_token || current.refresh_token,
        expires_at: tokens.expires_at || 0,
      });
      await saveCredentials(next);
      return next;
    } finally {
      writeLocal(REFRESH_LEASE, null);
    }
  }

  async function signedIn() {
    var current = await credentials();
    if (!current || current.expired) throw PluginError('AUTH_REQUIRED', 'Sign in to Hermes in the plugin settings');
    if (current.kind === 'native' && current.expires_at && current.expires_at - now() / 1000 < REFRESH_MARGIN_S) {
      current = await refresh(current);
      if (!current) throw PluginError('AUTH_REQUIRED', 'Hermes sign-in expired; sign in again in the plugin settings');
    }
    return current;
  }

  function authHeaders(current, extra) {
    var headers = Object.assign({}, extra || {});
    if (current.kind === 'token') headers['X-Hermes-Session-Token'] = current.token;
    else headers.Authorization = 'Bearer ' + current.access_token;
    return headers;
  }

  async function api(path, init) {
    var current = await signedIn();
    init = init || {};
    var response = await request(current.base, path, Object.assign({}, init, { headers: authHeaders(current, init.headers) }));
    if (response.status === 401 && current.kind === 'native') {
      var renewed = await refresh(current);
      if (!renewed || renewed === current) throw PluginError('AUTH_REQUIRED', 'Hermes sign-in expired; sign in again in the plugin settings');
      response = await request(renewed.base, path, Object.assign({}, init, { headers: authHeaders(renewed, init.headers) }));
    }
    if (response.status === 401 || response.status === 403) throw PluginError('AUTH_REQUIRED', 'Hermes rejected the sign-in');
    if (response.status < 200 || response.status >= 300) throw PluginError('UNKNOWN', 'Hermes answered ' + response.status);
    return readJson(response, 'answer');
  }

  // --- Sessions ---

  async function listSessions(limit) {
    var body = await api('/api/sessions?order=recent&limit=' + Math.max(1, Math.min(limit || 30, 50)));
    var rows = (body.sessions || []).filter(function (row) { return row && row.id && !row.archived; });
    writeLocal(SESSIONS, { at: now(), rows: rows.map(function (row) {
      return { id: row.id, title: sessionTitle(row), source: row.source || '' };
    }) });
    return rows;
  }
  async function knownSessions() {
    var cached = readLocal(SESSIONS);
    if (cached && now() - cached.at < SESSION_LIST_TTL_MS) return cached.rows;
    await listSessions(50);
    return (readLocal(SESSIONS) || { rows: [] }).rows;
  }

  // The chats a person talks in: not hidden ones, scheduled jobs or subagents.
  function isConversation(row) {
    var source = String(row.source || '').toLowerCase();
    return !row.hidden && source !== 'cron' && source !== 'subagent';
  }

  // Read fresh on every send. The cached selector list can miss a chat just opened elsewhere.
  async function latestConversation() {
    var readOnly = settings().messagingReadOnly;
    var latest = (await listSessions(50)).find(function (row) {
      return isConversation(row) && !(readOnly && isMessagingSource(row.source));
    });
    if (!latest) throw PluginError('INVALID_ARGS', 'No eligible recent Hermes conversation; ask for a new session first');
    return { id: latest.id, title: sessionTitle(latest), source: latest.source || '' };
  }

  // chat_id: "new", an exact session id, an exact title, or a unique part of a title.
  async function resolveTarget(chatId) {
    var wanted = chatId == null ? '' : String(chatId).trim();
    if (!wanted) {
      var prefs = settings();
      var preferred = prefs.destination || 'new';
      if (preferred === 'ongoing') {
        if (!prefs.ongoingSessionId) return null;
        return { id: prefs.ongoingSessionId, title: 'your ongoing Index conversation', source: 'webui', ongoing: true };
      }
      if (preferred === 'latest') return latestConversation();
      if (preferred === 'new') return null;
      wanted = preferred;
    }
    if (NEW.indexOf(wanted.toLowerCase()) >= 0) return null;
    var rows = await knownSessions();
    var lower = wanted.toLowerCase();
    var exact = rows.filter(function (row) { return row.id === wanted; })[0] ||
      rows.filter(function (row) { return row.title.toLowerCase() === lower; })[0];
    if (exact) return exact;
    var partial = rows.filter(function (row) { return row.title.toLowerCase().indexOf(lower) >= 0; });
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      throw PluginError('INVALID_ARGS', 'More than one Hermes chat matches "' + wanted + '": ' +
        partial.slice(0, 4).map(function (row) { return row.title; }).join(', '));
    }
    throw PluginError('INVALID_ARGS', 'No recent Hermes chat matches "' + wanted + '"');
  }

  // --- Gateway socket ---

  async function socketUrl(current) {
    var wsBase = current.base.replace(/^http/, 'ws') + '/api/ws';
    if (current.kind === 'token') return wsBase + '?token=' + encodeURIComponent(current.token);
    var body = await api('/api/auth/ws-ticket', { method: 'POST' });
    if (!body.ticket) throw PluginError('UNKNOWN', 'Hermes returned no socket ticket');
    return wsBase + '?ticket=' + encodeURIComponent(body.ticket);
  }

  // One JSON-RPC conversation: open, wait for gateway.ready, run `steps`, close. `sent` flips once
  // prompt.submit has left the phone; after that a failure is "uncertain", never "not sent".
  // `limits` shortens the waits for reads.
  function gatewaySession(url, steps, limits) {
    limits = Object.assign({}, timeouts, limits || {});
    return new Promise(function (resolve, reject) {
      var ws;
      try { ws = new Socket(url); } catch (e) { reject(PluginError('PLUGIN_UNAVAILABLE', 'Could not open the Hermes gateway')); return; }
      var pending = {};
      var nextId = 1;
      var finished = false;
      var state = { sent: false, sessionAuthority: false };
      // Nothing from Hermes at all: never sent.
      var readyTimer = later(function () {
        finish(PluginError('PLUGIN_UNAVAILABLE', 'Hermes did not answer in time; not sent'));
      }, limits.ready);
      function finish(error, value) {
        if (finished) return;
        finished = true;
        cancelLater(readyTimer);
        try { ws.close(); } catch (e) {}
        Object.keys(pending).forEach(function (id) { cancelLater(pending[id].timer); pending[id].reject(PluginError('UNKNOWN', 'closed')); });
        if (error) {
          // Whether prompt.submit had left the phone when this failed, for the caller's clean-up.
          if (error.sent === undefined) error.sent = state.sent;
          reject(error);
        } else resolve(value);
      }
      function call(method, params, isSubmit) {
        return new Promise(function (ok, fail) {
          var id = 'p' + (nextId++);
          if (method === 'prompt.submit' && state.sessionAuthority) {
            params = Object.assign({}, params, { submission_id: 'index-' + String(now()) + '-' + String(++nextSubmissionId) });
          }
          var timer = later(function () {
            delete pending[id];
            finish(state.sent
              ? PluginError('UNKNOWN', 'Hermes did not confirm the message in time; check Hermes before sending again')
              : PluginError('PLUGIN_UNAVAILABLE', 'Hermes did not answer in time; not sent'));
          }, isSubmit ? limits.submit : limits.call);
          pending[id] = { resolve: ok, reject: fail, timer: timer };
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: id, method: method, params: params || {} }));
          if (isSubmit) state.sent = true;
        });
      }
      function lostConnection(message) {
        finish(state.sent
          ? PluginError('UNKNOWN', 'The connection dropped after sending; check Hermes before sending again')
          : PluginError('PLUGIN_UNAVAILABLE', message + '; not sent'));
      }
      ws.onmessage = function (event) {
        var frame;
        try { frame = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch (e) { return; }
        if (frame.method === 'event') {
          if (frame.params && frame.params.type === 'gateway.ready') {
            state.sessionAuthority = !!(frame.params.payload && frame.params.payload.session_authority === true);
            cancelLater(readyTimer);
            Promise.resolve().then(function () { return steps(call, state); })
              .then(function (value) { finish(null, value); }, function (error) { finish(error); });
          }
          return;
        }
        if (frame.method && frame.id != null) {
          // A server request (approval, clarify...). This client shows nothing, so decline; Hermes
          // asks the other clients, and gives up only if none answers.
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: 4404, message: 'not shown on this client' } }));
          return;
        }
        var waiter = frame.id != null && pending[frame.id];
        if (!waiter) return;
        delete pending[frame.id];
        cancelLater(waiter.timer);
        if (frame.error) {
          var rpc = PluginError(state.sent ? 'UNKNOWN' : 'PLUGIN_UNAVAILABLE', (frame.error.message || 'Hermes refused') + (state.sent ? '' : '; not sent'));
          rpc.rpcCode = frame.error.code;
          rpc.refused = true;
          waiter.reject(rpc);
        } else {
          waiter.resolve(frame.result || {});
        }
      };
      ws.onerror = function () { lostConnection('Could not reach the Hermes gateway'); };
      ws.onclose = function (event) {
        if (event && (event.code === 4401 || event.code === 4403 || event.code === 1008)) {
          finish(PluginError('AUTH_REQUIRED', 'Hermes rejected the sign-in'));
          return;
        }
        lostConnection('The Hermes gateway closed');
      };
    });
  }

  // The arm's id when armed, false when the Hermes plugin is not there (or refused), so the send
  // goes ahead as text. A sign-in problem still stops the send, as it would at the gateway.
  // [sessionId], when the chat is known, limits the arm to that chat.
  async function armVoiceReply(message, sessionId) {
    try {
      var body = { text: message };
      if (sessionId) body.session_id = sessionId;
      var armed = await api('/api/plugins/' + VOICE_PLUGIN + '/arm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!armed || armed.armed !== true) return false;
      return armed.arm_id != null ? armed.arm_id : true;
    } catch (e) {
      if (e.code === 'AUTH_REQUIRED') throw e;
      return false;
    }
  }

  // The message never reached Hermes: forget its arm, so a later message with the same words
  // is not spoken by mistake. Best effort; an arm left behind expires on its own.
  async function cancelVoiceArm(armId) {
    if (typeof armId !== 'number' && typeof armId !== 'string') return;
    try {
      await api('/api/plugins/' + VOICE_PLUGIN + '/arms/' + encodeURIComponent(String(armId)), { method: 'DELETE' });
    } catch (e) {}
  }

  async function sendToAgent(args, trace) {
    var message = String((args && args.message) || '').trim();
    if (!message) throw PluginError('INVALID_ARGS', 'Nothing to send');
    if (message.length > MAX_MESSAGE) throw PluginError('INVALID_ARGS', 'That message is too long for Hermes from the watch');
    // Index can leave this spoken command in the transcript instead of setting chat_id.
    var phrase = cleanFreshPhrase(settings().freshPhrase) || DEFAULT_FRESH_PHRASE;
    var fresh = freshPattern(phrase).exec(message);
    if (fresh) {
      message = message.slice(fresh[0].length).trim();
      if (!message) throw PluginError('INVALID_ARGS', 'Say a message after “' + phrase + '”');
    }
    var startPrefs = settings();
    trace.step(fresh ? 'New-session phrase heard' : 'Choosing the chat');
    var target = await resolveTarget(fresh ? 'new' : args && args.chat_id);
    if (target && isMessagingSource(target.source) && settings().messagingReadOnly) {
      throw PluginError('INVALID_ARGS', '"' + target.title + '" is a ' + target.source + ' chat; reply there instead');
    }
    return deliver(target, message, startPrefs, trace);
  }

  async function deliver(target, message, startPrefs, trace) {
    // Reply with voice: ask the wristbound-voice Hermes plugin to speak the reply to exactly this
    // message, then send it with the ordinary prompt.submit. Arming first means the turn is
    // never sent twice; if the plugin is missing the message still goes, as text only.
    trace.step(target ? 'Chat ' + target.id : 'A new session');
    var voice = null;
    if (settings().voiceReplies) {
      trace.step('Asking for a voice reply');
      voice = await armVoiceReply(message, target && target.id);
      if (voice === false) trace.step('No voice reply: the voice plugin did not answer');
    }
    var outcome;
    try {
      outcome = await sendPrompt(target, message, trace);
    } catch (error) {
      // Only when the message certainly did not go: after prompt.submit left, Hermes may run it.
      if (voice && (error.sent !== true || error.notSent)) await cancelVoiceArm(voice);
      throw error;
    }
    return receipt(target, message, startPrefs, outcome, voice);
  }

  async function sendPrompt(target, message, trace) {
    trace.step('Connecting to Hermes');
    var current = await signedIn();
    var url = await socketUrl(current);
    return gatewaySession(url, async function (call) {
      var runtime, stored;
      trace.step('Connected; opening the chat');
      if (target) {
        var resumed = await call('session.resume', { session_id: target.id, omit_messages: true });
        runtime = resumed.session_id;
        stored = target.id;
      } else {
        var created = await call('session.create', { source: 'gui' });
        runtime = created.session_id;
        stored = created.stored_session_id;
      }
      if (!runtime) throw PluginError('UNKNOWN', 'Hermes did not open the session; not sent');
      trace.sending();
      var ack = await call('prompt.submit', { session_id: runtime, text: message, queued: true }, true);
      trace.step('Hermes answered: ' + String(ack.status));
      if (ack.status === 'rejected') {
        var declined = PluginError('INVALID_ARGS', 'Hermes declined the message; not sent');
        declined.notSent = true;
        throw declined;
      }
      if (ack.status === 'unknown' || ack.status === 'terminal') {
        // A canonical terminal receipt can mean completed, interrupted, rejected or cancelled;
        // admission status alone is not enough to claim success or safe non-delivery.
        return { stored: stored, queued: false, uncertain: true };
      }
      if (ack.status !== 'started' && ack.status !== 'streaming' && ack.status !== 'queued') {
        throw PluginError('UNKNOWN', 'Hermes did not confirm delivery; check Hermes before sending again');
      }
      return { stored: stored, queued: ack.status === 'queued' };
    });
  }

  function receipt(target, message, startPrefs, outcome, voice) {
    if (!target && outcome.stored) {
      var savedSettings = settings();
      if (startPrefs.destination === 'ongoing' && savedSettings.destination === 'ongoing' &&
          savedSettings.base === startPrefs.base && savedSettings.ongoingSessionId === startPrefs.ongoingSessionId &&
          savedSettings.routingEpoch === startPrefs.routingEpoch) {
        savedSettings.ongoingSessionId = outcome.stored;
        writeLocal(SETTINGS, savedSettings);
      }
      var cached = readLocal(SESSIONS);
      if (cached) {
        cached.rows.unshift({ id: outcome.stored, title: message.slice(0, 60), source: 'webui' });
        writeLocal(SESSIONS, cached);
      }
    }
    var where = target ? (target.ongoing ? 'your ongoing Index conversation' : '"' + target.title + '"') : 'a new Hermes session';
    return {
      text: (outcome.uncertain ? 'Accepted by Hermes; outcome unknown for ' : outcome.queued ? 'Queued for ' : 'Sent to ') + where + '.' +
        (outcome.uncertain ? ' Check Hermes before sending again.' : '') +
        (voice === false ? ' No voice reply: the Hermes voice plugin is not set up.' : ''),
      refreshed: ['agent/chats', 'hermes/status', 'hermes/watch'],
      session_id: outcome.stored || null,
      uncertain: !!outcome.uncertain, // for the debug log; traced() takes it off
    };
  }

  async function latestReply(args) {
    var target = await resolveTarget(args && args.chat_id);
    if (!target) {
      var rows = await listSessions(1);
      if (!rows.length) throw PluginError('INVALID_ARGS', 'Hermes has no chats yet');
      target = { id: rows[0].id, title: sessionTitle(rows[0]) };
    }
    var text = await newestReply(target.id);
    if (!text) return { text: '"' + target.title + '" has no reply from Hermes yet.' };
    if (text.length > 1500) text = text.slice(0, 1497) + '...';
    return { text: text, session_id: target.id };
  }

  async function newestReply(sessionId) {
    var body = await api('/api/sessions/' + encodeURIComponent(sessionId) + '/messages?order=latest&limit=20&inline_images=false');
    var messages = (body.messages || []).slice().sort(function (a, b) { return (b.id || 0) - (a.id || 0); });
    var reply = messages.filter(function (row) { return row.role === 'assistant' && cleanText(messageText(row)); })[0];
    return reply ? cleanText(messageText(reply)) : '';
  }

  // A button with nothing to type: pick the most recent chat up again, whatever the destination setting.
  async function continueLastChat(args, trace) {
    var message = String((args && args.message) || '').trim();
    if (message.length > MAX_MESSAGE) throw PluginError('INVALID_ARGS', 'That message is too long for Hermes from the watch');
    trace.step('Finding the latest chat');
    var target = await latestConversation();
    if (message) return deliver(target, message, settings(), trace);
    var last = readLocal(CONTINUED);
    if (last && last.id === target.id && now() - last.at < CONTINUE_REPEAT_MS) {
      return { text: 'Already asked "' + target.title + '" to continue.', skipped: true };
    }
    writeLocal(CONTINUED, { id: target.id, at: now() });
    try {
      return await deliver(target, 'Continue.', settings(), trace);
    } catch (error) {
      if (error.sent !== true || error.notSent) writeLocal(CONTINUED, null); // it never went: let them try again
      throw error;
    }
  }

  // --- Approvals ---

  function chatTitles(rows) {
    var titles = {};
    rows.forEach(function (row) { titles[row.id] = sessionTitle(row); });
    return titles;
  }

  async function liveSessions(call) {
    return ((await call('session.active_list', {})).sessions || []).filter(Boolean);
  }

  // Every approval Hermes is holding a turn for, oldest first. Only the canonical gateway lists them on
  // session.resume; resuming on an older one would take the chat over from the client it is open in.
  async function pendingApprovals(call, state) {
    if (!state.sessionAuthority) throw PluginError('PLUGIN_UNAVAILABLE', 'This Hermes is too old to answer approvals from the watch; update Hermes');
    var waiting = (await liveSessions(call)).filter(function (row) { return row.status === 'waiting'; }).slice(0, MAX_WAITING_CHATS);
    var found = [];
    for (var i = 0; i < waiting.length; i++) {
      var chat = waiting[i], snapshot;
      try {
        snapshot = await call('session.resume', { session_id: chat.id, omit_messages: true });
      } catch (e) {
        if (e.refused) continue; // closed meanwhile, or not ours to open
        throw e;
      }
      (snapshot.prompts || []).forEach(function (prompt) {
        if (prompt.kind !== 'approval' || !prompt.prompt_id) return;
        found.push({
          id: String(prompt.prompt_id), session: snapshot.session_id || chat.id, title: chat.title || '',
          generation: prompt.execution_generation, choices: prompt.choices || [], jobs: prompt.jobs || null,
          what: shorten(String(prompt.command || prompt.description || 'Hermes needs approval').replace(/\s+/g, ' ').trim(), COMMAND_PREVIEW),
          at: Number(prompt.created_at) || 0,
        });
      });
    }
    found.sort(function (a, b) { return a.at - b.at || (a.id < b.id ? -1 : 1); });
    return { approvals: found, waiting: waiting.length };
  }

  // Remember which approval a watch has been given to show; showing it again keeps the first time.
  function markShown(approval) {
    var shown = readLocal(SHOWN);
    if (!approval) { if (shown) writeLocal(SHOWN, null); return; }
    if (!shown || shown.id !== approval.id) writeLocal(SHOWN, { id: approval.id, at: now() });
  }

  async function answerApproval(args, choice) {
    var wanted = String((args && args.instanceId) || '').trim();
    var url = await socketUrl(await signedIn());
    var sent = false;
    try {
      return await gatewaySession(url, async function (call, state) {
        var held = await pendingApprovals(call, state);
        var pending = held.approvals;
        var refreshed = ['hermes/approvals', 'hermes/watch'];
        var target = wanted ? pending.filter(function (a) { return a.id === wanted; })[0] : pending[0];
        if (!target) {
          return { refreshed: refreshed, text: wanted ? 'That approval was already answered or has expired.'
            : held.waiting ? 'Hermes is waiting for an answer, not an approval. Reply in Hermes.' : 'Nothing is waiting for approval.' };
        }
        if (!wanted) {
          var shown = readLocal(SHOWN);
          if (!shown || shown.id !== target.id || now() - shown.at < SHOWN_MIN_MS) {
            markShown(target);
            return { refreshed: refreshed, text: 'Check first: ' + target.what + '. ' + (choice === 'deny' ? 'Deny' : 'Approve') + ' again to confirm.' };
          }
        }
        if (target.choices.indexOf(choice) < 0) throw PluginError('INVALID_ARGS', 'Answer this one in Hermes');
        var params = { session_id: target.session, execution_generation: target.generation, prompt_id: target.id, choice: choice };
        // A batched schedule card has to be told which of its jobs an approval covers.
        if (choice !== 'deny' && target.jobs) params.include = target.jobs.map(function (job) { return job.index; });
        sent = true;
        var result = await call('approval.respond', params, true);
        var seen = readLocal(SHOWN);
        if (seen && seen.id === target.id) writeLocal(SHOWN, null);
        if (result.status !== 'resolved') return { refreshed: refreshed, text: 'That approval was already answered or has expired.' };
        return { refreshed: refreshed, text: (choice === 'deny' ? 'Denied: ' : 'Approved once: ') + target.what };
      });
    } catch (error) {
      if (!sent) throw PluginError(error.code || 'UNKNOWN', String(error.message).replace(/; not sent$/, '') + '; nothing was answered');
      if (error.refused) throw PluginError('UNKNOWN', 'Hermes did not take the answer (' + error.message + ')');
      throw PluginError('UNKNOWN', 'Hermes did not confirm the answer; check Hermes');
    }
  }

  // --- Sources ---

  function shortText(text) { return { shortText: { text: String(text) } }; }

  async function configuredSource() {
    var current = await credentials();
    var ok = !!(current && !current.expired);
    var name = ok ? 'Hermes (' + hostOf(current.base) + ')' : 'Hermes';
    return { validUntilMs: now() + 60000, instances: [{ instanceId: 'hermes', properties: {
      name: shortText(name),
      configured: { boolean: { value: ok }, shortText: { text: ok ? 'Ready' : 'Sign in' } },
    } }] };
  }

  async function chatsSource(request) {
    var rows = await listSessions(request && request.limit ? Math.min(request.limit, 50) : 30);
    return { validUntilMs: now() + 5 * 60000, instances: rows.map(function (row) {
      var title = sessionTitle(row);
      var properties = {
        name: shortText(title),
        title: { shortText: { text: title }, longText: { text: title } },
        // is_active: activity in the last five minutes, not necessarily a running turn.
        active: { boolean: { value: !!row.is_active }, shortText: { text: row.is_active ? 'Active' : 'Quiet' } },
      };
      if (row.preview) properties.preview = { longText: { text: cleanText(row.preview).slice(0, 200) } };
      if (row.last_active) properties.last_active = { timestamp: { value: Math.floor(Number(row.last_active)) } };
      return { instanceId: row.id, properties: properties };
    }) };
  }

  async function statusSource() {
    var rows = await listSessions(20);
    var active = rows.filter(function (row) { return row.is_active; }).length;
    var latest = rows[0];
    var properties = {
      active_chats: { numericValue: { value: active, min: 0 }, shortText: { text: active ? active + ' live' : 'Quiet' },
        longText: { text: active ? active + (active === 1 ? ' Hermes chat' : ' Hermes chats') + ' active in the last 5 min' : 'No Hermes activity in the last 5 min' } },
    };
    if (latest) {
      properties.latest_chat = { shortText: { text: sessionTitle(latest).slice(0, 12) }, longText: { text: sessionTitle(latest) } };
      if (latest.last_active) properties.last_active = { timestamp: { value: Math.floor(Number(latest.last_active)) } };
    }
    return { validUntilMs: now() + 2 * 60000, instances: [{ instanceId: 'hermes', properties: properties }] };
  }

  // What every live chat is doing, as one word: someone waiting on you outranks work in progress.
  async function overallState() {
    var live = await gatewaySession(await socketUrl(await signedIn()), liveSessions, { ready: timeouts.read, call: timeouts.read });
    var has = function (status) { return live.some(function (row) { return row.status === status; }); };
    if (has('waiting')) return { shortText: { text: 'Waiting' }, longText: { text: 'Waiting on you' } };
    if (has('working') || has('starting')) return { shortText: { text: 'Working' }, longText: { text: 'Working' } };
    return { shortText: { text: 'Idle' }, longText: { text: 'Idle' } };
  }

  // One glance for a watch face. A part Hermes could not answer is left out, so the rest still shows.
  async function watchSource(requestBody) {
    var wanted = requestBody && requestBody.properties;
    var wants = function (name) { return !wanted || wanted.indexOf(name) >= 0; };
    var optional = function (promise) { return promise.catch(function () { return null; }); };
    var rows = (await listSessions(50)).filter(isConversation);
    var parts = await Promise.all([
      wants('state') ? optional(overallState()) : null,
      wants('reply') && rows.length ? optional(newestReply(rows[0].id)) : null,
    ]);
    var properties = { name: shortText('Hermes') };
    // Hermes' own read marks, the ones its desktop app shows. Versions before them send no flag.
    if (rows.every(function (row) { return row.unread != null; })) {
      var unread = rows.filter(function (row) { return row.unread; }).length;
      properties.unread = { numericValue: { value: unread, min: 0 }, shortText: { text: String(unread) }, longText: { text: unread + ' unread' } };
    }
    if (parts[0]) properties.state = parts[0];
    if (parts[1]) properties.reply = { longText: { text: preview(parts[1], REPLY_PREVIEW) } };
    return { validUntilMs: now() + 2 * 60000, instances: [{ instanceId: 'hermes', properties: properties }] };
  }

  async function approvalsSource() {
    var titles = chatTitles(await listSessions(50));
    var held = await gatewaySession(await socketUrl(await signedIn()), pendingApprovals, { ready: timeouts.read, call: timeouts.read });
    markShown(held.approvals[0]);
    return { validUntilMs: now() + 60000, instances: held.approvals.map(function (approval) {
      var title = titles[approval.session] || approval.title || 'Hermes';
      var properties = { name: shortText(title), command: { longText: { text: approval.what } } };
      if (approval.at) properties.asked = { timestamp: { value: Math.floor(approval.at) } };
      return { instanceId: approval.id, properties: properties };
    }) };
  }

  // --- Entry points ---

  async function action(requestBody) {
    var name = requestBody && requestBody.action;
    var args = requestBody && requestBody.args || {};
    if (name === 'send_to_agent') return traced(name, args, function (trace) { return sendToAgent(args, trace); });
    if (name === 'read_latest_reply') return latestReply(requestBody.args || {});
    if (name === 'continue_last_chat') return traced(name, args, function (trace) { return continueLastChat(args, trace); });
    if (name === 'approve') return answerApproval(requestBody.args || {}, 'once');
    if (name === 'deny') return answerApproval(requestBody.args || {}, 'deny');
    throw PluginError('INVALID_REQUEST', 'Unknown action');
  }

  async function source(requestBody) {
    var key = requestBody && (requestBody.category + '/' + requestBody.item);
    if (key === 'agent/configured') return configuredSource();
    if (key === 'agent/chats') return chatsSource(requestBody);
    if (key === 'hermes/status') return statusSource();
    if (key === 'hermes/watch') return watchSource(requestBody);
    if (key === 'hermes/approvals') return approvalsSource();
    throw PluginError('PLUGIN_UNAVAILABLE', 'Unknown source');
  }

  async function status() {
    var current = await credentials();
    var s = settings();
    return {
      signedIn: !!(current && !current.expired), expired: !!(current && current.expired),
      base: current ? current.base : (s.base || ''), kind: current ? current.kind : null,
      username: current && current.username || null,
      destination: s.destination || 'new', ongoingSessionId: s.ongoingSessionId || null, messagingReadOnly: !!s.messagingReadOnly,
      voiceReplies: !!s.voiceReplies,
      freshPhrase: cleanFreshPhrase(s.freshPhrase) || DEFAULT_FRESH_PHRASE, defaultFreshPhrase: DEFAULT_FRESH_PHRASE,
    };
  }

  async function config(message) {
    var type = message && message.type;
    if (type === 'status') return status();
    if (type === 'connect') {
      var base = normaliseBase(message.base);
      // The Pebble app's fetch always follows redirects, so the native password flow cannot run on stock
      // Hermes; sign-in takes the dashboard session token. Tokens saved by an earlier password sign-in
      // still work and refresh as before.
      if (!message.token) throw PluginError('INVALID_ARGS', 'Paste the dashboard session token (HERMES_DASHBOARD_SESSION_TOKEN on your Hermes)');
      var probe = await request(base, '/api/status', {});
      if (probe.status !== 200) throw PluginError('UNKNOWN', 'That address did not answer like a Hermes dashboard');
      var next = await signInWithToken(base, message.token);
      await saveCredentials(next);
      var s = settings();
      if (s.base !== base) s = { base: base, destination: 'new', ongoingSessionId: null };
      s.routingEpoch = String(now()) + '-' + Math.random().toString(36).slice(2);
      delete s.ongoingSessionId;
      writeLocal(SETTINGS, s);
      writeLocal(SESSIONS, null);
      return status();
    }
    if (type === 'disconnect') {
      await saveCredentials(null);
      var reset = settings();
      delete reset.ongoingSessionId;
      reset.routingEpoch = String(now()) + '-' + Math.random().toString(36).slice(2);
      writeLocal(SETTINGS, reset);
      writeLocal(SESSIONS, null);
      return status();
    }
    if (type === 'sessions') {
      var rows = await listSessions(30);
      return { sessions: rows.map(function (row) { return { id: row.id, title: sessionTitle(row), source: row.source || '' }; }) };
    }
    if (type === 'destination') {
      var dest = String(message.destination || 'new');
      if (['new', 'ongoing', 'latest'].indexOf(dest) < 0 && !/^[A-Za-z0-9_-]+$/.test(dest)) throw PluginError('INVALID_ARGS', 'Invalid destination');
      writeLocal(SETTINGS, Object.assign(settings(), { destination: dest }));
      return status();
    }
    if (type === 'messagingReadOnly') {
      writeLocal(SETTINGS, Object.assign(settings(), { messagingReadOnly: !!message.value }));
      return status();
    }
    if (type === 'voiceReplies') {
      writeLocal(SETTINGS, Object.assign(settings(), { voiceReplies: !!message.value }));
      return status();
    }
    if (type === 'freshPhrase') {
      // Blank restores the default, so the setting can always be put back.
      var blank = !String(message.value == null ? '' : message.value).trim();
      var phrase = blank ? DEFAULT_FRESH_PHRASE : cleanFreshPhrase(message.value);
      if (!phrase) throw PluginError('INVALID_ARGS', 'Use up to ' + MAX_FRESH_PHRASE + ' characters, with at least one letter or number');
      var saved = settings();
      if (phrase === DEFAULT_FRESH_PHRASE) delete saved.freshPhrase; else saved.freshPhrase = phrase;
      writeLocal(SETTINGS, saved);
      return status();
    }
    if (type === 'debugLog') {
      // `on` turns it on or off, and off forgets what was kept; `clear` empties it. Neither just reads it.
      if (message.on === false) writeLocal(DEBUG_LOG, null);
      else if (message.clear ? readLocal(DEBUG_LOG) : message.on === true && !readLocal(DEBUG_LOG)) writeLocal(DEBUG_LOG, { entries: [] });
      return debugLog();
    }
    throw PluginError('INVALID_REQUEST', 'Unknown settings message');
  }

  return { action: action, source: source, config: config };
}

function safeError(error) {
  console.log('Hermes request failed: ' + (error && error.code ? error.code + ': ' + error.message : error && error.name || error));
  return error && error.code ? { code: error.code, message: error.message }
    : { code: 'UNKNOWN', message: 'Hermes request failed. If sending, check Hermes before sending again.' };
}

if (typeof Pebble !== 'undefined' && Pebble.registerActionHandler) {
  var service = createService({
    secure: Pebble.secureStorage, local: localStorage, fetch: fetch,
    WebSocket: typeof WebSocket !== 'undefined' ? WebSocket : null,
    crypto: typeof crypto !== 'undefined' ? crypto : null, now: Date.now,
  });
  Pebble.registerActionHandler(function (request, respond) {
    service.action(request).then(respond.ok, function (error) { var e = safeError(error); respond.error(e.code, e.message); });
  });
  Pebble.registerSourceHandler(function (request, respond) {
    service.source(request).then(respond.data, function (error) { var e = safeError(error); respond.error(e.code, e.message); });
  });
  if (Pebble.registerConfigHandler) {
    Pebble.registerConfigHandler(function (message, respond) {
      service.config(message).then(respond, function (error) { respond({ error: safeError(error).message }); });
    });
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createService: createService, freshPattern: freshPattern, normaliseBase: normaliseBase };
}
