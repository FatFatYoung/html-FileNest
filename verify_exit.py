# -*- coding: utf-8 -*-
# 验证：双击部署进程装完自动退出（修复回归哨兵）—— 真装真卸
import os, subprocess, time, socket, json, shutil, sys
import win32gui, win32con

EXE = r'C:\Users\Administrator\.copaw\workspaces\default\project\github\html-FileNest\dist\html-FileNest.exe'
SANDBOX = os.path.join(os.environ['TEMP'], 'fn_v3_verify')
CREATE_NEW_CONSOLE = 0x10
OK = FAIL = 0
def chk(name, cond, detail=''):
    global OK, FAIL
    if cond: OK += 1
    else: FAIL += 1
    print(('PASS ' if cond else 'FAIL ') + name + (' | ' + str(detail) if detail else ''))

def port_open(port):
    s = socket.socket(); s.settimeout(2)
    try:
        s.connect(('127.0.0.1', port)); s.close(); return True
    except Exception:
        return False

def find_box(title_kw):
    hits = []
    def cb(h, _):
        try:
            cls = win32gui.GetClassName(h)
            if (cls == '#32770' or cls.startswith('WindowsForms10')) and title_kw in win32gui.GetWindowText(h):
                hits.append(h)
        except Exception:
            pass
    win32gui.EnumWindows(cb, None)
    return hits

def click_child_btn(parent_hwnd, btn_text):
    btns = []
    def cb(bh, _):
        try:
            if win32gui.GetWindowText(bh) == btn_text:
                btns.append(bh)
        except Exception:
            pass
    win32gui.EnumChildWindows(parent_hwnd, cb, None)
    if btns:
        win32gui.PostMessage(btns[0], win32con.BM_CLICK, 0, 0)
        return True
    return False

def close_box(title_kw):
    for h in find_box(title_kw):
        try: win32gui.PostMessage(h, win32con.WM_CLOSE, 0, 0)
        except Exception: pass

# 清旧沙箱
if os.path.isdir(SANDBOX):
    shutil.rmtree(SANDBOX, ignore_errors=True)

# ---- 发1：FIN_SILENT=1 静默部署，验证装完自动退出 ----
env = dict(os.environ, FIN_INSTALL_DIR=SANDBOX, FIN_SILENT='1')
p = subprocess.Popen([EXE], env=env, creationflags=CREATE_NEW_CONSOLE)
t0 = time.time()
while time.time() - t0 < 30 and p.poll() is None:
    time.sleep(0.3)
el = time.time() - t0
chk('deploy_exit_30s', p.poll() is not None, 'exit_code=%s elapsed=%.1fs' % (p.poll(), el))

cfg = {}
cfp = os.path.join(SANDBOX, 'config.json')
if os.path.exists(cfp):
    cfg = json.load(open(cfp, encoding='utf-8'))
http = (cfg.get('ports') or {}).get('http')
chk('service_port_open', http and port_open(http), 'port=%s' % http)
UNINST = os.path.join(SANDBOX, 'uninstall.exe')
chk('uninstall_exe_present', os.path.exists(UNINST), UNINST)

# ---- 发2：真实场景（安装向导：语言窗→进度窗→部署成功弹框）----
p2 = subprocess.Popen([EXE], env=dict(os.environ, FIN_INSTALL_DIR=SANDBOX), creationflags=CREATE_NEW_CONSOLE)
# 弹框出现前进程应保持存活（spawnSync 阻塞语义）
time.sleep(5)
chk('msgbox_blocking_phase', p2.poll() is None, 'poll=%s（弹框阻塞中进程应存活）' % p2.poll())
# 安装向导语言选择窗：等出现后点【中文】
lang_clicked = False
t0 = time.time()
while time.time() - t0 < 30:
    for h in find_box('html-FileNest Setup'):
        if click_child_btn(h, '中文'):
            lang_clicked = True
            break
    if lang_clicked:
        break
    time.sleep(1)
chk('lang_window_click', lang_clicked, '语言窗【中文】按钮')
boxes = []
t0 = time.time()
while time.time() - t0 < 60:
    boxes = find_box('部署成功')
    if boxes: break
    time.sleep(2)
chk('msgbox_alive', len(boxes) > 0, 'boxes=%d (waited %.0fs)' % (len(boxes), time.time() - t0))
close_box('部署成功')
t0 = time.time()
while time.time() - t0 < 30 and p2.poll() is None:
    time.sleep(0.3)
chk('exit_after_msgbox_close', p2.poll() is not None, 'exit_code=%s elapsed=%.1fs' % (p2.poll(), time.time() - t0))

# ---- 卸载（双击 uninstall.exe 一键卸载实证）+ 收尾断言 ----
p3 = subprocess.Popen([UNINST], env=env, creationflags=CREATE_NEW_CONSOLE)
t0 = time.time()
while time.time() - t0 < 60:
    if find_box('卸载完成'): break
    time.sleep(2)
close_box('卸载完成')
chk('uninstall_via_stub', p3.poll() is not None, 'stub rc=%s（清理由 html-FileNest.exe --uninstall 子进程执行）' % p3.poll())
# 计划任务应消失（名称按安装副本路径哈希，用 schtasks 全表扫 fn 前缀兜）
r = subprocess.run(['schtasks', '/query', '/fo', 'csv'], capture_output=True, text=True, errors='replace')
left = [l for l in (r.stdout or '').splitlines() if 'fn_v3_verify' in l or 'html-FileNest' in l.lower()]
chk('schtasks_gone', len(left) == 0, left[:3])
chk('service_port_closed', http and not port_open(http), 'port=%s' % http)
chk('install_dir_cleaned', not os.path.exists(os.path.join(SANDBOX, 'index.html')), SANDBOX)
shutil.rmtree(SANDBOX, ignore_errors=True)
print('SUMMARY: PASS=%d FAIL=%d' % (OK, FAIL))
