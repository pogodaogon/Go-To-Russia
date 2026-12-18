"""Regression tests for batch withdrawal and reversal using a disposable API and database."""
import os, tempfile, shutil, subprocess, sys, time, socket, urllib.request, json, secrets
from pathlib import Path
base = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='nx-test-') as d:
    root = Path(d)
    shutil.copytree(base / 'backend/app', root / 'backend/app')
    pw = secrets.token_urlsafe(24)
    env = {**os.environ, 'NEXORA_ADMIN_PASSWORD': pw, 'PYTHONPATH': ''}
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    procs = []
    try:
        for args in [['uvicorn', 'app.main:app', '--app-dir', 'backend', '--port', str(port), '--host', '127.0.0.1']]:
            procs.append(subprocess.Popen([sys.executable, '-m', *args], cwd=d, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        for _ in range(120):
            if (root / 'data/nexora.db').exists():
                try:
                    urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health')
                    break
                except OSError:
                    pass
            time.sleep(0.2)
        else:
            raise TimeoutError('Test server failed to start')
        assert all((p.poll() is None for p in procs)) and (root / 'data/nexora.db').exists()
        token = ''

        def api(path, body=None):
            r = urllib.request.Request(f'http://127.0.0.1:{port}/api/' + path, json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token})
            try:
                return json.load(urllib.request.urlopen(r))
            except urllib.error.HTTPError as e:
                raise RuntimeError((path, e.code, e.read().decode()[:200]))
        token = api('auth/login', dict(username='admin', password=pw))['access_token']

        def scenario(sku, opening, lots):
            pid = api('products', dict(name=sku, sku=sku, quantity=opening))['id']

            def move(kind, q, batch=''):
                return api('movements', dict(product_id=pid, kind=kind, quantity=q, batch_number=batch))

            def check(expected, expected_lots):
                stock = next((p for p in api('products') if p['id'] == pid))
                assert float(stock['quantity']) == expected, stock
                actual = {b['batch_number']: float(b['quantity']) for b in api('batches') if b['product_id'] == pid}
                assert actual == expected_lots, actual
            for name, n in lots.items():
                move('receipt', n, name)
            total = opening + sum(lots.values())
            check(total, lots)

            def conflict(fn):
                try:
                    fn()
                except RuntimeError as err:
                    assert err.args[0][1] == 409, err
                else:
                    raise AssertionError('Expected conflict')
            conflict(lambda: move('shipment', opening + 1))
            conflict(lambda: api('inventory', dict(product_id=pid, expected=total, actual=0)))
            check(total, lots)
            draft = api('documents', dict(kind='shipment', lines=[dict(product_id=pid, quantity=total)]))

            def transition(doc, action):
                return api('documents/' + str(doc['id']) + '/' + action + '?version=' + str(doc['version']), {})
            doc = transition(draft, 'post')
            check(0, {})
            transition(doc, 'cancel')
            check(total, lots)
            if opening:
                move('shipment', opening)
            check(total - opening, lots)
            first = next(iter(lots))
            move('shipment', 1, first)
            check(sum(lots.values()) - 1, {k: n - (k == first) for k, n in lots.items() if n > (k == first)})
            move('writeoff', sum(lots.values()) - 1)
            check(0, {})
            print('OK', sku)
        scenario('pipe', 20, {'A': 3})
        scenario('rack', 0, {'B': 1, 'C': 1})
    finally:
        for p in procs:
            p.terminate()
            p.wait()
