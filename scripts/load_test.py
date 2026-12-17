"""Bounded load test. Starts a separate API with a new disposable SQLite database."""
import collections
import concurrent.futures
import http.client
import json
import math
from pathlib import Path
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time

N = 20
failures = []
tokens = {}
password = secrets.token_urlsafe(24)


def request(user, path, body=None, method=None):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=12)
    headers = {'Content-Type': 'application/json', 'X-Device-ID': f'desk-{user}'}
    if user in tokens:
        headers['Authorization'] = 'Bearer ' + tokens[user]
    start = time.monotonic()
    try:
        conn.request(method or ('POST' if body is not None else 'GET'), '/api/'+path,
                     json.dumps(body) if body is not None else None, headers)
        res = conn.getresponse()
        data = res.read()
        return res.status, (time.monotonic()-start)*1000, json.loads(data) if res.status < 500 else None
    finally:
        conn.close()


def ok(*args):
    code, _, data = request(*args)
    if code not in (200, 201):
        raise RuntimeError((args[1], code, data))
    return data


def parallel(n, fn):
    barrier = threading.Barrier(n, timeout=10)
    def run(i):
        barrier.wait()
        return fn(i)
    with concurrent.futures.ThreadPoolExecutor(n) as pool:
        return list(pool.map(run, range(n)))


def check(condition, name):
    if not condition:
        failures.append(name)


def stats(name, results, expected):
    counts = collections.Counter(r[0] for r in results)
    times = sorted(r[1] for r in results)
    print(name, dict(counts), 'p95/max ms', round(times[math.ceil(.95*len(times))-1]), round(times[-1]), flush=True)
    check(counts == expected, name)


def test():
    tokens[-1] = ok(-1, 'auth/login', dict(username='admin', password=password))['access_token']
    for i in range(N):
        ok(-1, 'users', dict(username=f'user{i}', password=password, role='warehouse' if i < 10 else 'sales'))
    logins = parallel(N, lambda i: request(i, 'auth/login', dict(username=f'user{i}', password=password)))
    stats('login', logins, {200:N})
    for i, result in enumerate(logins):
        if result[0] == 200:
            tokens[i] = result[2]['access_token']
        else:
            tokens[i] = ok(i, 'auth/login', dict(username=f'user{i}',password=password))['access_token']
    for path, body in [('products',dict(name='Same', sku='same')),
                       ('locations',dict(warehouse='Same')),
                       ('counterparties',dict(name='Same', kind='both', inn='1234567890'))]:
        results = []
        for j in range(8):
            field = {'products':'sku','locations':'warehouse','counterparties':'inn'}[path]
            payload = {**body, field:body[field]+str(j)}
            batch = parallel(10, lambda i: request(i if path!='counterparties' else i+10, path, payload))
            results.extend(batch)
            check(sum(r[0]==201 for r in batch)==1,'unique '+path)
        stats('duplicate '+path, results, {201:8,409:72})

    def product(sku, qty):
        return ok(0, 'products', dict(name=sku,sku=sku,quantity=qty))['id']

    def stock(pid):
        return int(float(next(p['quantity'] for p in ok(0,'products') if p['id']==pid)))

    pid = product('last', 7)
    def ship(i):
        return request(i,'movements',dict(kind='shipment',product_id=pid,quantity=1))
    stats('last units',parallel(N,ship),{201:7,409:13})
    check(stock(pid)==0,'oversale')
    pid = product('reserved', 10)
    stats('reserve',parallel(N,lambda i: request(i,'reservations',
          dict(product_id=pid,order_reference=f'order-{i}',quantity=2))),{201:5,409:15})
    stats('protected',parallel(N,ship),{409:N})
    check(stock(pid)==10,'reserved stock')
    hold = ok(0,'reservations')[0]
    stats('fulfill once',parallel(N,lambda i: request(i,'movements',
          dict(kind='shipment',product_id=pid,quantity=2,reservation_id=hold['id']))),{201:1,409:19})
    check(stock(pid)==8,'fulfillment balance')
    pid = product('draft', 5)
    body = dict(kind='shipment',lines=[dict(product_id=pid,quantity=1)])
    doc = ok(0,'documents',body)
    endpoint = 'documents/'+str(doc['id'])
    edits = parallel(N,lambda i: request(i,endpoint+'?version='+str(doc['version']),dict(body,note=str(i)),'PUT'))
    stats('edit once',edits,{200:1,409:19})
    version = next(r[2]['version'] for r in edits if r[0]==200)
    stats('post once',parallel(N,lambda i: request(i,endpoint+'/post?version='+str(version),{})),{200:1,409:19})
    check(stock(pid)==4,'posted balance')
    pid = product('count', 10)
    snapshot = next(row for row in ok(0,'inventory/sheet') if row['product_id']==pid)
    check(ship(11)[0]==201, 'shipment during count')
    stale = request(0,'inventory/sheet',dict(counts=[dict(product_id=pid,actual=10,expected=snapshot['expected'])]))
    print('stale inventory',stale[0],stock(pid))
    check(stale[0]==409 and stock(pid)==9,'stale inventory')
    check(request(0,'inventory',dict(product_id=pid,actual=10,expected=10))[0]==409,'stale quick count')
    ok(0,'inventory',dict(product_id=pid,actual=8,expected=9))
    check(stock(pid)==8,'fresh quick count')
    loc = ok(0,'locations')[0]['id']
    rows = ok(0,f'inventory/sheet?product_id={pid}&location_id={loc}')
    check(len(rows)==1 and rows[0]['location_id']==loc,'location query')
    ok(0,'inventory/sheet',dict(counts=[dict(product_id=pid,location_id=loc,
        actual=rows[0]['expected'],expected=rows[0]['expected'])]))
    pid = product('draftcount',10)
    doc = ok(0,'documents',dict(kind='inventory',lines=[dict(product_id=pid,quantity=10)]))
    check(ship(11)[0]==201,'shipment after draft')
    posted = request(0,f"documents/{doc['id']}/post?version={doc['version']}",{})
    check(posted[0]==409 and stock(pid)==9,'stale inventory draft')
    pid = product('flow',1000)
    for i in range(50):
        product('sample-'+str(i),100)
    for n, rounds in [(2,3),(5,3),(10,3),(20,3),(20,30)]:
        def work(i):
            user = i//2 + (10 if i%2 else 0)
            out = []
            for _ in range(rounds):
                out.extend(request(user,path)[:2] for path in
                           ('products','locations','counterparties','batches?expiring_days=30','reservations','movements','documents'))
                out.append(ship(user)[:2])
                if rounds > 3:
                    time.sleep(.2)
            return out
        start = time.monotonic()
        results = sum(parallel(n,work),[])
        print('rps',round(len(results)/(time.monotonic()-start),1),end=' ')
        stats(f'mixed {n} x {rounds}',results,{200:n*7*rounds,201:n*rounds})
    check(stock(pid)==289,'mixed quantity')
    with sqlite3.connect(root/'data/nexora.db') as db:
        check(db.execute('pragma integrity_check').fetchone()==('ok',),'integrity')
        check(not db.execute('select product_id from movements group by product_id having sum(quantity_delta) != (select quantity from products where id=product_id)').fetchall(),'ledger')
        check(db.execute("select count(distinct actor) from audit_log where actor like 'user%'").fetchone()==(N,),'audit coverage')
        check(not db.execute("select id from products p where quantity != coalesce((select sum(quantity) from location_stock where product_id=p.id),0)").fetchall(),'location totals')
        check(not db.execute("select actor,device from audit_log where actor like 'user%' and device != 'desk-' || substr(actor,5)").fetchall(),'audit')
    print('FAILURES', failures)
    if failures:
        sys.exit(1)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='nexora-test-') as tmp:
        root = Path(tmp)
        shutil.copytree(Path(__file__).resolve().parents[1]/'backend/app',root/'backend/app',ignore=shutil.ignore_patterns('__pycache__'))
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port = sock.getsockname()[1]
        import os
        proc = subprocess.Popen([sys.executable,'-m','uvicorn','app.main:app','--app-dir','backend',
                                 '--host','127.0.0.1','--port',str(port),'--no-access-log'],cwd=root,
                                env={**os.environ,'NEXORA_ADMIN_PASSWORD':password,'PYTHONPATH':''})
        try:
            for _ in range(100):
                if proc.poll() is not None:
                    raise RuntimeError('Test API failed')
                try:
                    if (root/'data/nexora.db').exists() and ok(-1,'health')['status']=='ok':
                        break
                except ConnectionRefusedError:
                    pass
                time.sleep(.1)
            else:
                raise TimeoutError('Startup')
            test()
        finally:
            proc.terminate()
            proc.wait(timeout=12)
