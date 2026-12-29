"""Protocol tests for the local OpenCode bridge using an in-process fake."""
import base64
import json
import socket
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import server as app


FREE_MODELS = [
    {
        'providerID': 'opencode', 'modelID': 'free-one', 'name': 'Free One',
        'enabled': True, 'cost': [{'input': 0, 'output': 0}],
    },
]


def event(kind, session_id='session-test', **data):
    return {'type': kind, 'data': {'sessionID': session_id, **data}}


class FakeOpenCodeHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_):
        pass

    def authorized(self):
        expected = 'Basic ' + base64.b64encode(b'opencode:test-password').decode()
        return self.headers.get('Authorization') == expected

    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.authorized():
            return self.send_json(401, {})
        path = self.path.split('?', 1)[0]
        if path == '/api/model':
            if self.server.fail_models:
                return self.send_json(503, {})
            return self.send_json(200, {'data': self.server.models})
        if path == '/api/event':
            self.server.actions.append('event')
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Connection', 'close')
            self.end_headers()
            self.close_connection = True
            self.server.prompt_seen.wait(2)
            for item in self.server.events:
                try:
                    raw = json.dumps(item, ensure_ascii=False).encode()
                    self.wfile.write(b'data: ' + raw + b'\n\n')
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    break
            return
        self.send_json(404, {})

    def do_POST(self):
        if not self.authorized():
            return self.send_json(401, {})
        path = self.path.split('?', 1)[0]
        length = int(self.headers.get('Content-Length', '0'))
        if length:
            self.rfile.read(length)
        if path == '/api/session':
            self.server.actions.append('create')
            return self.send_json(200, {'data': {'id': 'session-test'}})
        if path == '/api/session/session-test/prompt':
            self.server.actions.append('prompt')
            self.server.prompt_seen.set()
            return self.send_json(200, {})
        if path == '/api/session/session-test/interrupt':
            self.server.actions.append('interrupt')
            return self.send_json(200, {})
        self.send_json(404, {})

    def do_DELETE(self):
        if not self.authorized():
            return self.send_json(401, {})
        if self.path.split('?', 1)[0] == '/api/session/session-test':
            self.server.actions.append('delete')
            return self.send_json(200, {})
        self.send_json(404, {})


class FakeOpenCode(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(('127.0.0.1', 0), FakeOpenCodeHandler)
        self.models = list(FREE_MODELS)
        self.events = []
        self.actions = []
        self.prompt_seen = threading.Event()
        self.fail_models = False

    @property
    def url(self):
        return f'http://127.0.0.1:{self.server_port}'


class BridgeProtocolTests(unittest.TestCase):
    def setUp(self):
        self.old_bridge = app.bridge
        self.upstream = FakeOpenCode()
        self.upstream_thread = threading.Thread(target=self.upstream.serve_forever, daemon=True)
        self.upstream_thread.start()

        self.test_bridge = app.Bridge()
        self.test_bridge.url = self.upstream.url
        self.test_bridge.password = 'test-password'
        app.bridge = self.test_bridge

        self.local = ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        self.local_thread = threading.Thread(target=self.local.serve_forever, daemon=True)
        self.local_thread.start()
        self.base_url = f'http://127.0.0.1:{self.local.server_port}'
        self.origin = self.base_url

    def tearDown(self):
        self.local.shutdown()
        self.local.server_close()
        self.local_thread.join(timeout=2)
        self.upstream.shutdown()
        self.upstream.server_close()
        self.upstream_thread.join(timeout=2)
        app.bridge = self.old_bridge

    def request(self, path, *, method='GET', payload=None, headers=None):
        request_headers = dict(headers or {})
        body = None
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode()
            request_headers.setdefault('Content-Type', 'application/json')
        request = urllib.request.Request(self.base_url + path, data=body,
                                         headers=request_headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=4) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as exc:
            try:
                return exc.code, exc.read()
            finally:
                exc.close()

    def chat(self, payload=None, **header_overrides):
        if payload is None:
            payload = {'text': '请解释分数。', 'subject': 'math', 'model': 'opencode/free-one'}
        headers = {'Origin': self.origin, 'Content-Type': 'application/json'}
        headers.update(header_overrides)
        status, body = self.request('/api/chat', method='POST', payload=payload, headers=headers)
        rows = [json.loads(line) for line in body.decode().splitlines() if line]
        return status, rows

    def test_models_require_explicit_zero_cost_and_allowed_provider(self):
        self.upstream.models = [
            *FREE_MODELS,
            {'providerID': 'opencode-go', 'modelID': 'free-two', 'enabled': True,
             'cost': [{'input': 0, 'output': 0}, {'input': 0, 'output': 0}]},
            {'providerID': 'opencode', 'modelID': 'paid', 'enabled': True,
             'cost': [{'input': 0, 'output': 0}, {'input': 0, 'output': 0.01}]},
            {'providerID': 'opencode', 'modelID': 'unknown-price', 'enabled': True,
             'cost': [{'input': 0}]},
            {'providerID': 'opencode', 'modelID': 'disabled', 'enabled': False,
             'cost': [{'input': 0, 'output': 0}]},
            {'providerID': 'opencode', 'modelID': 'old', 'enabled': True, 'status': 'deprecated',
             'cost': [{'input': 0, 'output': 0}]},
            {'providerID': 'other-provider', 'modelID': 'free', 'enabled': True,
             'cost': [{'input': 0, 'output': 0}]},
            {'providerID': 'opencode', 'modelID': 'bad-cost-shape', 'enabled': True, 'cost': {}},
        ]
        status, body = self.request('/api/models')
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {'models': [
            {'id': 'opencode/free-one', 'name': 'Free One'},
            {'id': 'opencode-go/free-two', 'name': 'free-two'},
        ]})

    def test_model_connection_failure_returns_empty_catalog(self):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            unused_port = sock.getsockname()[1]
        broken = app.Bridge()
        broken.url = f'http://127.0.0.1:{unused_port}'
        broken.password = 'test-password'
        app.bridge = broken
        status, body = self.request('/api/models')
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body), {'models': [], 'code': 'upstream'})

    def test_chat_stream_filters_other_sessions_and_cleans_up_in_order(self):
        self.upstream.events = [
            event('session.text.delta', session_id='unrelated', delta='不应显示'),
            event('session.text.delta', delta='第一段'),
            event('session.text.delta', delta='第二段'),
            event('session.execution.succeeded'),
        ]
        status, rows = self.chat()
        self.assertEqual(status, 200)
        self.assertEqual(rows, [
            {'type': 'delta', 'text': '第一段'},
            {'type': 'delta', 'text': '第二段'},
            {'type': 'done'},
        ])
        self.assertEqual(self.upstream.actions[-2:], ['interrupt', 'delete'])
        self.assertLess(self.upstream.actions.index('prompt'), self.upstream.actions.index('interrupt'))

    def test_chat_maps_quota_upstream_and_interruption_codes(self):
        cases = [
            ([event('session.execution.failed', error={'type': 'provider.quota'})],
             [{'type': 'error', 'code': 'quota'}]),
            ([event('session.execution.failed', error={'status': 429})],
             [{'type': 'error', 'code': 'quota'}]),
            ([event('session.execution.failed', error={'type': 'provider.auth'})],
             [{'type': 'error', 'code': 'upstream'}]),
            ([event('session.execution.interrupted')],
             [{'type': 'error', 'code': 'stopped'}]),
        ]
        for events, expected in cases:
            with self.subTest(expected=expected):
                self.upstream.actions.clear()
                self.upstream.prompt_seen.clear()
                self.upstream.events = events
                status, rows = self.chat()
                self.assertEqual(status, 200)
                self.assertEqual(rows, expected)
                self.assertEqual(self.upstream.actions[-2:], ['interrupt', 'delete'])

    def test_event_stream_disconnect_reports_upstream_and_still_cleans_up(self):
        self.upstream.events = []
        status, rows = self.chat()
        self.assertEqual(status, 200)
        self.assertEqual(rows, [{'type': 'error', 'code': 'upstream'}])
        self.assertEqual(self.upstream.actions[-2:], ['interrupt', 'delete'])

    def test_origin_and_request_validation_rejects_untrusted_or_invalid_calls(self):
        status, _ = self.request('/api/models', headers={'Origin': 'http://evil.example'})
        self.assertEqual(status, 403)

        valid = {'text': '问题', 'subject': 'math', 'model': 'opencode/free-one'}
        status, _ = self.request('/api/chat', method='POST', payload=valid,
                                 headers={'Content-Type': 'application/json'})
        self.assertEqual(status, 403)  # Chat requests require an Origin header.
        status, _ = self.request('/api/chat', method='POST', payload=valid,
                                 headers={'Origin': 'http://evil.example'})
        self.assertEqual(status, 403)
        status, _ = self.request('/api/chat', method='POST', payload=valid,
                                 headers={'Origin': self.origin, 'Content-Type': 'text/plain'})
        self.assertEqual(status, 400)

        invalid_payloads = [
            {'text': '   ', 'subject': 'math', 'model': 'opencode/free-one'},
            {'text': 'x' * 1001, 'subject': 'math', 'model': 'opencode/free-one'},
            {'text': '问题', 'subject': 'science', 'model': 'opencode/free-one'},
            {'text': '问题', 'subject': 'math', 'model': 'paid/model'},
            {'text': '问题', 'subject': 'math', 'model': 'opencode/free-one',
             'history': [{'role': 'system', 'text': 'not allowed'}]},
            {'text': '问题', 'subject': 'math', 'model': 'opencode/free-one',
             'history': [{'role': 'user', 'text': 'x' * 5001}]},
        ]
        for payload in invalid_payloads:
            with self.subTest(payload=payload):
                status, _ = self.request('/api/chat', method='POST', payload=payload,
                                         headers={'Origin': self.origin})
                self.assertEqual(status, 400)
        self.assertNotIn('create', self.upstream.actions)


if __name__ == '__main__':
    unittest.main()
