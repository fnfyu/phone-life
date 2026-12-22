"""Persistent adb-forwarded JSONL socket client to the on-device PhoneLife APK.
Replaces repeated `adb shell content call` app_process launches for ui_snapshot/ui_click
and receives real-time accessibility/screen-off events for immediate timeline purge."""
from __future__ import annotations

from concurrent.futures import Future, TimeoutError as FutureTimeout
import json
import socket
import threading
import time


class UiSocketClient:
    def __init__(self, adb, serial: str, socket_name: str, token: str, *, on_event=None):
        self.adb = adb
        self.serial = serial
        self.socket_name = socket_name
        self.token = token
        self.on_event = on_event
        self.local_port = None
        self._sock: socket.socket | None = None
        self._write_lock = threading.Lock()
        self._pending_lock = threading.Lock()
        self._pending: dict[int, Future] = {}
        self._next_id = 1
        self._closed = False
        self.last_event_mono = 0.0
        self.last_event: dict | None = None
        self._connect()

    def _connect(self):
        raw_port = self.adb.text(
            self.serial,
            ['forward', 'tcp:0', f'localabstract:{self.socket_name}'],
            timeout=3,
        ).strip()
        try:
            port = int(raw_port)
            if not 0 < port <= 65535:
                raise ValueError('bad port')
        except ValueError as err:
            raise OSError(f'UI_SOCKET_FORWARD_FAILED:{raw_port}') from err
        self.local_port = port
        sock = socket.create_connection(('127.0.0.1', port), timeout=3.0)
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            sock.sendall((json.dumps({'auth': self.token}, separators=(',', ':')) + '\n').encode('utf-8'))
            reader = sock.makefile('r', encoding='utf-8', newline='\n')
            first = reader.readline(8192)
            ack = json.loads(first) if first else {}
            if ack.get('ok') is not True:
                raise OSError('UI_SOCKET_AUTH_FAILED')
            sock.settimeout(None)
            self._sock = sock
            self._reader = reader
            self._thread = threading.Thread(target=self._read_loop, daemon=True)
            self._thread.start()
        except Exception:
            try:
                sock.close()
            except OSError:
                pass
            self._remove_forward()
            raise

    def _read_loop(self):
        try:
            while not self._closed:
                line = self._reader.readline()
                if not line:
                    break
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if 'event' in msg:
                    self.last_event_mono = time.monotonic()
                    self.last_event = msg
                    cb = self.on_event
                    if cb:
                        try:
                            cb(msg)
                        except Exception:
                            pass
                    continue
                req_id = msg.get('id')
                if isinstance(req_id, int):
                    with self._pending_lock:
                        fut = self._pending.pop(req_id, None)
                    if fut and not fut.done():
                        if msg.get('ok') is True and isinstance(msg.get('result'), dict):
                            fut.set_result(msg['result'])
                        else:
                            fut.set_exception(OSError(str(msg.get('error') or 'UI_SOCKET_RPC_ERROR')))
        except OSError:
            pass
        finally:
            self.close()

    @property
    def alive(self) -> bool:
        return not self._closed and self._sock is not None

    def call(self, method: str, payload: dict, timeout: float = 2.0) -> dict:
        if not self.alive:
            raise OSError('UI_SOCKET_CLOSED')
        fut: Future = Future()
        with self._pending_lock:
            if self._closed:
                raise OSError('UI_SOCKET_CLOSED')
            req_id = self._next_id
            self._next_id += 1
            self._pending[req_id] = fut
        line = json.dumps({'id': req_id, 'method': method, 'params': payload}, ensure_ascii=False, separators=(',', ':')) + '\n'
        try:
            with self._write_lock:
                if not self._sock:
                    raise OSError('UI_SOCKET_CLOSED')
                self._sock.sendall(line.encode('utf-8'))
        except OSError:
            with self._pending_lock:
                self._pending.pop(req_id, None)
            self.close()
            raise
        try:
            return fut.result(timeout=timeout)
        except FutureTimeout as err:
            with self._pending_lock:
                self._pending.pop(req_id, None)
            raise TimeoutError('UI_SOCKET_TIMEOUT') from err

    def _remove_forward(self):
        port = self.local_port
        self.local_port = None
        if port is not None:
            try:
                self.adb.run(self.serial, ['forward', '--remove', f'tcp:{port}'], timeout=2, check=False)
            except Exception:
                pass

    def close(self):
        if self._closed:
            return
        self._closed = True
        with self._pending_lock:
            pending = list(self._pending.values())
            self._pending.clear()
        for fut in pending:
            if not fut.done():
                fut.set_exception(OSError('UI_SOCKET_CLOSED'))
        sock = self._sock
        self._sock = None
        if sock:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass
        self._remove_forward()
