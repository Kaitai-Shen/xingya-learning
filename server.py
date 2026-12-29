"""Local-only bridge to an owned OpenCode v2 server. No third-party packages."""
import base64
import json
import os
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / 'runtime'
ASSETS = {'/': ('index.html', 'text/html'), '/index.html': ('index.html', 'text/html'),
          '/style.css': ('style.css', 'text/css'), '/app.js': ('app.js', 'text/javascript')}
SUBJECTS = {'math': '数学', 'chinese': '语文', 'english': '英语'}
AGENT = 'xingya'
# SSE idle limit: heartbeats arrive regularly, so this only trips on a hung stream.
EVENT_TIMEOUT = 300


class Bridge:
    def __init__(self):
        self.process = None
        self.password = secrets.token_urlsafe(32)
        self.url = None
        self.lock = threading.Lock()
        self.config_dir = None

    def start(self):
        executable = shutil.which('opencode')
        if not executable:
            raise RuntimeError('OpenCode is not installed')
        # The npm command wrapper starts a second process. Launch its executable
        # directly when available so stopping the bridge also stops OpenCode.
        if os.name == 'nt' and Path(executable).suffix.lower() in ('.cmd', '.bat'):
            native = Path(executable).parent / 'node_modules' / '@opencode' / 'cli' / 'bin' / 'opencode.exe'
            if native.is_file():
                executable = str(native)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        self.url = f'http://127.0.0.1:{port}'
        env = os.environ.copy()
        env['OPENCODE_PASSWORD'] = self.password
        # Keep the user's global MCP servers and plugins out of this child-facing
        # instance; credentials remain in OpenCode's normal data directory.
        self.config_dir = tempfile.TemporaryDirectory(prefix='xingya-config-')
        env['XDG_CONFIG_HOME'] = self.config_dir.name
        # A private child server uses the dedicated project config, not a shared service.
        try:
            self.process = subprocess.Popen([executable, 'serve', '--hostname', '127.0.0.1', '--port', str(port)],
                                            cwd=RUNTIME, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            self.stop()
            raise
        # Agents and models settle a moment after /api/info answers, so wait for the
        # teaching agent before declaring the bridge ready.
        for _ in range(100):
            if self.process.poll() is not None:
                break
            try:
                self.request('/api/info', timeout=1)
                if any(a.get('id') == AGENT for a in self.json('/api/agent').get('data', [])):
                    self.json('/api/model')
                    return
            except Exception:
                pass
            time.sleep(.3)
        self.stop()
        raise RuntimeError('OpenCode could not start')

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        if self.config_dir:
            self.config_dir.cleanup()
            self.config_dir = None

    def request(self, path, data=None, method=None, timeout=20):
        token = base64.b64encode(f'opencode:{self.password}'.encode()).decode()
        headers = {'Authorization': f'Basic {token}'}
        body = None
        if data is not None:
            body = json.dumps(data, ensure_ascii=False).encode()
            headers['Content-Type'] = 'application/json'
        request = urllib.request.Request(self.url + path, data=body, headers=headers, method=method)
        return urllib.request.urlopen(request, timeout=timeout)

    def json(self, path, data=None, method=None):
        with self.request(path, data, method) as response:
            raw = response.read()
        return json.loads(raw) if raw else {}

    def models(self):
        data = self.json('/api/model').get('data', [])
        result = []
        for item in data:
            costs = item.get('cost')
            # Require explicit zero prices for every published cost tier; never infer from a model name.
            if (item.get('providerID') not in ('opencode', 'opencode-go') or not item.get('enabled')
                    or item.get('status') == 'deprecated'
                    or not isinstance(costs, list) or not costs):
                continue
            if not all(isinstance(c, dict) and c.get('input') == 0 and c.get('output') == 0 for c in costs):
                continue
            model_id = item.get('modelID')
            if isinstance(model_id, str) and model_id:
                result.append({'id': f"{item['providerID']}/{model_id}", 'name': item.get('name') or model_id})
        return result


bridge = Bridge()


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_):
        pass

    def safe_origin(self):
        host = self.headers.get('Host', '')
        port = self.server.server_port
        if host not in (f'127.0.0.1:{port}', f'localhost:{port}'):
            return False
        origin = self.headers.get('Origin')
        return not origin or origin in (f'http://127.0.0.1:{port}', f'http://localhost:{port}')

    def respond(self, code, content, kind='application/json'):
        body = content if isinstance(content, bytes) else json.dumps(content, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', kind + '; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.safe_origin():
            return self.respond(403, {})
        path = urlsplit(self.path).path
        if path == '/api/models':
            try:
                return self.respond(200, {'models': bridge.models()})
            except Exception:
                return self.respond(503, {'models': [], 'code': 'upstream'})
        if path in ASSETS:
            name, kind = ASSETS[path]
            return self.respond(200, (ROOT / name).read_bytes(), kind)
        self.respond(404, {})

    def do_POST(self):
        if not self.safe_origin() or self.headers.get('Origin') is None or urlsplit(self.path).path != '/api/chat':
            return self.respond(403, {})
        if self.headers.get_content_type() != 'application/json':
            return self.respond(400, {'code': 'invalid'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 30000:
                raise ValueError()
            request = json.loads(self.rfile.read(length))
            text, subject, model = request['text'], request['subject'], request['model']
            history = request.get('history', [])
            if (not isinstance(text, str) or not 0 < len(text.strip()) <= 1000 or subject not in SUBJECTS
                    or not isinstance(model, str) or not isinstance(history, list) or len(history) > 20):
                raise ValueError()
            if any(not isinstance(m, dict) or m.get('role') not in ('user', 'assistant') or
                   not isinstance(m.get('text'), str) or len(m['text']) > 5000 for m in history):
                raise ValueError()
        except (ValueError, TypeError, KeyError, json.JSONDecodeError):
            return self.respond(400, {'code': 'invalid'})
        try:
            models = {m['id'] for m in bridge.models()}
        except Exception:
            return self.respond(503, {'code': 'upstream'})
        if model not in models:
            return self.respond(400, {'code': 'invalid'})

        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.close_connection = True
        session_id = None

        def write(payload):
            self.wfile.write((json.dumps(payload, ensure_ascii=False) + '\n').encode())
            self.wfile.flush()

        def emit(kind, value=None):
            payload = {'type': kind}
            if value is not None:
                payload['text'] = value
            write(payload)

        def emit_error(code):
            write({'type': 'error', 'code': code})

        try:
            provider, model_id = model.split('/', 1)
            session = bridge.json('/api/session', {'agent': AGENT, 'model': {'providerID': provider, 'id': model_id}})
            session_id = session['data']['id']
            # Subscribe before queuing the prompt, so early tokens cannot be missed.
            with bridge.request('/api/event', timeout=EVENT_TIMEOUT) as events:
                earlier = '\n'.join(f"{'孩子' if m['role'] == 'user' else '学伴'}：{m['text']}" for m in history[-12:])
                prompt = f"现在学习{SUBJECTS[subject]}。以下是本次对话的先前内容，供理解上下文：\n{earlier}\n\n孩子的新问题：{text}"
                bridge.json(f'/api/session/{session_id}/prompt', {'text': prompt})
                received = False
                for line in events:
                    if not line.startswith(b'data:'):
                        continue
                    event = json.loads(line[5:].strip())
                    data = event.get('data', {})
                    if data.get('sessionID') != session_id:
                        continue
                    kind = event.get('type')
                    if kind == 'session.text.delta':
                        delta = data.get('delta', '')
                        if delta:
                            emit('delta', delta)
                            received = True
                    elif kind == 'session.execution.succeeded':
                        if received:
                            emit('done')
                        else:
                            emit_error('upstream')
                        break
                    elif kind == 'session.execution.failed':
                        # Keep quota exhaustion distinguishable so the child sees a kind,
                        # specific explanation instead of a generic network message.
                        error = data.get('error') or {}
                        emit_error('quota' if error.get('type') == 'provider.quota'
                                   or error.get('status') == 429 else 'upstream')
                        break
                    elif kind == 'session.execution.interrupted':
                        emit_error('stopped')
                        break
                else:
                    emit_error('upstream')
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            try:
                emit_error('upstream')
            except (BrokenPipeError, ConnectionResetError):
                pass
        finally:
            if session_id:
                # Stop any still-running turn, then drop the session so no chat is kept.
                try:
                    bridge.json(f'/api/session/{session_id}/interrupt', {}, method='POST')
                except Exception:
                    pass
                try:
                    bridge.json(f'/api/session/{session_id}', method='DELETE')
                except Exception:
                    pass


def main():
    try:
        bridge.start()
    except Exception:
        print('学伴还没有准备好。请确认已安装 OpenCode 2，并连接网络后重新打开。', flush=True)
        return 1
    try:
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        address = f'http://127.0.0.1:{server.server_port}/'
        print(f'星芽学伴已准备好：{address}\n学习时请保持这个窗口打开，关闭窗口即可退出。', flush=True)
        webbrowser.open(address)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        bridge.stop()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
