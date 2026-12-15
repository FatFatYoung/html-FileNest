# -*- coding: utf-8 -*-
# smoke_jc81: async job tiering (2026-12-15) - size-threshold default async / sync fast path /
# async:true|false negotiation / job list API / 202 contract headers.
# Real-source run: bun src/html-FileNest.js --serve with FIN_INSTALL_DIR sandbox isolation.
import os, sys, json, time, shutil, subprocess, urllib.request, urllib.parse, tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SRC = REPO / 'src'
BUN = os.environ.get('FN_TEST_BUN') or shutil.which('bun') or 'bun'
TEMP = Path(tempfile.mkdtemp(prefix='fn_smoke_jc81_'))
SANDBOX = TEMP / 'sandbox'
PORT = 20000 + (os.getpid() % 20000)
TOKEN = 'jc81tok'
BASE = 'http://127.0.0.1:%d' % PORT
PROC = None

def write_config():
    SANDBOX.mkdir(parents=True, exist_ok=True)
    cfg = {
        'ports': {'http': PORT, 'https': 0},
        'lan_mode': False,
        'mode': 'whitelist',
        'sources': {'default': {'type': 'local', 'tryAll': False, 'roots': [str(TEMP)]}},
        'allowedExtensions': [],
        'blockExecutables': False,
        'ioConcurrency': 4,
        'blockedExtensions': [],
        'cacheDir': str(SANDBOX / 'cache'),
        'cacheMaxAgeHours': 24,
        'downloadTimeoutMs': 120000,
        'allowedHosts': [],
        'deniedPaths': [],
        'security': {'requireLocalOrigin': False, 'allowedOrigins': [], 'authToken': TOKEN},
    }
    (SANDBOX / 'config.json').write_text(json.dumps(cfg, indent=2), encoding='utf-8')

def start_server():
    global PROC
    write_config()
    env = os.environ.copy()
    env['FIN_INSTALL_DIR'] = str(SANDBOX)
    env['FIN_SILENT'] = '1'
    PROC = subprocess.Popen([BUN, '--preload', str(REPO / 'test_preload.js'), str(SRC / 'html-FileNest.js'), '--serve'], env=env, cwd=str(SRC),
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    t0 = time.time()
    while time.time() - t0 < 30:
        if PROC.poll() is not None:
            raise RuntimeError('server exited')
        try:
            st, _, _ = api('GET', '/api/jobs')
            if st == 200:
                time.sleep(0.3)
                return
        except Exception:
            pass
        time.sleep(0.3)
    raise RuntimeError('server not ready')

def stop_server():
    if PROC:
        try: PROC.terminate(); PROC.wait(timeout=5)
        except Exception:
            try: PROC.kill()
            except Exception: pass
    shutil.rmtree(TEMP, ignore_errors=True)

def api(method, path, body=None):
    url = BASE + path
    data = json.dumps(body).encode('utf-8') if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header('Content-Type', 'application/json')
    req.add_header('x-auth-token', TOKEN)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, json.loads(r.read().decode('utf-8')), dict(r.headers)
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        if e.code >= 400:
            print('DBG %s %s -> %s %s' % (method, path, e.code, raw[:200]))
        try: return e.code, json.loads(raw), dict(e.headers)
        except Exception: return e.code, {'raw': raw}, dict(e.headers)

RESULTS = []
def check(name, cond, extra=''):
    RESULTS.append((name, bool(cond), extra))
    print('%-56s %s %s' % (name[:56], 'PASS' if cond else 'FAIL', extra))
    return bool(cond)

def wait_job(job_id, timeout=90):
    t0 = time.time()
    while time.time() - t0 < timeout:
        _, j, _ = api('POST', '/api/jobs/query', {'id': job_id})
        st = j.get('job', {}).get('state')
        if st in ('completed', 'failed', 'partial', 'cancelled'):
            return j.get('job', {})
        time.sleep(0.2)
    return {'state': 'timeout'}

def main():
    start_server()
    # fixtures: small (2 files) / big (60 files > threshold 50) / zip (2 entries)
    s = TEMP / 'small'; s.mkdir(); (s / 'a.txt').write_text('A' * 100); (s / 'b.txt').write_text('B' * 100)
    big = TEMP / 'big'; big.mkdir()
    for i in range(60): (big / ('f%02d.bin' % i)).write_bytes(b'x' * 50 * 1024)
    zp = TEMP / 'pack.zip'
    import zipfile
    with zipfile.ZipFile(zp, 'w') as zf:
        zf.writestr('z1.txt', 'z1'); zf.writestr('z2.txt', 'z2')

    # 1. small cp: default sync fast path (no jobId)
    st, j, h = api('POST', '/api/cp', {'from': str(s / 'a.txt'), 'to': str(TEMP / 'small' / 'a_copy.txt')})
    check('cp_small_default_sync_200', st == 200 and j.get('ok') and 'jobId' not in j, str(st))

    # 2. big cp default async: 202 + jobId + Location + Retry-After
    st, j, h = api('POST', '/api/cp', {'from': str(big), 'to': str(TEMP / 'big_copy')})
    ok = st == 202 and j.get('jobId') and h.get('Location') == '/api/jobs/' + j['jobId'] and h.get('Retry-After')
    check('cp_big_default_async_202_contract', ok, 'st=%s loc=%s ra=%s' % (st, h.get('Location'), h.get('Retry-After')))
    if j.get('jobId'): wait_job(j['jobId'])

    # 3. big cp async:false -> forced async with note
    st, j, h = api('POST', '/api/cp', {'from': str(big), 'to': str(TEMP / 'big_copy2'), 'async': False})
    check('cp_big_sync_refused_note', st == 202 and 'too large for sync' in (j.get('note') or ''), str(j.get('note')))
    if j.get('jobId'): wait_job(j['jobId'])

    # 4. small cp async:true -> forced async
    st, j, h = api('POST', '/api/cp', {'from': str(s / 'b.txt'), 'to': str(TEMP / 'small' / 'b_copy.txt'), 'async': True})
    check('cp_small_force_async_202', st == 202 and j.get('jobId'), str(st))
    if j.get('jobId'): wait_job(j['jobId'])

    # 5. small mv: same-volume sync
    st, j, h = api('POST', '/api/mv', {'from': str(s / 'a_copy.txt'), 'to': str(s / 'a_moved.txt')})
    check('mv_small_samevol_sync_200', st == 200 and j.get('ok') and 'jobId' not in j, str(st))

    # 6. rm to recycle: O(1) sync; recycle list has the item
    st, j, h = api('POST', '/api/rm', {'path': str(s / 'a_moved.txt')})
    rid = j.get('recycled')
    check('rm_recycle_sync_200', st == 200 and rid and 'jobId' not in j, 'id=%s' % rid)
    st, j, _ = api('GET', '/api/recycle')
    blob = json.dumps(j, ensure_ascii=False)
    check('recycle_list_has_item', 'a_moved.txt' in blob)

    # 7. recycle-purge default (no async) -> 202 (真删默认异步)
    st, j, h = api('POST', '/api/recycle-purge', {'id': rid})
    check('recycle_purge_default_202', st == 202 and j.get('jobId'), str(st))
    if j.get('jobId'): wait_job(j['jobId'])

    # 8. extract-all default -> 202
    st, j, h = api('POST', '/api/extract-all', {'path': str(zp)})
    check('extract_default_202', st == 202 and j.get('jobId'), str(st))
    if j.get('jobId'):
        js = wait_job(j['jobId'])
        print('DBG extract job:', json.dumps(js, ensure_ascii=False)[:300])
    check('extract_done_files', (zp.parent / 'z1.txt').exists() and (zp.parent / 'z2.txt').exists())

    # 9. jobs list API (panel): all + active filter
    st, j, _ = api('GET', '/api/jobs')
    jobs = j.get('jobs') or []
    check('jobs_list_api', st == 200 and isinstance(jobs, list) and len(jobs) >= 4, 'n=%d' % len(jobs))
    st, j, _ = api('GET', '/api/jobs?active=1')
    act = j.get('jobs') or []
    check('jobs_active_filter', st == 200 and all(x['state'] in ('queued', 'running') for x in act), 'n=%d' % len(act))

    # 10. idempotency reuse on big cp
    k = 'jc81_idem_%d' % os.getpid()
    st, j1, _ = api('POST', '/api/cp', {'from': str(big), 'to': str(TEMP / 'big_copy3'), 'async': True, 'idempotencyKey': k})
    st, j2, _ = api('POST', '/api/cp', {'from': str(big), 'to': str(TEMP / 'big_copy3'), 'async': True, 'idempotencyKey': k})
    check('idempotent_same_job', j1.get('jobId') == j2.get('jobId'), '%s vs %s' % (j1.get('jobId'), j2.get('jobId')))
    if j1.get('jobId'): wait_job(j1['jobId'])

    # 11. rm purge big async:false -> forced async with note
    st, j, h = api('POST', '/api/rm', {'path': str(TEMP / 'big_copy2'), 'purge': True, 'async': False})
    check('purge_big_sync_refused_note', st == 202 and 'too large for sync' in (j.get('note') or ''), str(j.get('note')))
    if j.get('jobId'): wait_job(j['jobId'])

    ok_all = all(r[1] for r in RESULTS)
    print('=' * 60)
    print('SMOKE RESULT: %d/%d PASS' % (sum(1 for r in RESULTS if r[1]), len(RESULTS)))
    sys.exit(0 if ok_all else 1)

if __name__ == '__main__':
    try:
        main()
    finally:
        stop_server()
