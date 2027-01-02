"""Run the built plugin in pypkjs' plugin host (QuickJS plus the phone app's own host shims: fetch,
WebSocket, secureStorage) against a scripted Hermes dashboard, and check what Hermes received.

    PEBBLE_PY=$(dirname $(readlink -f $(which pebble)))/python   # pebble-tool's interpreter
    NO_PROXY='*' $PEBBLE_PY tools/emulator_e2e.py build/pebble-plugin.pbw

The fake dashboard takes a deployment session token over HTTPS and, like Hermes' canonical gateway,
rejects unknown session.resume params. The temporary
certificate is trusted by this process only. No watch, emulator or real Hermes is needed.
"""
from gevent import monkey
monkey.patch_all()

import json
import logging
import os
import subprocess
from pathlib import Path
import socket
import sys
import tempfile
import zipfile
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import gevent
import requests
from gevent import pywsgi
from geventwebsocket.handler import WebSocketHandler

from pypkjs.plugins import manifest as manifests
from pypkjs.plugins.js_plugin import JsPlugin

HOST, PORT = 'hermes.e2e.ts.net', 18943
BASE = 'https://%s:%d' % (HOST, PORT)

# Resolve the tailnet name to this machine; nothing else in the run touches DNS.
_getaddrinfo = socket.getaddrinfo
def _resolve(host, *args, **kwargs):
    return _getaddrinfo('127.0.0.1' if host == HOST else host, *args, **kwargs)
socket.getaddrinfo = _resolve

STATE = {'submits': [], 'logins': [], 'bad_params': [], 'socket_closed': 0, 'bearer': [], 'answers': []}
# What the scripted Hermes is holding a turn for: its approval prompts by session.
APPROVALS = {'s-repo': [
    {'kind': 'approval', 'prompt_id': 'ap-1', 'execution_generation': 3, 'choices': ['once', 'deny'],
     'command': 'rm -rf build', 'description': 'Delete the build folder', 'created_at': 1.8e9},
    {'kind': 'approval', 'prompt_id': 'ap-2', 'execution_generation': 3, 'choices': ['once', 'deny'],
     'command': 'git push', 'description': 'Push to origin', 'created_at': 1.8e9 + 5}]}
SESSIONS = [
    {'id': 's-groceries', 'title': 'Groceries', 'source': 'telegram', 'is_active': True, 'last_active': 1.8e9, 'unread': True},
    {'id': 's-repo', 'title': 'Repo cleanup', 'source': 'cli', 'is_active': False, 'last_active': 1.79e9, 'unread': False},
]


def respond(start, status, body, headers=()):
    data = json.dumps(body).encode()
    start(status, [('Content-Type', 'application/json'), ('Content-Length', str(len(data)))] + list(headers))
    return [data]


def app(environ, start):
    path, method = environ['PATH_INFO'], environ['REQUEST_METHOD']
    query = parse_qs(environ.get('QUERY_STRING', ''))
    auth = environ.get('HTTP_AUTHORIZATION', '')
    if path == '/api/ws':
        return gateway(environ, query)
    if path == '/api/status':
        return respond(start, '200 OK', {'auth_required': True})
    if path.startswith('/auth/') or path == '/api/auth/providers':
        # The plugin no longer runs any password sign-in step; record one if it does.
        STATE['logins'].append(path)
        return respond(start, '404 Not Found', {'detail': 'not found'})
    token = environ.get('HTTP_X_HERMES_SESSION_TOKEN', '')
    if token:
        if token != 'TOK':
            return respond(start, '401 Unauthorized', {'detail': 'Unauthorized'})
        STATE['bearer'].append('session-token')
    elif not auth.startswith('Bearer AT-'):
        return respond(start, '401 Unauthorized', {'detail': 'Unauthorized'})
    else:
        STATE['bearer'].append(auth)
    if path == '/api/sessions':
        return respond(start, '200 OK', {'sessions': SESSIONS})
    if path == '/api/auth/ws-ticket' and method == 'POST':
        return respond(start, '200 OK', {'ticket': 'TICKET', 'ttl_seconds': 30})
    if path.startswith('/api/sessions/') and path.endswith('/messages'):
        return respond(start, '200 OK', {'messages': [{'id': 3, 'role': 'assistant', 'content': 'All tidy. MEDIA:/a.ogg'}]})
    return respond(start, '404 Not Found', {'detail': 'not found'})


def gateway(environ, query):
    ws = environ['wsgi.websocket']
    assert query.get('ticket') == ['TICKET'] or query.get('token') == ['TOK'], query
    ws.send(json.dumps({'jsonrpc': '2.0', 'method': 'event', 'params': {'type': 'gateway.ready', 'payload': {'session_authority': True}}}))
    while True:
        raw = ws.receive()
        if raw is None:
            STATE['socket_closed'] += 1
            return []
        frame = json.loads(raw)
        method, params = frame.get('method'), frame.get('params') or {}
        if method == 'session.create':
            assert set(params) == {'source'} and params['source'] == 'gui', params
            STATE['creates'] = STATE.get('creates', 0) + 1
            k = STATE['creates']
            result = {'session_id': f'rt-s-new-{k}', 'stored_session_id': f's-new-{k}'}
        elif method == 'session.resume':
            # Hermes' canonical gateway rejects unknown keys (CanonicalResumeParams, extra="forbid").
            extra = set(params) - {'session_id', 'omit_messages'}
            if extra:
                STATE['bad_params'].append(sorted(extra))
                ws.send(json.dumps({'jsonrpc': '2.0', 'id': frame['id'], 'error': {'code': -32602, 'message': 'Invalid params'}}))
                continue
            result = {'session_id': 'rt-' + params['session_id'], 'running': False,
                      'prompts': APPROVALS.get(params['session_id'], [])}
        elif method == 'session.active_list':
            assert not params, params
            result = {'sessions': [{'id': s['id'], 'title': s['title'],
                                    'status': 'waiting' if APPROVALS.get(s['id']) else 'idle'} for s in SESSIONS]}
        elif method == 'approval.respond':
            # CanonicalApprovalParams, extra="forbid"; `include` only goes with a batch of jobs.
            assert set(params) == {'session_id', 'execution_generation', 'prompt_id', 'choice'}, params
            sid = params['session_id'].removeprefix('rt-')
            held = [p for p in APPROVALS.get(sid, []) if p['prompt_id'] == params['prompt_id']]
            if held:
                APPROVALS[sid].remove(held[0])
                STATE['answers'].append([params['prompt_id'], params['choice']])
            result = {'status': 'resolved' if held else 'already_resolved', 'prompt_id': params['prompt_id']}
        elif method == 'prompt.submit':
            allowed = {'session_id', 'text', 'queued', 'submission_id'}
            assert set(params) == allowed, params
            assert isinstance(params['submission_id'], str) and params['submission_id'], params
            STATE['submits'].append(params)
            result = {'admission_id': f"admission-{len(STATE['submits'])}", 'ref': {'profile_id': 'default', 'session_id': params['session_id']}, 'sequence': len(STATE['submits']), 'status': 'started', 'outcome': None, 'authority_epoch': 1, 'execution_generation': 1}
        else:
            continue
        ws.send(json.dumps({'jsonrpc': '2.0', 'id': frame['id'], 'result': result}))
        if method == 'prompt.submit':
            ws.send(json.dumps({'jsonrpc': '2.0', 'method': 'event', 'params': {'type': 'message.start', 'session_id': 'rt-new', 'payload': {}}}))


def glance(envelope):
    shown = envelope['instances'][0]['properties']
    return (shown['state']['shortText']['text'], shown['unread']['numericValue']['value'], shown['reply']['longText']['text'])


def main(pbw_path):
    logging.basicConfig(level=logging.WARNING)
    tls = tempfile.TemporaryDirectory()
    cert, key = (str(Path(tls.name) / name) for name in ('cert.pem', 'key.pem'))
    subprocess.run(['openssl', 'req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1',
                    '-subj', f'/CN={HOST}', '-addext', f'subjectAltName=DNS:{HOST}',
                    '-keyout', key, '-out', cert], check=True, capture_output=True)
    os.environ['WEBSOCKET_CLIENT_CA_BUNDLE'] = cert
    server = pywsgi.WSGIServer(('127.0.0.1', PORT), app, handler_class=WebSocketHandler, log=None,
                               certfile=cert, keyfile=key)
    server.start()
    with zipfile.ZipFile(pbw_path) as z:
        appinfo = json.loads(z.read('appinfo.json'))
        plugin_manifest = manifests.loadable_plugin(appinfo)
        problems = list(manifests.problems(plugin_manifest))
        script = z.read(plugin_manifest['script']).decode()
    uuid = UUID(appinfo['uuid'])
    logs = []
    runner = SimpleNamespace(
        persist_dir=tempfile.mkdtemp(), block_private_addresses=False, running_uuid=None, location=None,
        pbws={uuid: SimpleNamespace(uuid=uuid, manifest=appinfo)}, logger=logging.getLogger('runner'),
        log_output=lambda message: logs.append(message), plugins=None, timeline=None)
    plugin = JsPlugin(uuid, appinfo['shortName'], plugin_manifest, script, runner)

    def config(message):
        plugin.open_config_session(lambda pushed: None)
        try:
            return json.loads(plugin.config_message(json.dumps(message)))
        finally:
            plugin.close_config_session()

    send = requests.Session.send

    def send_with_test_ca(session, request, **kwargs):
        # pypkjs calls Session.send directly with verify=True, bypassing the CA env setting.
        if urlsplit(request.url).netloc == f'{HOST}:{PORT}':
            kwargs['verify'] = cert
        return send(session, request, **kwargs)

    with patch.object(requests.Session, 'send', send_with_test_ca):
        results = {'manifest_problems': problems}
        results['password_off'] = config({'type': 'connect', 'base': BASE, 'username': 'andreas', 'password': 'pw'})
        results['bad_token'] = config({'type': 'connect', 'base': BASE, 'token': 'WRONG'})
        results['connect'] = config({'type': 'connect', 'base': BASE, 'token': 'TOK'})
        results['configured'] = plugin.read('agent', 'configured', None, None)
        results['chats'] = plugin.read('agent', 'chats', None, None)
        results['status'] = plugin.read('hermes', 'status', None, None)
        config({'type': 'destination', 'destination': 'ongoing'})
        config({'type': 'debugLog', 'on': True})
        results['send_new'] = plugin.invoke('send_to_agent', {'message': 'First capture'})
        results['continue_first'] = plugin.invoke('send_to_agent', {'message': 'First follow-up'})
        results['start_fresh'] = plugin.invoke('send_to_agent', {'message': 'New Hermes session, then Fresh capture'})
        results['send_named'] = plugin.invoke('send_to_agent', {'message': 'Add oat milk', 'chat_id': 'grocer'})
        results['continue_second'] = plugin.invoke('send_to_agent', {'message': 'Second follow-up'})
        config({'type': 'destination', 'destination': 'latest'})
        results['latest_before'] = plugin.invoke('send_to_agent', {'message': 'Latest before desktop change'})
        SESSIONS.insert(0, {'id': 's-desktop', 'title': 'Desktop chat', 'source': 'webui', 'unread': False})
        results['latest_after'] = plugin.invoke('send_to_agent', {'message': 'Latest after desktop change'})
        results['unknown_chat'] = plugin.invoke('send_to_agent', {'message': 'x', 'chat_id': 'zzz'})
        results['read_latest'] = plugin.invoke('read_latest_reply', {'chat_id': 'Repo cleanup'})
        results['continue_last'] = plugin.invoke('continue_last_chat', {})
        results['watch'] = plugin.read('hermes', 'watch', None, None)
        results['approve_unseen'] = plugin.invoke('approve', {})
        results['approvals'] = plugin.read('hermes', 'approvals', None, None)
        results['deny_second'] = plugin.invoke('deny', {'instanceId': 'ap-2'})
        gevent.sleep(2.1)
        results['approve_seen'] = plugin.invoke('approve', {})
        results['debug_log'] = config({'type': 'debugLog'})
        results['watch_after'] = plugin.read('hermes', 'watch', None, None)
        gevent.sleep(0.5)
        results['hermes_saw'] = {'logins': STATE['logins'], 'bad_params': STATE['bad_params'], 'submits': STATE['submits'],
                                 'sockets_closed_by_plugin': STATE['socket_closed'], 'bearer_tokens': sorted(set(STATE['bearer']))}
        results['plugin_logs'] = logs[-15:]
    print(json.dumps(results, indent=2, default=str))
    server.stop()
    tls.cleanup()
    ok = (results['connect'].get('signedIn') and [p['session_id'] for p in STATE['submits']] ==
          ['rt-s-new-1', 'rt-s-new-1', 'rt-s-new-2', 'rt-s-groceries', 'rt-s-new-2',
           'rt-s-groceries', 'rt-s-desktop', 'rt-s-desktop']
          and STATE['submits'][-1]['text'] == 'Continue.'
          and glance(results['watch']) == ('Waiting', 1, 'All tidy.')
          and glance(results['watch_after']) == ('Idle', 1, 'All tidy.')
          and results['approve_unseen'].get('text', '').startswith('Check first: rm -rf build')
          and [i['instanceId'] for i in results['approvals']['instances']] == ['ap-1', 'ap-2']
          and STATE['answers'] == [['ap-2', 'deny'], ['ap-1', 'once']]
          and STATE['submits'][2]['text'] == 'Fresh capture' and results['send_new'].get('ok')
          and 'session token' in results['password_off'].get('error', '')
          and 'did not accept that token' in results['bad_token'].get('error', '')
          and [e['result'] for e in results['debug_log']['entries']].count('accepted') == len(STATE['submits'])
          and [e['result'] for e in results['debug_log']['entries']].count('not sent') == 1
          and not STATE['logins'] and not STATE['bad_params']
          and results['send_named'].get('ok') and not results['unknown_chat'].get('ok') and not problems)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main(sys.argv[1])
