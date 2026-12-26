// html-FileNest.js — 网页版本地文件管理器
// 项目：html-FileNest  版本：1.4.0.0
// 双击无参数 => 部署并启动；--serve => 仅服务；--uninstall => 卸载

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const net    = require('net');
const http   = require('http');
const https  = require('https');
const urlLib = require('url');
const crypto = require('crypto');
const mammoth = require('mammoth');
const WordExtractor = require('word-extractor');
const XLSX = require('xlsx');
const JSZip = require('jszip');
const { Jimp } = require('jimp');
const { spawn, spawnSync } = require('child_process');
const { pipeline } = require('stream');
const zlib = require('zlib');
const { promisify } = require('util');

const pipeAsync = promisify(pipeline);

process.on('uncaughtException', (err) => {
  console.error('[html-FileNest 防崩溃] ' + (err && err.stack || err));
});

// fs 线程池扩容（须在任何 fs I/O 之前设置）：默认 4 线程被慢盘/UNC 占满会拖垮目录
// 枚举（2026-11-15 卡顿根因之一）；start.vbs 侧同设，覆盖所有启动方式
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '64';

const APP_NAME    = 'html-FileNest';
const SERVICE_VER = '2.8.0.0';
const HOST        = '127.0.0.1';  // 仅用于自家端口探活（portOpen）；实际监听绑定见 runServer() 的 bindHost，随 lan_mode 切换
// 提权重启护栏（2026-12-06）：Start-Process -Verb RunAs 不继承环境变量，FIN_INSTALL_DIR
// 会在 UAC 提权后丢失导致回落默认安装目录（沙箱/换手续链事故根因之一）。elevateSelf 用
// --fin-install-dir 透传，此处必须先于 INSTALL_DIR 计算还原。
{
  const _fi = process.argv.indexOf('--fin-install-dir');
  if (_fi >= 0 && process.argv[_fi + 1]) process.env.FIN_INSTALL_DIR = process.argv[_fi + 1];
  const _fd = process.argv.indexOf('--fin-desktop');
  if (_fd >= 0 && process.argv[_fd + 1]) process.env.FIN_DESKTOP_DIR = process.argv[_fd + 1];
  const _fu = process.argv.indexOf('--fin-userprofile');
  if (_fu >= 0 && process.argv[_fu + 1]) process.env.FIN_USERPROFILE_DIR = process.argv[_fu + 1];
  const _fp = process.argv.indexOf('--fin-prescan');
  if (_fp >= 0 && process.argv[_fp + 1]) process.env.FIN_PRESCAN_FILE = process.argv[_fp + 1];
  if (process.argv.indexOf('--fin-local-staged') >= 0) process.env.FIN_LOCAL_STAGED = '1';
  const _fo = process.argv.indexOf('--fin-orig-exe');
  if (_fo >= 0 && process.argv[_fo + 1]) process.env.FIN_ORIG_EXE_PATH = process.argv[_fo + 1];
  const _fsf = process.argv.indexOf('--fin-step-file');
  if (_fsf >= 0 && process.argv[_fsf + 1]) process.env.FIN_STEP_FILE = process.argv[_fsf + 1];
}
const INSTALL_DIR = process.env.FIN_INSTALL_DIR || 'C:\\html-FileNest';
// 打包 exe 自身所在目录（便携运行时可能与 INSTALL_DIR 不同）；从源码运行时为 null
const SELF_DIR = /html-FileNest\.exe$/i.test(process.execPath) ? path.dirname(process.execPath) : null;
let _k32DriveType;
function getWinDriveType(p) {
  try {
    if (_k32DriveType === undefined) {
      try {
        const { dlopen, FFIType } = require('bun:ffi');
        const k32 = dlopen('kernel32.dll', { GetDriveTypeW: { args: [FFIType.ptr], returns: FFIType.u32 } });
        _k32DriveType = k32.symbols.GetDriveTypeW;
      } catch { _k32DriveType = null; }
    }
    if (!_k32DriveType) return 0;
    const s = String(p || '');
    const m = s.match(/^([A-Za-z]:)[\\\/]?/);
    const root = (m ? m[1] : 'C:') + '\\';
    const buf = Buffer.from(root + '\0', 'utf16le');
    return _k32DriveType(buf);
  } catch { return 0; }
}
function isNetworkPath(p) {
  const s = String(p || '').trim();
  if (!s) return false;
  if (/^[\\\/]{2}[^\\\/]/.test(s)) return true;
  if (/^[A-Za-z]:[\\\/]/.test(s) && getWinDriveType(s) === 4) return true; // DRIVE_REMOTE = 4
  return false;
}
const EXE_PATH    = path.join(INSTALL_DIR, 'html-FileNest.exe');
const CONFIG_PATH = path.join(INSTALL_DIR, 'config.json');
const PFX_PATH    = path.join(INSTALL_DIR, 'filenest.pfx');
const CER_PATH    = path.join(INSTALL_DIR, 'filenest.cer');
const VBS_PATH    = path.join(INSTALL_DIR, 'start.vbs');
// 沙箱锚点连带作用域（2026-11-18）：FIN_INSTALL_DIR 下任务名/证书主题加后缀，沙箱安装
// 与真实安装完全隔离——修复"产品启动清理 bug"（沙箱清理曾误删默认安装的任务/证书/文件）
const SANDBOX     = !!process.env.FIN_INSTALL_DIR;
const TASK_NAME   = SANDBOX ? 'html-FileNest-fin-test' : 'html-FileNest';
const CERT_CN     = SANDBOX ? 'html-FileNest FinTest' : 'html-FileNest';
const PFX_PASS    = 'htmlfilenest';

// 默认端口（避让既有产品占用的 19000/19443）
const DEFAULT_PORTS = { http: 20000, https: 20443 };

// ============ 默认配置 ============
const DEFAULT_CONFIG = {
  ports: DEFAULT_PORTS,
  lan_mode: false,
  mode: 'whitelist',
  sources: {
    default: { type: 'local', tryAll: true, roots: ['*'] }
  },
  allowedExtensions: [],
  blockExecutables: true,
  ioConcurrency: 4,   // I/O 并发池上限（2026-12-15）：HDD 默认 4~8 防随机寻道退化，SSD 可调 8~16
  blockedExtensions: [
    '.exe', '.bat', '.cmd', '.com', '.scr', '.ps1', '.vbs', '.vbe',
    '.js', '.jse', '.wsf', '.wsh', '.msi', '.cpl', '.hta', '.pif',
    '.reg', '.inf', '.url', '.dll'
  ],
  cacheDir: 'C:\\html-FileNest\\cache',
  cacheMaxAgeHours: 24,
  downloadTimeoutMs: 120000,
  updateCheck: true,
  allowedHosts: [],
  deniedPaths: [],
  security: {
    requireLocalOrigin: true,
    allowedOrigins: [],
    authToken: ''
  }
};

// ============ 入口 ============
// 注意：入口分发放在文件末尾执行。若在此处直接调用 runServer()/doAuto()，
// 会先于后面的 let _cfgCache 声明执行 loadConfig()，触发暂时性死区（TDZ）异常。
// 具体分发逻辑见文件末尾。

// ============ 配置热加载 ============
let _cfgCache = null, _cfgMtime = 0;
function loadConfig() {
  try {
    const st = fs.statSync(CONFIG_PATH);
    if (_cfgCache && st.mtimeMs === _cfgMtime) return _cfgCache;
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    _cfgCache = normalizeConfig(cfg);
    _cfgMtime = st.mtimeMs;
    return _cfgCache;
  } catch (e) {
    if (!_cfgCache) _cfgCache = normalizeConfig(DEFAULT_CONFIG);
    return _cfgCache;
  }
}

// config.json 升级合并（安装/升级时写盘用）：以最新默认模板为底，老配置已有值全部继承
// （对象逐键递归合并，数组/标量整体取老值），老配置缺失的新键补默认值，模板已废弃的键原样保留。
function mergeConfigUpgrade(base, old) {
  const out = {};
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  for (const k of Object.keys(base)) {
    if (old && Object.prototype.hasOwnProperty.call(old, k)) {
      out[k] = (isObj(base[k]) && isObj(old[k])) ? mergeConfigUpgrade(base[k], old[k]) : old[k];
    } else {
      out[k] = base[k];
    }
  }
  if (old && typeof old === 'object' && !Array.isArray(old)) {
    for (const k of Object.keys(old)) {
      if (!Object.prototype.hasOwnProperty.call(out, k)) out[k] = old[k];
    }
  }
  return out;
}

function normalizeConfig(cfg) {
  const c = JSON.parse(JSON.stringify(cfg));
  c.ports = c.ports || DEFAULT_PORTS;
  c.lan_mode = c.lan_mode === true;
  c.sources = c.sources || DEFAULT_CONFIG.sources;
  c.mode = c.mode || 'whitelist';
  c.allowedExtensions = Array.isArray(c.allowedExtensions) ? c.allowedExtensions : [];
  c.blockExecutables = c.blockExecutables !== false;
  c.ioConcurrency = Math.max(1, Math.min(Number(c.ioConcurrency) || DEFAULT_CONFIG.ioConcurrency, 32));
  c.blockedExtensions = Array.isArray(c.blockedExtensions)
    ? c.blockedExtensions : DEFAULT_CONFIG.blockedExtensions;
  c.cacheDir = c.cacheDir || DEFAULT_CONFIG.cacheDir;
  c.cacheMaxAgeHours = c.cacheMaxAgeHours != null ? c.cacheMaxAgeHours : 24;
  c.downloadTimeoutMs = c.downloadTimeoutMs || 120000;
  c.updateCheck = c.updateCheck !== false;
  c.allowedHosts = c.allowedHosts || [];
  c.security = c.security || {};
  if (c.security.requireLocalOrigin === undefined) c.security.requireLocalOrigin = true;
  if (!Array.isArray(c.security.allowedOrigins)) c.security.allowedOrigins = [];
  c.security.authToken = c.security.authToken || '';
  // —— 路径黑名单（防篡改）：内置安装目录/自身目录始终生效（配置可追加、不可移除） ——
  const deny = [];
  const pushDeny = (p) => {
    if (!p) return;
    try {
      const n = path.win32.normalize(String(p)).replace(/[\\\/]+$/, '').toLowerCase();
      if (n && n !== '\\' && deny.indexOf(n) < 0) deny.push(n);
    } catch (_) {}
  };
  pushDeny(INSTALL_DIR);
  // 仅当自身目录为本地路径时加入黑名单；若直接从共享盘/映射盘运行安装包，绝不把共享目录加入 deniedPaths 导致共享盘被 403 误拦
  if (SELF_DIR && !isNetworkPath(SELF_DIR)) pushDeny(SELF_DIR);
  for (const p of (Array.isArray(c.deniedPaths) ? c.deniedPaths : [])) pushDeny(p);
  c.deniedPaths = deny;

  // ${ENV} 展开加白名单（#23）：仅预定义安全变量可展开，未知变量按空串处理，防环境变量值泄露
  const ENV_WHITELIST = new Set([
    'USERPROFILE', 'USERNAME', 'COMPUTERNAME', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA',
    'PUBLIC', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMROOT', 'WINDIR', 'PROGRAMFILES',
    'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)',
    'ALLUSERSPROFILE', 'PROGRAMDATA'
  ]);
  const expand = (s) => typeof s === 'string'
    ? s.replace(/\$\{([^}]+)\}/g, (_, k) =>
        (ENV_WHITELIST.has(String(k).toUpperCase()) ? (process.env[k] || '') : ''))
    : s;

  Object.keys(c.sources).forEach(k => {
    const src = c.sources[k];
    if (!src || typeof src !== 'object') return;
    if (!src.type) src.type = 'local';
    if (src.type === 'local' && !src.roots && src.root) {
      src.roots = [src.root]; delete src.root;
    }
    if (src.type === 'local' && (!src.roots || !src.roots.length)) {
      src.roots = ['*'];
    }
    if (src.roots) {
      // roots 展开后必须为绝对路径（盘符或 UNC 网络路径）或通配 '*'（#23）：拒绝相对路径，防路径注入
      // UNC 不拒绝（用户 2026-11-13 指示，NAS 共享盘场景需要）
      src.roots = src.roots.map(expand).filter(r =>
        typeof r === 'string' && (r === '*' || /^[A-Za-z]:[\\/]/.test(r) || /^[\\/]{2}[^\\/]/.test(r)));
      if (!src.roots.length) src.roots = [];
    }
    if (src.base) src.base = expand(src.base);
    if (src.tryAll == null) src.tryAll = true;
  });
  c.cacheDir = expand(c.cacheDir);
  return c;
}

// ============ 部署 ============
// 强制清除 Windows 只读/系统/隐藏属性、必要时 takeown 夺取所有权、移除显式 Deny 项并恢复/授予管理员完全控制权限
function clearFileAttrsAndAcl(p, isDir) {
  if (!p || process.platform !== 'win32') return;
  try {
    const st = fs.lstatSync(p);
    const mode = st.mode | 0o200;
    try { fs.chmodSync(p, mode); } catch {}
  } catch {}
  try { spawnSync('attrib', ['-R', '-S', '-H', p], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }); } catch {}
  try {
    // 先强制夺取所有权给内置 Administrators（/A）
    spawnSync('takeown', ['/F', p, '/A', ...(isDir ? ['/R', '/D', 'Y'] : [])], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  } catch {}
  try {
    if (isDir) {
      spawnSync('icacls', [p, '/reset', '/T', '/C', '/Q'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
      spawnSync('icacls', [p, '/remove:d', 'Everyone', '/remove:d', 'Users', '/remove:d', 'Administrators', '/remove:d', 'SYSTEM', '/C', '/Q'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
      spawnSync('icacls', [p, '/grant:r', 'SYSTEM:(OI)(CI)F', '/grant:r', 'Administrators:(OI)(CI)F', '/grant:r', 'CREATOR OWNER:(OI)(CI)F', '/C', '/Q'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    } else {
      spawnSync('icacls', [p, '/reset', '/C', '/Q'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
      spawnSync('icacls', [p, '/remove:d', 'Everyone', '/remove:d', 'Users', '/remove:d', 'Administrators', '/remove:d', 'SYSTEM', '/C', '/Q'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
      spawnSync('icacls', [p, '/grant:r', 'SYSTEM:F', '/grant:r', 'Administrators:F', '/grant:r', 'CREATOR OWNER:F', '/grant:r', 'Users:RX', '/C', '/Q'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    }
  } catch {}
}

// 构造单语错误对象（严格按 UI_LANG 输出纯中文或纯英文，杜绝中英混杂）
function makeInstallErr(zhMsg, enMsg, rawErr) {
  const e = new Error(UI_LANG === 1 ? enMsg : zhMsg);
  e.zhMsg = zhMsg;
  e.enMsg = enMsg;
  e.rawCode = (rawErr && (rawErr.code || rawErr.message)) || '';
  return e;
}

// 删除文件/目录，带清属性/夺权/重置 ACL 与重试
async function removeWithRetry(p, isDir) {
  for (let i = 0; i < 8; i++) {
    try {
      if (!fs.existsSync(p)) return true;
      if (i === 0 || i === 3) clearFileAttrsAndAcl(p, isDir);
      if (isDir) fs.rmSync(p, { recursive: true, force: true });
      else fs.rmSync(p, { force: true });
      return true;
    } catch {}
    await sleep(350);
  }
  return false;
}

// Windows 下健壮部署单文件到目标路径：先落同目录临时文件校验大小 → 解锁/删旧/改名腾位 → 原子改名替换
async function deployFileRobust(src, dst) {
  const dstDir = path.dirname(dst);
  const baseName = path.win32.basename(dst);
  if (!fs.existsSync(dstDir)) fs.mkdirSync(dstDir, { recursive: true });
  clearFileAttrsAndAcl(dstDir, false);
  const srcSize = fs.statSync(src).size;

  // 1) 先复制到同目录临时文件，确保新文件 100% 完整写入磁盘
  const tmpNew = dstDir + '\\' + baseName + '.new.' + process.pid + '.' + Date.now();
  let lastErr = null;
  for (let i = 0; i < 6; i++) {
    try {
      if (fs.existsSync(tmpNew)) { clearFileAttrsAndAcl(tmpNew, false); try { fs.unlinkSync(tmpNew); } catch {} }
      fs.copyFileSync(src, tmpNew);
      if (fs.statSync(tmpNew).size !== srcSize) throw new Error('size mismatch');
      break;
    } catch (e) {
      lastErr = e;
      if (i === 5) {
        try { if (fs.existsSync(tmpNew)) fs.unlinkSync(tmpNew); } catch {}
        throw makeInstallErr(
          '无法写入安装目录文件（' + dst + '，错误：' + ((e && e.code) || (e && e.message) || 'EPERM') + '）。请确认已有管理员权限后重试。',
          'Unable to write file (' + dst + ', error: ' + ((e && e.code) || (e && e.message) || 'EPERM') + '). Please run as Administrator and try again.',
          e
        );
      }
      await sleep(300);
    }
  }

  // 2) 若目标已存在：强制清属性/夺权/重置 ACL → 删除 → 仍被锁则改名 .old.<pid>.<ts> 腾出原名
  if (fs.existsSync(dst)) {
    clearFileAttrsAndAcl(dst, false);
    const removed = await removeWithRetry(dst, false);
    if (!removed && fs.existsSync(dst)) {
      const oldName = dst + '.old.' + process.pid + '.' + Date.now();
      for (let k = 0; k < 5; k++) {
        try {
          if (k > 0) { clearFileAttrsAndAcl(dst, false); await sleep(400); }
          fs.renameSync(dst, oldName);
          sysLog('renamed locked target out of the way: ' + dst + ' -> ' + oldName);
          break;
        } catch (re) {
          lastErr = re;
        }
      }
    }
  }

  // 3) 将完整落盘的临时文件原子改名为正式目标路径（或直接拷贝兜底）
  for (let i = 0; i < 6; i++) {
    try {
      if (fs.existsSync(dst)) { clearFileAttrsAndAcl(dst, false); await sleep(350); }
      try {
        fs.renameSync(tmpNew, dst);
      } catch {
        fs.copyFileSync(tmpNew, dst);
        try { fs.unlinkSync(tmpNew); } catch {}
      }
      const st = fs.statSync(dst);
      if (st.size !== srcSize) throw new Error('size mismatch: ' + st.size + ' != ' + srcSize);
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  try { if (fs.existsSync(tmpNew)) fs.unlinkSync(tmpNew); } catch {}
  const code = (lastErr && lastErr.code) || (lastErr && lastErr.message) || 'EPERM';
  throw makeInstallErr(
    '无法替换目标文件（' + dst + '，错误：' + code + '）。可能旧版程序仍在运行或缺少管理员权限，请关闭旧版程序并以管理员身份运行安装包。',
    'Unable to replace file (' + dst + ', error: ' + code + '). The old version may still be running or Administrator privileges are required. Please close any running instance and run as Administrator.',
    lastErr
  );
}

// 彻底停止旧版服务进程与计划任务（taskkill + PowerShell 双兜底，防句柄未释放导致升级 EPERM）
async function stopProductProcesses(name) {
  // 1) 先停并删开机自启计划任务，防后台重拉
  try { spawnSync('schtasks', ['/end', '/tn', TASK_NAME], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }); } catch {}
  try { spawnSync('schtasks', ['/delete', '/tn', TASK_NAME, '/f'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }); } catch {}
  // 2) 强杀服务进程（排除自身 PID；非沙箱同时杀所有同名 exe 与引用 start.vbs / html-FileNest 的 wscript 宿主）
  const selfPid = process.pid;
  if (!SANDBOX) {
    try {
      spawnSync('taskkill', ['/F', '/IM', name + '.exe', '/FI', 'PID ne ' + selfPid, '/T'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    } catch {}
  }
  const psQ = s => "'" + String(s).replace(/'/g, "''") + "'";
  const vbsQ = psQ(VBS_PATH.toLowerCase());
  const dirQ = psQ(INSTALL_DIR.toLowerCase());
  const killQ = SANDBOX
    ? "$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process -Filter \"Name='" + name + ".exe'\" | " +
      "Where-Object { $_.ProcessId -ne " + selfPid + " -and $_.ExecutablePath -like " + psQ(INSTALL_DIR + '\\*') + " } | " +
      "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
    : "$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process | " +
      "Where-Object { ($_.Name -ieq '" + name + ".exe' -and $_.ProcessId -ne " + selfPid + ") -or " +
      "($_.Name -ieq 'wscript.exe' -and $_.CommandLine -and ($_.CommandLine.ToLower().Contains(" + vbsQ + ") -or $_.CommandLine.ToLower().Contains(" + dirQ + "))) } | " +
      "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  const aliveQ = SANDBOX
    ? "$ErrorActionPreference='SilentlyContinue'; Write-Output (@(Get-CimInstance Win32_Process -Filter \"Name='" + name + ".exe'\" | " +
      "Where-Object { $_.ProcessId -ne " + selfPid + " -and $_.ExecutablePath -like " + psQ(INSTALL_DIR + '\\*') + " }).Count)"
    : "$ErrorActionPreference='SilentlyContinue'; Write-Output (@(Get-CimInstance Win32_Process | " +
      "Where-Object { ($_.Name -ieq '" + name + ".exe' -and $_.ProcessId -ne " + selfPid + ") -or " +
      "($_.Name -ieq 'wscript.exe' -and $_.CommandLine -and ($_.CommandLine.ToLower().Contains(" + vbsQ + ") -or $_.CommandLine.ToLower().Contains(" + dirQ + "))) }).Count)";
  try { runPS(killQ); } catch {}
  for (let i = 0; i < 15; i++) {
    let aliveTxt = null;
    try {
      const rr = runPS(aliveQ);
      if (rr && rr.status === 0 && rr.stdout != null) aliveTxt = String(rr.stdout).trim();
    } catch {}
    if (aliveTxt !== null && /^[0\s]+$/.test(aliveTxt)) break;
    try { runPS(killQ); } catch {}
    await sleep(300);
  }
  // 额外等待内核彻底释放 PE 文件映像句柄
  await sleep(350);
}

// 强卸载：安装/升级前清旧版程序（进程+计划任务+安装目录程序文件），只针对 html-FileNest 本产品；
// 用户数据一律保留——config.json/favorites.json/recycle_bin/recycle_meta.json/
// upload-journal.json/index.html/config.json.bak/filenest.pfx/filenest.cer/file-index.db*。
async function uninstallProduct(name, knownDir) {
  // 0) 收集安装目录候选（必须在删计划任务之前提取，删了任务线索就没了）：
  //    已知目录 + 计划任务 XML 里含产品名的绝对路径所在目录 + 约定目录 C:\<name>
  const candidates = [];
  if (SANDBOX) {
    candidates.push(INSTALL_DIR);
  } else {
    if (knownDir) candidates.push(knownDir);
    try {
      const r = spawnSync('schtasks', ['/query', '/tn', TASK_NAME, '/xml'],
        { encoding: 'utf8', windowsHide: true });
      const all = ((r.stdout || '').match(/[A-Za-z]:\\[^<"\r\n]*/g) || []);
      for (const p of all) {
        if (p.toLowerCase().includes(name.toLowerCase())) {
          const isFile = /\.(exe|vbs|cmd|bat|ps1)$/i.test(p);
          candidates.push(isFile ? path.win32.dirname(p) : p);
        }
      }
    } catch {}
    candidates.push('C:\\' + name);
  }
  // 检查是否确有旧版安装需要清理
  let hadOld = false;
  for (const dir of candidates) {
    try {
      const explicit = dir === knownDir || dir === INSTALL_DIR;
      if (!explicit && path.win32.basename(dir).toLowerCase() !== name.toLowerCase()) continue;
      if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) { hadOld = true; break; }
    } catch {}
  }
  if (hadOld) logSlot('step2', '2. 正在清理旧版程序文件（保留原配置、证书与索引库）…', '2. Cleaning old program files (user config/certs/index kept)…');
  await stopProductProcesses(name);
  sysLog('old service stopped & autostart task removed');
  // 2) 清安装目录程序文件（先夺权+清属性+重置 ACL，确保旧 exe/卸载器可被安全替换）
  const keep = ['config.json', 'config.json.bak', 'favorites.json', 'recycle_bin', 'recycle_meta.json', 'upload-journal.json',
    'index.html', 'filenest.pfx', 'filenest.cer',
    'file-index.db', 'file-index.db-wal', 'file-index.db-shm'];
  let cleanupFailed = false;
  for (const dir of candidates) {
    try {
      const explicit = dir === knownDir || dir === INSTALL_DIR;
      if (!explicit && path.win32.basename(dir).toLowerCase() !== name.toLowerCase()) continue;
      if (!fs.existsSync(dir)) continue;
      clearFileAttrsAndAcl(dir, true);
      for (const f of fs.readdirSync(dir)) {
        if (keep.indexOf(f.toLowerCase()) >= 0) continue;
        const full = path.join(dir, f);
        const isDir = fs.statSync(full).isDirectory();
        if (!isDir) clearFileAttrsAndAcl(full, false);
        if (!(await removeWithRetry(full, isDir))) {
          // 若核心 exe 仍被锁，尝试改名腾位（Windows 支持对运行中 PE 改名）
          if (!isDir && /\.exe$/i.test(f)) {
            try {
              fs.renameSync(full, full + '.old.' + process.pid + '.' + Date.now());
              sysLog('renamed locked exe during cleanup: ' + full);
              continue;
            } catch {}
          }
          cleanupFailed = true;
          sysLog(name + ' cleanup locked, left: ' + full);
        }
      }
    } catch {}
  }
  sysLog(name + ' cleanup done, failed=' + cleanupFailed);
  if (hadOld) {
    if (cleanupFailed) {
      logSlot('step2', '2. 旧版程序文件已清理（部分占用文件将自动替换）', '2. Old version cleaned up (locked files will be replaced)');
    } else {
      logSlot('step2', '2. 旧版程序清理完成（已保留原配置、证书与索引库）', '2. Old version cleaned up (config/certs/index kept)');
    }
  }
  return hadOld;
}

// —— 安装向导 UI（既定设计风格）——
// 语言窗阻塞返回 0=zh / 1=en / -1=用户取消；进度窗后台轮询步骤文件随安装推进刷新，DONE/FAIL 后自关
// uihost.exe（构建期 csc 编译嵌入）原生 WinForms 亚秒级起窗，优先走它，powershell 作兜底；
// 按嵌入二进制 SHA-256 前 10 位命名独立文件，彻底避免命中旧缓存或因旧进程占用固定名导致覆写失败
let _uiHostPath = null;
function getUiHost() {
  if (_uiHostPath !== null) return _uiHostPath;
  _uiHostPath = '';
  try {
    if (typeof UIHOST_B64 === 'string' && UIHOST_B64.length > 64) {
      const buf = Buffer.from(UIHOST_B64, 'base64');
      const verHash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
      const p = path.join(process.env.TEMP || process.env.TMP || '.', 'fn_uihost_' + verHash + '.exe');
      let ok = false;
      try { ok = fs.statSync(p).size === buf.length; } catch {}
      if (!ok) fs.writeFileSync(p, buf);
      _uiHostPath = p;
    }
  } catch (e) { _uiHostPath = ''; }
  return _uiHostPath;
}
function pickInstallLang() {
  // 原生语言窗优先（秒开）；失败回退 powershell。
  // 注意：不带 windowsHide——bun 的 windowsHide=STARTUPINFO SW_HIDE，会把 WinForms 窗口整个藏掉（2026-12-17 实证）
  const uh = getUiHost();
  if (uh) {
    try {
      const langOut = path.join(process.env.TEMP || process.env.TMP || '.', 'fn_lang_out.txt');
      try { fs.writeFileSync(langOut, '', 'utf8'); } catch {}
      spawnSync(uh, ['--lang', langOut], { stdio: ['ignore', 'ignore', 'ignore'] });
      const out = (fs.readFileSync(langOut, 'utf8') || '').trim().toLowerCase();
      if (out === 'en') return 1;
      if (out === 'zh') return 0;
      if (out === 'cancel') process.exit(0);   // 用户取消：显式退出
    } catch {}
  }
  const ps = `
Add-Type -AssemblyName PresentationFramework
$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" Title="html-FileNest Installer" Width="450" Height="330" WindowStartupLocation="CenterScreen" Topmost="True" ResizeMode="NoResize" Background="#F0F0F0">
  <StackPanel Margin="0,45,0,15">
    <TextBlock Text="Please select language / &#x8BF7;&#x9009;&#x62E9;&#x8BED;&#x8A00;" FontFamily="Microsoft YaHei" FontSize="18" FontWeight="Bold" HorizontalAlignment="Center"/>
    <StackPanel Margin="0,35,0,0" HorizontalAlignment="Center">
      <RadioButton x:Name="rEn" Content="English" IsChecked="True" FontFamily="Microsoft YaHei" FontSize="14" Margin="0,0,0,15"/>
      <RadioButton x:Name="rZh" Content="&#x7B80;&#x4F53;&#x4E2D;&#x6587;" FontFamily="Microsoft YaHei" FontSize="14"/>
    </StackPanel>
    <StackPanel Orientation="Horizontal" HorizontalAlignment="Center" Margin="0,35,0,0">
      <Button x:Name="bOk" Content="OK / &#x786E;&#x5B9A;" Width="125" Height="38" Margin="0,0,25,0" FontFamily="Microsoft YaHei" FontSize="14" IsDefault="True"/>
      <Button x:Name="bCancel" Content="Cancel / &#x53D6;&#x6D88;" Width="125" Height="38" FontFamily="Microsoft YaHei" FontSize="14" IsCancel="True"/>
    </StackPanel>
  </StackPanel>
</Window>
'@
$w = [Windows.Markup.XamlReader]::Parse($xaml)
try {
  $icon = New-Object System.Drawing.Icon([System.IO.MemoryStream]::new([Convert]::FromBase64String('AAABAAEAQEAAAAAAIAD/AAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAABAAAAAQAgGAAAAqmlx3gAAAMZJREFUeJzt2rFNxEAYROF3TxwVUATRVUBAjVREQAXUQQUQHBXYWtki+Jn5Uu9I+ySHC1VVVVVVleiycuj74/XOUI8v77uN/uf4lft7ZjzFXodHRhNt9Ug4CSfhJJyEk3ASTsJJOAn3sHLo+nRjqp+vz3N/wHVw/Mr9PTOeYq/DI6OJtnoknISTcBJOwkk4CSfhJJyEk3ASTsJJOAkn4SSchJNwEk7CSTi3Plye35beEE6x1eOR0TR7HZ4ZTzD9/lVVVVX8lV8fTx9YidLOLgAAAABJRU5ErkJggg==')))
  $w.Icon = [System.Windows.Interop.Imaging]::CreateBitmapSourceFromHIcon($icon.Handle, [System.Windows.Int32Rect]::Empty, [System.Windows.Media.Imaging.BitmapSizeOptions]::FromEmptyOptions())
} catch {}
$w.Topmost = $true
$w.Left = [System.Windows.SystemParameters]::PrimaryScreenWidth/2 - 225
$w.Top = [System.Windows.SystemParameters]::PrimaryScreenHeight/2 - 165
[void]$w.Add_Closing({ if (-not $w.Tag) { $w.Tag = 'cancel' } })
[void]$w.FindName('bOk').Add_Click({ $w.Tag = if ($w.FindName('rEn').IsChecked) { 'en' } else { 'zh' }; $w.Close() })
[void]$w.FindName('bCancel').Add_Click({ $w.Tag = 'cancel'; $w.Close() })
$w.ShowDialog() | Out-Null
if ($w.Tag) { Write-Output ([string]$w.Tag) } else { Write-Output 'cancel' }
`;
  try {
    const out = (runPS(ps).stdout || '').trim().toLowerCase();
    if (out === 'en') return 1;
    if (out === 'cancel') { process.exit(0); }   // 用户取消：显式退出
    return 0;   // zh / 空输出（技术失败）：默认中文继续，安装永不无声退出
  } catch (e) { return 0; }
}
function initUiStepFile(forceNew) {
  if (!forceNew && process.env.FIN_STEP_FILE) {
    UI_STEP_FILE = process.env.FIN_STEP_FILE;
    return;
  }
  const dir = process.env.TEMP || process.env.TMP || '.';
  UI_STEP_FILE = path.join(dir, 'fn_inst_ui_' + process.pid + '.txt');
  process.env.FIN_STEP_FILE = UI_STEP_FILE;
  try { fs.writeFileSync(UI_STEP_FILE, '', 'utf8'); } catch {}
}
function spawnProgressWindow(opts) {
  opts = opts || {};
  const isZh = UI_LANG !== 1;
  const title = opts.title || (isZh ? 'html-FileNest 安装向导' : 'html-FileNest Setup');
  const doneTxt = opts.doneTxt || (isZh ? '安装完成' : 'Setup completed');
  const steps = opts.steps || 9;
  const subtitle = opts.subtitle || (isZh ? '安装' : 'Setup');
  // 原生进度窗优先（秒开）；失败回退 powershell。
  // 不带 windowsHide（bun 的 windowsHide=SW_HIDE 会藏掉 WinForms 窗口，2026-12-17 实证）
  const uh = getUiHost();
  if (uh) {
    try {
      spawn(uh, ['--progress', UI_STEP_FILE, String(steps), title, subtitle, doneTxt],
        { detached: true, stdio: ['ignore', 'ignore', 'ignore'] }).unref();
      return;
    } catch {}
  }
  const ps = `
Add-Type -AssemblyName PresentationFramework
$stepFile = '${UI_STEP_FILE.replace(/\'/g, "''")}'
$steps = ${steps}
$doneTxt = '${doneTxt.replace(/\'/g, "''")}'
$isZh = ${isZh ? '$true' : '$false'}
$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="${title}" Width="720" Height="520"
        WindowStartupLocation="CenterScreen" ResizeMode="NoResize" Background="White">
  <DockPanel>
    <Border DockPanel.Dock="Top" Background="#1F5AA6" Height="58">
      <StackPanel Orientation="Horizontal" Margin="16,0,0,0" VerticalAlignment="Center">
        <Image x:Name="logoimg" Width="34" Height="34"/>
        <TextBlock Text="html-FileNest" Foreground="White" FontFamily="Microsoft YaHei" FontSize="18" FontWeight="Bold" VerticalAlignment="Center" Margin="12,0,0,0"/>
        <TextBlock Text="${subtitle}" Foreground="#BFD4F0" FontFamily="Microsoft YaHei" FontSize="12" VerticalAlignment="Center" Margin="10,3,0,0"/>
      </StackPanel>
    </Border>
    <Canvas Margin="0,12,0,0">
      <ProgressBar x:Name="bar" Canvas.Left="24" Canvas.Top="16" Width="672" Height="22" Maximum="${steps}" Foreground="#1F5AA6" Background="#EEEEEE"/>
      <TextBlock x:Name="cur" Canvas.Left="24" Canvas.Top="50" Width="672" FontFamily="Microsoft YaHei" FontSize="12.5"/>
      <ListBox x:Name="lb" Canvas.Left="24" Canvas.Top="80" Width="672" Height="366" FontFamily="Microsoft YaHei" FontSize="11" BorderBrush="#DDDDDD"/>
    </Canvas>
  </DockPanel>
</Window>
'@
$w = [Windows.Markup.XamlReader]::Parse($xaml)
$logoBmp = New-Object Windows.Media.Imaging.BitmapImage
$logoBmp.BeginInit()
$logoBmp.StreamSource = New-Object System.IO.MemoryStream(,[Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAA2ElEQVR4nN2YQQ6CMBBFf3+8hxzKhIhXcelVxJB4KOYkugEDBmjA1vn6liSdeZ2Z0LQBM+yr+oGMWF2Fqe/h2yIxMXrKTOWkp8xUbnrL9PQOo5YpEBSqM0SuQoQYuxRBmsth9ZryfM9ToWaDzP+0rEm8+4+Fyq7P7fWYLGFxui1uNPofahPKDKU2zVCbQSYWV26oCTEIMQgxCDEIMQgxCDEIMQgxiF8SKhYOQZfDNYdULJ7eNchmXiE8sLoKmkNtAlWyzuFVIU8pG+QetcxDyt5yzgp4Pek9AQPlRa3IHmluAAAAAElFTkSuQmCC'))
$logoBmp.EndInit()
$w.Icon = $logoBmp
try { $w.FindName('logoimg').Source = $logoBmp } catch {}
$w.Left = [System.Windows.SystemParameters]::PrimaryScreenWidth/2 - 360
$w.Top = [System.Windows.SystemParameters]::PrimaryScreenHeight/2 - 260
$bar = $w.FindName('bar')
$cur = $w.FindName('cur')
$lb = $w.FindName('lb')
$statFile = $stepFile + '.stat'
$shown = 0
$visSteps = 0
$maxSteps = ${steps}
$slotMap = @{}
$closeCount = -1
$t = New-Object Windows.Threading.DispatcherTimer
$t.Interval = [TimeSpan]::FromMilliseconds(200)
[void]$t.Add_Tick({
  if (Test-Path $stepFile) {
    $lines = @(Get-Content $stepFile -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -ne '' })
    if ($lines.Count -lt $shown) {
      $shown = 0; $visSteps = 0; $slotMap = @{}; $lb.Items.Clear(); $bar.Value = 0
    }
    if ($lines.Count -gt 0) {
      $lastRaw = [string]$lines[$lines.Count - 1]
      while ($shown -lt $lines.Count) {
        $ln = [string]$lines[$shown]
        $shown++
        if ($ln -eq 'DONE') {
          $cur.Text = $doneTxt
          continue
        }
        if ($ln.StartsWith('FAIL:')) {
          $rsn = $ln.Substring(5).Trim()
          $fmsg = if ($isZh) { "操作失败：$rsn" } else { "Failed: $rsn" }
          [void]$lb.Items.Add($fmsg)
          $visSteps++
          $cur.Text = $fmsg
          continue
        }
        if ($ln.StartsWith('MAX:')) {
          $mv = 0
          if ([int]::TryParse($ln.Substring(4).Trim(), [ref]$mv) -and $mv -gt 0) { $maxSteps = $mv; $bar.Maximum = [Math]::Max($mv, $visSteps + 1) }
          continue
        }
        if ($ln.StartsWith('STAT:')) {
          $cur.Text = $ln.Substring(5)
          continue
        }
        if ($ln.StartsWith('SLOT:')) {
          $sep = $ln.IndexOf('|')
          if ($sep -gt 5) {
            $k = $ln.Substring(5, $sep - 5).Trim().ToLower()
            $u = $ln.Substring($sep + 1)
            if ($slotMap.ContainsKey($k) -and [int]$slotMap[$k] -lt $lb.Items.Count) {
              $lb.Items[[int]$slotMap[$k]] = $u
            } else {
              $slotMap[$k] = $lb.Items.Add($u)
              $visSteps++
            }
            $cur.Text = $u
            continue
          }
        }
        if ($ln.StartsWith('UPD:')) {
          $u = $ln.Substring(4)
          if ($lb.Items.Count -gt 0) { $lb.Items[$lb.Items.Count - 1] = $u } else { [void]$lb.Items.Add($u); $visSteps++ }
          $cur.Text = $u
          continue
        }
        [void]$lb.Items.Add($ln)
        $visSteps++
        $cur.Text = $ln
      }
      if ($lb.Items.Count -gt 0) { $lb.SelectedIndex = $lb.Items.Count - 1 }
      if ($lastRaw -eq 'DONE') {
        $cur.Text = $doneTxt
        $bar.Value = $bar.Maximum
        if ($closeCount -lt 0) { $closeCount = 15 }
      } elseif ($lastRaw.StartsWith('FAIL:')) {
        if ($closeCount -lt 0) { $closeCount = 35 }
      } else {
        $bar.Value = [Math]::Min($visSteps, $bar.Maximum)
        if (Test-Path $statFile) {
          try {
            $st = (Get-Content $statFile -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -First 1)
            if ($st) { $cur.Text = [string]$st }
          } catch {}
        }
      }
      if ($closeCount -gt 0) {
        $closeCount--
        if ($closeCount -eq 0) { $t.Stop(); $w.Close() }
      }
    }
  }
})
[void]$w.Add_SourceInitialized({ $t.Start() })
$w.Topmost = $true
$w.Activate() | Out-Null
$w.ShowDialog() | Out-Null
`;
  try {
    const ps1 = path.join(process.env.TEMP || '.', 'fn_prog.ps1');
    fs.writeFileSync(ps1, '\uFEFF' + ps, 'utf8');
    spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1],
      { detached: true, windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'ignore', 'ignore'] }).unref();
  } catch {}
}
async function doAuto() {
  {
    const li = process.argv.indexOf('--fin-lang');
    if (li >= 0 && !process.env.FIN_UI_LANG) process.env.FIN_UI_LANG = process.argv[li + 1] || 'zh';
  }
  // 装甲 1：若安装包直接位于共享盘（UNC \\...）或映射网络驱动器（如 Z:\...）上双击运行，
  // 先在当前用户权限下将自身复制到本地 %TEMP% 再以本地路径启动，彻底避免 UAC 提权后映射盘消失、UNC 凭据断链或 cwd 落在共享盘。
  if (!process.env.FIN_LOCAL_STAGED && !process.env.FIN_SILENT && isNetworkPath(process.execPath)) {
    try {
      const origExe = process.env.FIN_ORIG_EXE_PATH || process.execPath;
      const tmpDir = os.tmpdir();
      let stagedExe = path.join(tmpDir, 'fn_installer_setup.exe');
      try {
        if (fs.existsSync(stagedExe)) fs.unlinkSync(stagedExe);
      } catch {
        stagedExe = path.join(tmpDir, 'fn_installer_setup_' + process.pid + '.exe');
      }
      fs.copyFileSync(process.execPath, stagedExe);
      const passArgs = ['--fin-local-staged', '--fin-orig-exe', origExe];
      if (process.env.FIN_INSTALL_DIR) passArgs.push('--fin-install-dir', process.env.FIN_INSTALL_DIR);
      if (process.env.FIN_DESKTOP_DIR) passArgs.push('--fin-desktop', process.env.FIN_DESKTOP_DIR);
      if (process.env.FIN_USERPROFILE_DIR) passArgs.push('--fin-userprofile', process.env.FIN_USERPROFILE_DIR);
      if (process.env.FIN_UI_LANG) passArgs.push('--fin-lang', process.env.FIN_UI_LANG);
      const child = spawn(stagedExe, passArgs, {
        cwd: tmpDir,
        detached: true,
        stdio: ['ignore', 'ignore', 'ignore'],
        windowsHide: true
      });
      child.unref();
      process.exit(0);
    } catch (e) {
      sysLog('stage from network path failed: ' + (e && e.message || e));
    }
  }
  const cfg = loadConfig();
  // 安装/升级=全新替换：先强卸载旧版再安装。
  // 安装向导 UI：语言窗先弹（不需要权限，双击立即有反馈），选完语言起进度窗，再提权安装；
  // FIN_UI_LANG/FIN_UI_SPAWNED 环境变量随提权继承防重复。
  if (!process.env.FIN_SILENT) {
    if (process.argv.indexOf('--fin-ui-spawned') >= 0) {
      process.env.FIN_UI_SPAWNED = '1';
    }
    if (!process.env.FIN_UI_LANG) {
      UI_LANG = pickInstallLang();
      if (UI_LANG < 0) process.exit(0);   // 用户取消安装（显式退出）
      process.env.FIN_UI_LANG = UI_LANG === 1 ? 'en' : 'zh';
    } else {
      UI_LANG = process.env.FIN_UI_LANG === 'en' ? 1 : 0;
    }
    if (process.env.FIN_UI_SPAWNED && process.env.FIN_STEP_FILE && fs.existsSync(process.env.FIN_STEP_FILE)) {
      initUiStepFile(false);
    } else if (!process.env.FIN_UI_SPAWNED) {
      initUiStepFile(true);
      process.env.FIN_UI_SPAWNED = '1';
      spawnProgressWindow({ steps: 8 });
    } else {
      initUiStepFile(false);
    }
  }
  let hasStep1 = false;
  if (!isAdmin()) {
    // 装甲 2（第一重）：在 UAC 提权之前，当前非提权进程（Medium IL）拥有当前登录用户的 SMB 共享凭据与映射盘权限！
    // 若用户配置中包含 UNC 网络共享目录（或已连接映射共享），先在此预扫描并落盘到 %TEMP%\fn_prescan_<pid>.json。
    let prescanFile = process.env.FIN_PRESCAN_FILE || '';
    if (!prescanFile && !process.env.FIN_SILENT) {
      try {
        const origExeForHost = process.env.FIN_ORIG_EXE_PATH || process.execPath;
        const pre = await prescanConfiguredSharesInUserContext(cfg, origExeForHost);
        if (pre && pre.scannedRoots && pre.scannedRoots.length) {
          prescanFile = path.join(os.tmpdir(), 'fn_prescan_' + process.pid + '.json');
          fs.writeFileSync(prescanFile, JSON.stringify(pre), 'utf8');
          const rootNames = pre.scannedRoots.map(r => r.root).join('、');
          logSlot('step1',
            '1. 共享目录扫描完成（' + rootNames + '）：共收录 ' + (pre.totalFiles || 0) + ' 个条目',
            '1. Network share scanned (' + rootNames + '): ' + (pre.totalFiles || 0) + ' items');
        } else {
          logSlot('step1', '1. 安装前环境检测完成', '1. Pre-install environment check completed');
        }
        hasStep1 = true;
      } catch (e) {
        sysLog('prescan before elevation err: ' + (e && e.message || e));
      }
    }
    if (!process.env.FIN_SILENT) {
      logStat('正在请求管理员权限以继续安装…', 'Requesting admin permission to continue…');
      await sleep(120);
    }
    // 提权重启透传沙箱锚点、原用户桌面/配置目录、预扫描结果及当前进度文件路径
    const origDesktop = process.env.FIN_DESKTOP_DIR || getDesktopDir();
    const origProfile = process.env.FIN_USERPROFILE_DIR || process.env.USERPROFILE || os.homedir();
    const origExe = process.env.FIN_ORIG_EXE_PATH || '';
    const stepFile = UI_STEP_FILE || process.env.FIN_STEP_FILE || '';
    elevateSelf([...(process.env.FIN_INSTALL_DIR ? ['--fin-install-dir', process.env.FIN_INSTALL_DIR] : []),
        ...(origDesktop ? ['--fin-desktop', origDesktop] : []),
        ...(origProfile ? ['--fin-userprofile', origProfile] : []),
        ...(prescanFile ? ['--fin-prescan', prescanFile] : []),
        ...(origExe ? ['--fin-orig-exe', origExe] : []),
        ...(stepFile ? ['--fin-step-file', stepFile] : []),
        ...(process.env.FIN_UI_LANG ? ['--fin-lang', process.env.FIN_UI_LANG] : []),
        ...(process.env.FIN_UI_SPAWNED ? ['--fin-ui-spawned', process.env.FIN_UI_SPAWNED] : [])]);
    return;
  }
  // 若当前直接具备管理员权限（无 UAC 或右键“以管理员身份运行”跳过非提权阶段），补写第 1 步，保证序号始终从 1. 开始
  if (!hasStep1 && !process.env.FIN_SILENT && UI_STEP_FILE) {
    const hasPrescan = !!(process.env.FIN_PRESCAN_FILE && fs.existsSync(process.env.FIN_PRESCAN_FILE));
    if (!hasPrescan) {
      logSlot('step1', '1. 安装前环境检测完成', '1. Pre-install environment check completed');
    }
  }
  try {
    // 提权后二次校验真实管理员权限：防止 UAC 受限/策略拦截导致非管理员直接进入安装引发 EPERM
    if (!SANDBOX && !isAdmin()) {
      throw makeInstallErr(
        '未获得管理员权限，无法写入安装目录 ' + INSTALL_DIR + '。请右键安装包，选择“以管理员身份运行”。',
        'Administrator privileges are required to install into ' + INSTALL_DIR + '. Please right-click the installer and select "Run as administrator".',
        null
      );
    }
    // 只卸载 html-FileNest 程序文件，用户配置/证书/索引库一律保留（见 uninstallProduct 的 keep 白名单）
    const cleanedOld = await uninstallProduct('html-FileNest', INSTALL_DIR);
    await install({ cleanedOld });
    if (!process.env.FIN_SILENT) {
      if (UI_STEP_FILE) { try { fs.appendFileSync(UI_STEP_FILE, 'DONE\n'); } catch {} }
    }
  } catch (e) {
    const msgText = (UI_LANG === 1 ? (e && e.enMsg) : (e && e.zhMsg)) || String((e && e.message) || e);
    if (UI_STEP_FILE) { try { fs.appendFileSync(UI_STEP_FILE, 'FAIL: ' + msgText + '\n'); } catch (e2) {} }
    throw e;
  }
  // FIN_SILENT=1（自动更新换手续传入）：跳过"部署成功"弹框，零手动
  if (!process.env.FIN_SILENT) {
    const doneCfg = loadConfig();
    const host = doneCfg.lan_mode ? (firstLanIp() || '0.0.0.0') : '127.0.0.1';
    const httpsLine = (doneCfg.ports && doneCfg.ports.https && Number(doneCfg.ports.https) > 0)
      ? (UI_LANG === 1 ? '\n· HTTPS: https://' + host + ':' + doneCfg.ports.https + '/' : '\n· HTTPS：https://' + host + ':' + doneCfg.ports.https + '/')
      : '';
    if (UI_LANG === 1) {
      showMsg(APP_NAME + ' v' + SERVICE_VER + ' installed',
        '· File manager: http://' + host + ':' + doneCfg.ports.http + '/' + httpsLine + '\n' +
        '· Config: ' + CONFIG_PATH + '\n\n' +
        'All drives are browsable by default. To restrict access, edit sources.default.roots in config.json.\n\n' +
        'Uninstall: double-click uninstall.exe (or html-FileNest.exe --uninstall)',
        'Information');
    } else {
      showMsg(APP_NAME + ' v' + SERVICE_VER + ' 部署成功',
        '· 文件管理器：http://' + host + ':' + doneCfg.ports.http + '/' + httpsLine + '\n' +
        '· 配置：' + CONFIG_PATH + '\n\n' +
        '默认允许浏览全盘。若需限制范围，请编辑 config.json 的 sources.default.roots。\n\n' +
        '卸载：双击 uninstall.exe（或 html-FileNest.exe --uninstall）',
        'Information');
    }
  }
}

// 为 INSTALL_DIR 配置最小必要 ACL：只对运行期需写入的缓存/数据位置授予 Users 修改权限；
// 保持系统默认目录继承（C:\ 默认继承即为 SYSTEM:F / Administrators:F / Users:RX，
// 既天然防普通用户篡改 exe/config，又避免破坏继承导致升级安装时 EPERM 锁死）。
function grantInstallDirDataAcl() {
  if (process.platform !== 'win32') return;
  try {
    const cacheDir = path.join(INSTALL_DIR, 'cache');
    if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
    spawnSync('icacls', [cacheDir, '/grant', 'Users:(OI)(CI)M', '/T', '/C', '/Q'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  } catch {}
  try {
    // 若 file-index.db 已存在，仅对该索引库文件（及 wal/shm）授予 Users 修改权限，不破坏程序文件继承
    for (const dbName of ['file-index.db', 'file-index.db-wal', 'file-index.db-shm', 'favorites.json', 'upload-journal.json']) {
      const fp = path.join(INSTALL_DIR, dbName);
      if (fs.existsSync(fp)) {
        spawnSync('icacls', [fp, '/grant', 'Users:M', '/C', '/Q'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
      }
    }
  } catch {}
}

async function install(opts) {
  const cleanedOld = !!(opts && opts.cleanedOld);
  if (!fs.existsSync(INSTALL_DIR)) fs.mkdirSync(INSTALL_DIR, { recursive: true });
  clearFileAttrsAndAcl(INSTALL_DIR, true);
  if (!cleanedOld) {
    logSlot('step2', '2. 安装目录已就绪：' + INSTALL_DIR, '2. Install dir ready: ' + INSTALL_DIR);
  } else {
    sysLog('Install dir ready: ' + INSTALL_DIR);
  }
  if (process.execPath.toLowerCase() !== EXE_PATH.toLowerCase()) {
    await deployFileRobust(process.execPath, EXE_PATH);
  }
  // 把独立 UI 页面 index.html 复制到 INSTALL_DIR（源：exe 旁 / 脚本旁 / cwd）
  {
    const uiDst = path.join(INSTALL_DIR, 'index.html');
    let uiSrc = null;
    for (const cand of findUIDirCandidates()) {
      try {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) { uiSrc = cand; break; }
      } catch {}
    }
    const uiSamePath = uiSrc && path.resolve(uiSrc).toLowerCase() === path.resolve(uiDst).toLowerCase();
    if (!uiSamePath) {
      const uiNew = uiSrc ? fs.readFileSync(uiSrc, 'utf8') : UI_HTML_DEPLOY;
      const uiOld = fs.existsSync(uiDst) ? fs.readFileSync(uiDst, 'utf8') : null;
      if (uiOld !== uiNew) {
        try {
          if (uiSrc) {
            await deployFileRobust(uiSrc, uiDst);
          } else {
            clearFileAttrsAndAcl(uiDst, false);
            fs.writeFileSync(uiDst, uiNew, 'utf8');
          }
        } catch (e) {
          throw makeInstallErr('无法写入界面文件（' + uiDst + '）：' + ((e && e.rawCode) || (e && e.message) || ''),
            'Unable to write UI file (' + uiDst + '): ' + ((e && e.rawCode) || (e && e.message) || ''), e);
        }
      }
      try { if (fs.existsSync(uiDst + '.bak')) await removeWithRetry(uiDst + '.bak', false); } catch {}
    }
  }
  try {
    if (UNINSTALL_EXE_B64) {
      const unDst = path.join(INSTALL_DIR, 'uninstall.exe');
      const tmpUn = path.join(os.tmpdir(), 'fn_uninst_' + process.pid + '.exe');
      fs.writeFileSync(tmpUn, Buffer.from(UNINSTALL_EXE_B64, 'base64'));
      try { await deployFileRobust(tmpUn, unDst); } finally { try { fs.unlinkSync(tmpUn); } catch {} }
    }
  } catch (e) { sysLog('deploy uninstall.exe err: ' + (e && e.message || e)); }
  log('3. 程序、界面与卸载入口已部署完成', '3. Program, UI and uninstaller deployed');
  // config.json：缺失→写最新默认；已存在→先备份 config.json.bak，再以最新模板为底合并升级
  let cfgUpgraded = false;
  if (!fs.existsSync(CONFIG_PATH)) {
    try {
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf8');
    } catch (e) {
      throw makeInstallErr('无法写入配置文件（' + CONFIG_PATH + '）：' + ((e && e.code) || (e && e.message) || ''),
        'Unable to write config file (' + CONFIG_PATH + '): ' + ((e && e.code) || (e && e.message) || ''), e);
    }
  } else {
    let oldRaw = null;
    try { oldRaw = fs.readFileSync(CONFIG_PATH, 'utf8'); } catch {}
    try {
      const oldCfg = oldRaw != null ? JSON.parse(oldRaw) : {};
      const merged = mergeConfigUpgrade(DEFAULT_CONFIG,
        (oldCfg && typeof oldCfg === 'object' && !Array.isArray(oldCfg)) ? oldCfg : {});
      if (oldRaw != null) { try { fs.writeFileSync(CONFIG_PATH + '.bak', oldRaw, 'utf8'); } catch {} }
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');
      cfgUpgraded = true;
    } catch (e) {
      try { if (oldRaw != null) fs.writeFileSync(CONFIG_PATH + '.bak', oldRaw, 'utf8'); } catch (e2) {}
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf8');
      cfgUpgraded = false;
    }
  }
  const vbsBody = 'CreateObject("WScript.Shell").Run "cmd /c set UV_THREADPOOL_SIZE=64 && ""' + EXE_PATH + '"" --serve", 0, False\r\n';
  try {
    if (!fs.existsSync(VBS_PATH) || fs.readFileSync(VBS_PATH, 'ascii') !== vbsBody) {
      fs.writeFileSync(VBS_PATH, vbsBody, 'ascii');
    }
  } catch (e) {
    if (!fs.existsSync(VBS_PATH)) fs.writeFileSync(VBS_PATH, vbsBody, 'ascii');
  }
  log(cfgUpgraded
    ? '4. 配置文件已合并升级，启动脚本已就绪'
    : '4. 默认配置与启动脚本已就绪',
    cfgUpgraded ? '4. Config upgraded and startup script ready' : '4. Default config and startup script ready');
  const effCfg = loadConfig();
  if (effCfg.ports && effCfg.ports.https && Number(effCfg.ports.https) > 0) {
    if (!fs.existsSync(PFX_PATH)) {
      logSlot('cert', '5. 正在生成 HTTPS 证书…', '5. Generating HTTPS certificate…');
      makeCert();
      logSlot('cert', '5. HTTPS 证书与权限配置已完成', '5. HTTPS certificate and permissions configured');
    } else {
      log('5. HTTPS 证书与权限配置已就绪', '5. HTTPS certificate and permissions ready');
    }
  } else {
    log('5. 权限配置已完成（HTTPS 未启用）', '5. Permissions configured (HTTPS disabled)');
  }

  try { grantInstallDirDataAcl(); } catch (e) { sysLog('acl warning: ' + (e && e.message || e)); }

  // 计划任务以当前登录用户普通权限（/rl limited，Medium IL）运行，确保 100% 继承当前用户的 SMB 共享凭据与映射网络驱动器
  spawnSync('schtasks', ['/create', '/tn', TASK_NAME,
    '/tr', 'wscript.exe "' + VBS_PATH + '"',
    '/sc', 'onlogon', '/rl', 'limited', '/f'],
    { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  log('6. 开机自启任务已注册', '6. Autostart task registered');

  const cfg = loadConfig();
  // 通用共享盘索引预热（仅针对用户 config.json 中实际配置的 UNC 网络共享目录，零硬编码）
  if (hasConfiguredUncRoots(cfg)) {
    logSlot('unc', '7. 正在检查已配置的网络共享目录…', '7. Checking configured network shares…');
    await warmUpConfiguredUncRoots(cfg, process.env.FIN_PRESCAN_FILE || '');
  }

  logSlot('service', '8. 服务启动中…', '8. Starting service…');
  if (!startServiceDeElevated()) {
    spawn('wscript.exe', [VBS_PATH],
      { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }).unref();
  }

  for (let i = 0; i < 50; i++) {
    if (await portOpen(cfg.ports.http)) {
      logSlot('service', '8. 服务已就绪：http://127.0.0.1:' + cfg.ports.http + '/', '8. Service ready: http://127.0.0.1:' + cfg.ports.http + '/');
      return;
    }
    await sleep(300);
  }
  throw new Error('服务启动超时');
}

// ============ 通用共享盘直接双击安装与降权辅助（零业务硬编码） ============
function runToolSync(args, timeoutMs) {
  try {
    const r = spawnSync(args[0], args.slice(1), {
      encoding: 'utf8',
      windowsHide: true,
      creationFlags: PS_CREATION_FLAGS,
      timeout: timeoutMs || 6000
    });
    return r && r.status === 0 ? String(r.stdout || '') : null;
  } catch { return null; }
}
function extractUncHostRoot(p) {
  const s = String(p || '').trim().replace(/\//g, '\\');
  const m = s.match(/^\\\\([^\\]+)(?:\\([^\\]+))?/);
  if (!m) return null;
  return { path: m[2] ? ('\\\\' + m[1] + '\\' + m[2]) : ('\\\\' + m[1]), host: m[1].toLowerCase() };
}
function getUserMappedUncShares() {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    const ex = extractUncHostRoot(p);
    if (!ex) return;
    const k = ex.path.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(ex.path); }
  };
  try {
    const sids = parseHkuSids(runToolSync(['reg', 'query', 'HKU'], 5000));
    const jobs = [
      runToolSync(['reg', 'query', 'HKCU\\Network', '/s', '/v', 'RemotePath'], 5000),
      runToolSync(['net', 'use'], 5000),
    ];
    for (const t of jobs) {
      if (!t) continue;
      for (const m of t.matchAll(/\\\\[^\s\r\n]+/g)) add(m[0]);
    }
    if (Array.isArray(sids)) {
      for (const sid of sids) {
        const t = runToolSync(['reg', 'query', 'HKEY_USERS\\' + sid + '\\Network', '/s', '/v', 'RemotePath'], 5000);
        if (!t) continue;
        for (const m of t.matchAll(/\\\\[^\s\r\n]+/g)) add(m[0]);
      }
    }
  } catch {}
  return out;
}
function collectConfiguredUncRoots(cfg, origExePath) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    const s = String(p || '').trim().replace(/[\\\/]+$/, '');
    if (!/^\\\\[^\\]+/.test(s)) return;
    const k = s.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(s); }
  };
  try {
    for (const src of Object.values((cfg && cfg.sources) || {})) {
      if (!src || (src.type && src.type !== 'local')) continue;
      for (const r of (src.roots || [])) add(r);
    }
  } catch {}
  // 若安装包本身位于某 UNC 共享主机上，且用户配置允许全网或该主机，补充记录该主机根便于索引预热
  if (origExePath && /^\\\\/.test(String(origExePath).trim())) {
    const ex = extractUncHostRoot(origExePath);
    if (ex) add('\\\\' + ex.host);
  }
  return out;
}
function hasConfiguredUncRoots(cfg) {
  try {
    for (const src of Object.values((cfg && cfg.sources) || {})) {
      if (!src || (src.type && src.type !== 'local')) continue;
      for (const r of (src.roots || [])) {
        if (/^\\\\[^\\]+/.test(String(r || '').trim())) return true;
      }
    }
  } catch {}
  return false;
}
// 通用扫描指定目录及其直接子目录骨架（纯内存，遵守 deniedPaths 与 checkExtension，不碰本地 SQLite）
async function scanUncSubtreeInMemory(rootClean, cfg) {
  const dirsMap = [];
  const queue = [{ dir: rootClean, depth: 0 }];
  const visited = new Set();
  let totalFiles = 0;
  while (queue.length) {
    const cur = queue.shift();
    const ck = cur.dir.toLowerCase();
    if (visited.has(ck)) continue;
    visited.add(ck);
    let items = [];
    try {
      const r = await scanDirList(cur.dir, cfg, 8);
      if (r && Array.isArray(r.items)) {
        items = r.items.map(x => ({
          name: x.name, path: x.path, type: x.type,
          size: x.size || 0, mtime: x.mtime || 0, ctime: x.ctime || 0, ext: x.ext || ''
        }));
      }
    } catch { continue; }
    dirsMap.push({ dir: cur.dir, items });
    totalFiles += items.filter(x => x.type === 'file').length;
    if (cur.depth < 1) {
      for (const it of items) {
        if (it.type === 'dir' && !isDenied(it.path, cfg)) queue.push({ dir: it.path, depth: cur.depth + 1 });
      }
    }
  }
  return { dirs: dirsMap, totalFiles };
}
async function prescanConfiguredSharesInUserContext(cfg, origExePath) {
  try { if (typeof _badHost !== 'undefined' && _badHost && _badHost.clear) _badHost.clear(); } catch {}
  const candidates = collectConfiguredUncRoots(cfg, origExePath);
  const scannedRoots = [];
  const accessibleShares = [];
  const accSeen = new Set();
  let totalFiles = 0;
  for (const cand of candidates) {
    if (isDenied(cand, cfg)) continue;
    const accessible = await Promise.race([
      fs.promises.access(cand).then(() => true).catch(() => false),
      sleep(8000).then(() => false),
    ]);
    if (!accessible) continue;
    const ex = extractUncHostRoot(cand);
    if (ex && !accSeen.has(ex.path.toLowerCase())) {
      accSeen.add(ex.path.toLowerCase());
      accessibleShares.push(ex.path);
    }
    logSlot('step1', '1. 正在扫描共享目录（' + cand + '）…', '1. Scanning network share (' + cand + ')…');
    try {
      const out = await scanUncSubtreeInMemory(cand, cfg);
      scannedRoots.push({ root: cand, dirs: out.dirs, totalFiles: out.totalFiles });
      totalFiles += out.totalFiles;
      logSlot('step1',
        '1. 共享目录扫描完成（' + cand + '）：共收录 ' + out.totalFiles + ' 个条目',
        '1. Network share scanned (' + cand + '): ' + out.totalFiles + ' items');
    } catch (e) {
      sysLog('prescan unc err (' + cand + '): ' + (e && e.message || e));
    }
  }
  return { ok: true, scannedRoots, accessibleShares, mappedShares: getUserMappedUncShares(), totalFiles, scannedAt: Date.now() };
}
function importUncPrescanIntoDb(pre, cfg) {
  if (!pre || !Array.isArray(pre.scannedRoots) || !pre.scannedRoots.length) return { importedRoots: [], totalFiles: 0 };
  const importedRoots = [];
  let totalFiles = 0;
  const db = indexDb();
  if (!db) return { importedRoots, totalFiles };
  for (const sr of pre.scannedRoots) {
    const rk = String(sr.root || '').replace(/[\\\/]+$/, '');
    if (!rk || !Array.isArray(sr.dirs)) continue;
    for (const d of sr.dirs) {
      if (!d || !d.dir || !Array.isArray(d.items)) continue;
      try {
        writeDirIndex(d.dir, d.items);
      } catch (e) { sysLog('importUncPrescanIntoDb write err: ' + (e && e.message || e)); }
    }
    importedRoots.push(rk);
    const exR = extractUncShare(rk);
    if (exR) rememberKnownShare(exR.path);
    totalFiles += Number(sr.totalFiles) || 0;
  }
  try { netCache = null; netCacheAt = 0; } catch {}
  return { importedRoots, totalFiles };
}
function launchDeElevatedVbs(runCmdLine) {
  try {
    const tmpVbs = path.join(os.tmpdir(), 'fn_deelev_' + process.pid + '_' + Date.now() + '.vbs');
    const vbs = 'On Error Resume Next\r\n' +
      'CreateObject("WScript.Shell").Run "' + String(runCmdLine).replace(/"/g, '""') + '", 0, False\r\n' +
      'CreateObject("Scripting.FileSystemObject").DeleteFile WScript.ScriptFullName\r\n';
    fs.writeFileSync(tmpVbs, vbs, 'ascii');
    const child = spawn('explorer.exe', [tmpVbs], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: false });
    child.unref();
    return true;
  } catch { return false; }
}
function launchDeElevatedSelf(exePath, args) {
  const exe = String(exePath || '');
  const argStr = (args || []).map(a => '""' + String(a).replace(/"/g, '') + '""').join(' ');
  return launchDeElevatedVbs('""' + exe.replace(/"/g, '') + '""' + (argStr ? ' ' + argStr : ''));
}
function startServiceDeElevated() {
  if (!fs.existsSync(VBS_PATH)) return false;
  return launchDeElevatedVbs('wscript.exe ""' + VBS_PATH.replace(/"/g, '') + '""');
}
async function runDeElevatedUserPrescanUnc(cfg) {
  if (!fs.existsSync(EXE_PATH)) return { importedRoots: [], totalFiles: 0 };
  const outFile = path.join(os.tmpdir(), 'fn_uncprescan_' + process.pid + '_' + Date.now() + '.json');
  const args = ['--user-prescan-unc', outFile];
  const origDesktop = process.env.FIN_DESKTOP_DIR || getDesktopDir();
  const origProfile = process.env.FIN_USERPROFILE_DIR || process.env.USERPROFILE || os.homedir();
  const origExe = process.env.FIN_ORIG_EXE_PATH || '';
  if (origDesktop) args.push('--fin-desktop', origDesktop);
  if (origProfile) args.push('--fin-userprofile', origProfile);
  if (origExe) args.push('--fin-orig-exe', origExe);
  if (!launchDeElevatedSelf(EXE_PATH, args)) return { importedRoots: [], totalFiles: 0 };
  for (let i = 0; i < 80; i++) {
    await sleep(500);
    if (fs.existsSync(outFile)) {
      try {
        const raw = fs.readFileSync(outFile, 'utf8');
        if (raw && raw.length > 10) {
          const parsed = JSON.parse(raw);
          try { fs.unlinkSync(outFile); } catch {}
          if (parsed && Array.isArray(parsed.scannedRoots) && parsed.scannedRoots.length) {
            return importUncPrescanIntoDb(parsed, cfg);
          }
          return { importedRoots: [], totalFiles: 0 };
        }
      } catch {}
    }
  }
  try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch {}
  return { importedRoots: [], totalFiles: 0 };
}
async function warmUpConfiguredUncRoots(cfg, prescanFile) {
  const importedSet = new Set();
  let totalFiles = 0;
  if (prescanFile) {
    try {
      if (fs.existsSync(prescanFile)) {
        const pre = JSON.parse(fs.readFileSync(prescanFile, 'utf8'));
        const imp = importUncPrescanIntoDb(pre, cfg);
        for (const rk of imp.importedRoots) importedSet.add(rk.toLowerCase());
        totalFiles += imp.totalFiles;
        if (imp.importedRoots.length) {
          logSlot('unc',
            '7. 共享目录索引已写入（共 ' + imp.totalFiles + ' 个条目）',
            '7. Network share index written (' + imp.totalFiles + ' items)');
        }
      }
    } catch (e) { sysLog('import unc prescan err: ' + (e && e.message || e)); }
    try { if (fs.existsSync(prescanFile)) fs.unlinkSync(prescanFile); } catch {}
  }
  // 检查用户配置的其他尚未导入的 UNC 目录（已导入的绝不重扫）
  try { if (typeof _badHost !== 'undefined' && _badHost && _badHost.clear) _badHost.clear(); } catch {}
  const remaining = collectConfiguredUncRoots(cfg, process.env.FIN_ORIG_EXE_PATH || process.execPath)
    .filter(r => !importedSet.has(r.toLowerCase()) && !isDenied(r, cfg));
  let directScanned = 0;
  for (const rootClean of remaining) {
    const accessible = await Promise.race([
      fs.promises.access(rootClean).then(() => true).catch(() => false),
      sleep(4000).then(() => false),
    ]);
    if (!accessible) continue;
    try {
      const out = await scanUncSubtreeInMemory(rootClean, cfg);
      importUncPrescanIntoDb({ scannedRoots: [{ root: rootClean, dirs: out.dirs, totalFiles: out.totalFiles }] }, cfg);
      importedSet.add(rootClean.toLowerCase());
      totalFiles += out.totalFiles;
      directScanned++;
    } catch {}
  }
  if (!importedSet.size && remaining.length && isAdmin()) {
    try {
      const de = await runDeElevatedUserPrescanUnc(cfg);
      for (const rk of de.importedRoots) importedSet.add(rk.toLowerCase());
      totalFiles += de.totalFiles;
    } catch {}
  }
  if (!importedSet.size) {
    logSlot('unc', '7. 配置的网络共享目录暂不可访问（可稍后打开页面刷新）', '7. Configured network share unreachable (refresh later in UI)');
  } else if (directScanned > 0) {
    logSlot('unc',
      '7. 共享目录索引已就绪（共 ' + totalFiles + ' 个条目）',
      '7. Network share index ready (' + totalFiles + ' items)');
  }
}
async function runUserPrescanUncCli(outFile) {
  try {
    const cfg = loadConfig();
    const origExe = process.env.FIN_ORIG_EXE_PATH || process.execPath;
    const pre = await prescanConfiguredSharesInUserContext(cfg, origExe);
    const tmp = outFile + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(pre), 'utf8');
    try { fs.renameSync(tmp, outFile); } catch { fs.writeFileSync(outFile, JSON.stringify(pre), 'utf8'); }
    process.exit(0);
  } catch (e) {
    try { fs.writeFileSync(outFile, JSON.stringify({ ok: false, scannedRoots: [], totalFiles: 0 }), 'utf8'); } catch {}
    process.exit(1);
  }
}

// ============ 卸载 ============
// 卸载 UI：全程进度窗逐步播报；收尾弹框只写一行"html-FileNest 卸载完成"，语言跟随用户配置系统显示语言
function resolveUiLang() {
  const li = process.argv.indexOf('--fin-lang');
  const v = (li >= 0 ? process.argv[li + 1] : '') || process.env.FIN_UI_LANG || '';
  if (v === 'en') return 1;
  if (v === 'zh') return 0;
  try {
    const loc = String((Intl.DateTimeFormat().resolvedOptions().locale || '')).toLowerCase();
    if (loc) return loc.indexOf('zh') === 0 ? 0 : 1;
  } catch {}
  try {
    const r = runPS('[System.Globalization.CultureInfo]::CurrentUICulture.TwoLetterISOLanguageName');
    return ((r.stdout || '').trim().toLowerCase() === 'zh') ? 0 : 1;
  } catch { return 0; }
}
function uninstallUiStart() {
  UI_LANG = resolveUiLang();
  if (process.argv.indexOf('--fin-ui-spawned') >= 0) {
    process.env.FIN_UI_SPAWNED = '1';
    initUiStepFile(false);
    return;
  }
  initUiStepFile(true);
  spawnProgressWindow({
    title: UI_LANG === 1 ? 'html-FileNest Uninstall' : 'html-FileNest 卸载向导',
    subtitle: UI_LANG === 1 ? 'Uninstall' : '卸载',
    doneTxt: UI_LANG === 1 ? 'Uninstall completed' : '卸载完成',
    steps: 4
  });
}
function doUninstall() {
  if (!isAdmin()) {
    uninstallUiStart();
    const sf = UI_STEP_FILE || process.env.FIN_STEP_FILE || '';
    elevateSelf(['--uninstall', '--fin-lang', UI_LANG === 1 ? 'en' : 'zh', '--fin-ui-spawned', ...(sf ? ['--fin-step-file', sf] : [])]);
    return;
  }
  uninstallUiStart();
  log('1. 正在停止服务…', '1. Stopping service…');
  const cfg = loadConfig();
  try {
    const killPorts = [cfg.ports && cfg.ports.http, cfg.ports && cfg.ports.https]
      .filter(x => x && Number(x) > 0).join(',');
    if (killPorts) {
      runPS("Get-NetTCPConnection -LocalPort " + killPorts +
        " -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | " +
        "ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }");
    }
  } catch {}
  log('2. 正在移除开机自启任务…', '2. Removing autostart task…');
  spawnSync('schtasks', ['/end', '/tn', TASK_NAME], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  spawnSync('schtasks', ['/delete', '/tn', TASK_NAME, '/f'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  log('3. 正在清理证书、启动脚本与界面文件…', '3. Cleaning certificates, startup script and UI files…');
  let certRemoved = false;
  const uh = getUiHost();
  if (uh) {
    try {
      const r = spawnSync(uh, ['--remove-root-cert', CERT_CN],
        { encoding: 'utf8', windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
      certRemoved = !!(r && r.status === 0);
    } catch {}
  }
  if (!certRemoved) {
    try {
      runPS("Get-ChildItem Cert:\\LocalMachine\\Root | Where-Object {$_.Subject -like '*" + CERT_CN + "*'} | " +
        "Remove-Item -Force -ErrorAction SilentlyContinue");
    } catch {}
  }
  [VBS_PATH, PFX_PATH, CER_PATH, path.join(INSTALL_DIR, 'index.html'), path.join(INSTALL_DIR, 'index.html.bak')].forEach(f => {
    try {
      if (fs.existsSync(f)) {
        clearFileAttrsAndAcl(f, false);
        fs.unlinkSync(f);
      }
    } catch {}
  });
  log('4. 卸载完成', '4. Uninstall completed');
  if (UI_STEP_FILE) { try { fs.appendFileSync(UI_STEP_FILE, 'DONE\n'); } catch {} }
  showMsg(UI_LANG === 1 ? 'html-FileNest uninstalled' : 'html-FileNest 卸载完成', '', 'Information');
}

// ============ 服务停止/重启（客户机运维入口） ============
// 计划任务经 wscript start.vbs 拉起后 wscript 即退出，服务进程脱离任务管控
// （schtasks /end 摸不到它）。停止/重启动作全部委托给一次性 VBS 外力执行：
// WMI 按"同一 exe 路径 + 命令行带 --serve"精确停止，不误伤其他安装、不依赖 PID 文件；
// 不用 PowerShell 做关键路径（客户机环境差异大，启动不稳会把重启流程做丢）。
function serviceControlVbs(exePath, alsoRelaunch) {
  const exe = String(exePath).replace(/"/g, '""');
  const L = [];
  L.push('On Error Resume Next');
  L.push('Set wmi = GetObject("winmgmts:\\\\.\\root\\cimv2")');
  L.push('Function SvcAlive()');
  L.push('  SvcAlive = False');
  L.push("  For Each q In wmi.ExecQuery(\"SELECT CommandLine, ExecutablePath FROM Win32_Process WHERE Name = 'html-FileNest.exe'\")");
  L.push('    If Not q.ExecutablePath Is Nothing Then');
  L.push('      If LCase(q.ExecutablePath) = LCase("' + exe + '") And InStr(q.CommandLine, "--serve") > 0 Then SvcAlive = True');
  L.push('    End If');
  L.push('  Next');
  L.push('End Function');
  if (alsoRelaunch) L.push('WScript.Sleep 2000');  // 等 HTTP 响应发完再动手
  L.push("For Each p In wmi.ExecQuery(\"SELECT ProcessId, CommandLine, ExecutablePath FROM Win32_Process WHERE Name = 'html-FileNest.exe'\")");
  L.push('  If Not p.ExecutablePath Is Nothing Then');
  L.push('    If LCase(p.ExecutablePath) = LCase("' + exe + '") And InStr(p.CommandLine, "--serve") > 0 Then p.Terminate');
  L.push('  End If');
  L.push('Next');
  if (alsoRelaunch) {
    L.push('WScript.Sleep 2000');  // 等端口释放（Terminate 后句柄释放可能慢，1 秒不够）
    L.push('For i = 1 To 5');
    L.push('  CreateObject("WScript.Shell").Run """' + exe + '"" --serve", 0, False');
    L.push('  WScript.Sleep 3000');
    L.push('  If SvcAlive() Then Exit For');
    L.push('  WScript.Sleep 2000');
    L.push('Next');
    L.push('If Not SvcAlive() Then');
    L.push('  Set fso = CreateObject("Scripting.FileSystemObject")');
    L.push('  Set f = fso.CreateTextFile(fso.GetParentFolderName("' + exe + '") & "\\restart-failed.log", True)');
    L.push('  f.WriteLine CStr(Now) & " relaunch failed: ' + exe + '"');
    L.push('  f.Close');
    L.push('End If');
  }
  return L.join('\r\n') + '\r\n';
}

function runServiceControl(alsoRelaunch) {
  const vbs = path.join(process.env.TEMP || process.env.TMP || '.',
    'html-FileNest-service-' + (alsoRelaunch ? 'restart' : 'stop') + '-' + process.pid + '.vbs');
  // UTF-16 LE + BOM 写入：wscript 按 BOM 解码，exe 路径含中文/特殊字符才不会被 ascii 打碎成 '?'
  fs.writeFileSync(vbs, Buffer.concat([
    Buffer.from([0xFF, 0xFE]),
    Buffer.from(serviceControlVbs(process.execPath, alsoRelaunch), 'utf16le')
  ]));
  if (alsoRelaunch) {
    // 外力脚本自带"等响应->杀旧->等端口->拉起->验证重试"序列，调用方立即返回即可
    spawn('wscript.exe', [vbs], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }).unref();
  } else {
    spawnSync('cscript.exe', ['//Nologo', vbs], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  }
}

function doStop() {
  runServiceControl(false);
  console.log('html-FileNest: service stopped');
}

function doRestart() {
  runServiceControl(true);
  console.log('html-FileNest: service restarting');
}

// UI 入口（POST /api/service-restart）：与 --restart 同一条路径
function serviceRestartOp(res) {
  runServiceControl(true);
  sendJson(res, 200, { ok: true, restarting: true });
}

// ============ 安全校验 ============
function hostOfHeader(h) {
  const s = String(h || '').toLowerCase();
  const m = s.match(/^\[([^\]]+)\](?::\d+)?$/);
  return m ? m[1] : s.split(':')[0];
}
// Host 头门禁（防 DNS rebinding）：默认只认本机名（127.0.0.1 / localhost / ::1）；
// lan_mode:true 时追加放行本机机器名与本机网卡 IP（局域网访问 Host 头即本机 IP/机器名），
// 伪造域名解析到本机仍拒。
function isAllowedHostHeader(h) {
  if (!h) return false;
  const host = hostOfHeader(h);
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return true;
  if (!loadConfig().lan_mode) return false;
  if (host === os.hostname().toLowerCase()) return true;
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const it of ifs[name] || []) {
        if (String(it.address).toLowerCase() === host) return true;
      }
    }
  } catch {}
  return false;
}
// 请求来源是否服务机本机（用于区分“本机模式隐藏下载”与“局域网/远程非本机显示下载”）：
// 1. lan_mode:false（仅监听 127.0.0.1）→ 一律本机；
// 2. 外部/局域网直连（TCP 对端非回环且非本机网卡 IP）→ 必为非本机，忽略任何客户端可伪造的代理头防绕过；
// 3. 对端为回环（127.0.0.1 / ::1）或本机网卡 IP 时：
//    - 若携带合法代理客户端 IP 头（X-Real-Ip / CF-Connecting-IP / True-Client-IP / X-Forwarded-For / Forwarded），按该真实客户端 IP 判定；
//    - 若携带网关/反代头（x-gateway-user / via / x-forwarded-*）→ 经本机网关/反代接入，判为非本机；
//    - 若 Host 为回环地址（127.0.0.1 / localhost / ::1）→ 真正本机访问，判为本机；
//    - 若 Host 非回环但端口与本服务实际监听端口不同（如本机接管口转发至本服务），或主机名非本机网卡/机器名 → 经本机反代接入，判为非本机；
//    - 其余（本机直连自身网卡 IP + 自身监听端口，无反代/网关键）→ 判为本机。
function normalizeIp(ip) {
  if (!ip) return '';
  let s = String(ip).trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1).trim();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  if (s === '0:0:0:0:0:0:0:1') return '::1';
  return s;
}

function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost' || /^127\.\d+\.\d+\.\d+$/.test(ip);
}

function isOwnInterfaceIp(ip) {
  if (!ip) return false;
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const it of ifs[name] || []) {
        if (normalizeIp(it.address) === ip) return true;
      }
    }
  } catch {}
  return false;
}

function parseHostHeader(h) {
  const s = String(h || '').trim().toLowerCase();
  if (!s) return { host: '', port: '' };
  const v6 = s.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (v6) return { host: v6[1].trim(), port: v6[2] || '' };
  const idx = s.lastIndexOf(':');
  if (idx > 0 && /^\d+$/.test(s.slice(idx + 1))) {
    return { host: s.slice(0, idx).trim(), port: s.slice(idx + 1) };
  }
  return { host: s, port: '' };
}

function isLoopbackHost(h) {
  if (!h) return false;
  return isLoopbackIp(normalizeIp(h));
}

function hasProxyOrGatewayHeaders(req) {
  const hdrs = req && req.headers;
  if (!hdrs) return false;
  return !!(
    hdrs['x-gateway-user'] ||
    hdrs['x-forwarded-host'] ||
    hdrs['x-forwarded-proto'] ||
    hdrs['x-forwarded-port'] ||
    hdrs['via'] ||
    hdrs['forwarded']
  );
}

function extractProxyClientIp(req) {
  const hdrs = req && req.headers;
  if (!hdrs) return '';
  const single = ['x-real-ip', 'cf-connecting-ip', 'true-client-ip'];
  for (const h of single) {
    const raw = hdrs[h];
    if (!raw) continue;
    const cand = normalizeIp(String(Array.isArray(raw) ? raw[0] : raw));
    if (cand && net.isIP(cand)) return cand;
  }
  const xff = hdrs['x-forwarded-for'];
  if (xff) {
    for (const part of String(Array.isArray(xff) ? xff[0] : xff).split(',')) {
      const cand = normalizeIp(part);
      if (cand && net.isIP(cand)) return cand;
    }
  }
  const fwd = hdrs['forwarded'];
  if (fwd) {
    const m = String(Array.isArray(fwd) ? fwd[0] : fwd).match(/for="?\[?([^;\],"\s]+)\]?"?/i);
    if (m) {
      const cand = normalizeIp(m[1]);
      if (cand && net.isIP(cand)) return cand;
    }
  }
  return '';
}

function isLocalRequest(req) {
  if (!req) return false;
  const cfg = loadConfig();
  if (!cfg.lan_mode) return true;

  const peer = normalizeIp(req.socket && req.socket.remoteAddress);
  const isTrustedPeer = isLoopbackIp(peer) || isOwnInterfaceIp(peer);
  if (!isTrustedPeer) return false;

  const proxyIp = extractProxyClientIp(req);
  if (proxyIp) {
    return isLoopbackIp(proxyIp) || isOwnInterfaceIp(proxyIp);
  }

  if (hasProxyOrGatewayHeaders(req)) return false;

  const parsedHost = parseHostHeader(req.headers && req.headers.host);
  const localPort = String((req.socket && req.socket.localPort) || '');
  if (parsedHost.host) {
    if (isLoopbackHost(parsedHost.host)) return true;
    if (parsedHost.port && localPort && parsedHost.port !== localPort) return false;
    const hostNorm = normalizeIp(parsedHost.host);
    if (!isOwnInterfaceIp(hostNorm) && hostNorm !== os.hostname().toLowerCase()) {
      return false;
    }
  }

  return true;
}

// 局域网模式显示地址（部署消息/启动日志用）：首个非回环 IPv4
function firstLanIp() {
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const it of ifs[name] || []) {
        if (it.family === 'IPv4' && !it.internal) return it.address;
      }
    }
  } catch {}
  return null;
}
function normalizeOrigin(o) {
  try { return new URL(o).origin; } catch (e) { return ''; }
}
// 应用主页恒放行，不参与白名单：本机（127.0.0.1 / localhost / ::1）+ 配置端口（cfg.ports，
// 默认 20000/20443）。端口跟随 config.json 动态判定（热加载，改端口后自家 UI 照常恒放行）；
// 另有 Origin==Host 同源判定兜底（见 requestOriginAllowed）。
function isSelfOrigin(o) {
  try {
    const u = new URL(o);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h !== '127.0.0.1' && h !== 'localhost' && h !== '::1') return false;
    const ports = loadConfig().ports || DEFAULT_PORTS;
    const httpPort = ports.http ? String(ports.http) : '';
    const httpsPort = ports.https ? String(ports.https) : '';
    // URL 显式端口缺省时（http://h:80、https://h:443）u.port 为空串，归一化后再比
    const p = u.port || (u.protocol === 'https:' ? '443' : '80');
    return (u.protocol === 'http:' && !!httpPort && p === httpPort) ||
           (u.protocol === 'https:' && !!httpsPort && p === httpsPort);
  } catch (e) { return false; }
}
// 调用网页白名单：主页恒放行；只对其他站点生效，空名单默认全禁止；
// 条目可写完整 Origin（http://192.168.1.10）或域名（192.168.1.10）；Origin: null 一律拒。
// 无 Origin 的请求（curl、本地脚本）与 v2.0.1.0 一致放行；浏览器 Sec-Fetch-Site: cross-site 拒绝。
function requestOriginAllowed(req) {
  const o = req.headers.origin;
  if (o) {
    if (isSelfOrigin(o)) return true;
    // 自源补充判定：Origin 与请求 Host 一致 = 同源 UI 自调用。
    // 客户改端口后 Origin 端口不再是固定默认值，光认 20000/20443 会把自家 UI 的请求拒掉；
    // Host 由浏览器按目标 URL 生成（禁止头），跨站伪造不了，安全面不受影响。
    try {
      if (new URL(o).host.toLowerCase() === String(req.headers.host || '').toLowerCase()) return true;
    } catch {}
    const t = normalizeOrigin(o);
    if (!t) return false;
    const list = (loadConfig().security || {}).allowedOrigins;
    if (!Array.isArray(list) || list.length === 0) return false;
    let host = '';
    try { host = new URL(t).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch {}
    return list.some(e => {
      const s = String(e || '').trim().toLowerCase();
      return !!s && (normalizeOrigin(s) === t || s === host);
    });
  }
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

// ============ 服务 ============
function runServer() {
  const cfg = loadConfig();
  // 监听绑定：lan_mode:true 绑 0.0.0.0（局域网可访问），false 绑 127.0.0.1（仅本机）。
  // 注意：绑定在启动时确定，改 config.json 的 lan_mode 后需 --restart 生效。
  const bindHost = cfg.lan_mode ? '0.0.0.0' : '127.0.0.1';
  const displayHost = cfg.lan_mode ? (firstLanIp() || '0.0.0.0') : '127.0.0.1';
  // 启动即后台预热共享枚举（等 PowerShell 冷启动），用户点盘符页时已缓存命中（2026-11-16）
  setTimeout(() => { listNetShares().catch(() => {}); }, 500);
  // 启动后台预热图标/缩略图 FFI 链与解码 worker 池（2026-11-19）：首个用户请求免
  // dlopen/GDI+ 冷启动 + worker 启动/ JIT 税；失败静默（运行期按需懒加载兜底）
  setTimeout(() => {
    try {
      shellFfi();
      gdiplusFfi();
      const pool = thumbPool();
      if (pool && cfg.cacheDir) {
        // 每个 worker 发一张微型 BMP 解码任务空转预热（解码路径 JIT + GDI+ 懒初始化）
        const tdir = path.join(cfg.cacheDir, 'thumbs');
        if (!fs.existsSync(tdir)) fs.mkdirSync(tdir, { recursive: true });
        const warmSrc = path.join(tdir, '_warm.bmp');
        fs.writeFileSync(warmSrc, tinyBmpBuffer());
        const outs = [];
        Promise.all(Array.from({ length: pool.size }, () => {
          const out = warmSrc + '.' + Math.random().toString(36).slice(2) + '.jpg';
          outs.push(out);
          return pool.decode(warmSrc, out);
        })).then(() => {
          try { fs.unlinkSync(warmSrc); } catch {}
          for (const o of outs) { try { fs.unlinkSync(o); } catch {} }
        }).catch(() => {});
      }
    } catch {}
  }, 700);
  // ★ HTTP 监听失败必须退出：进程活着但端口不通的"半活"状态比死进程更糟——
  //   死进程能被计划任务/重启脚本拉起，半活僵尸会让服务永远隐身（重启后"再也进不去"）
  http.createServer(handleRequest)
    .on('error', e => {
      sysLog('HTTP ' + cfg.ports.http + ' error: ' + (e.code || e.message) + ' -> exit');
      process.exit(1);
    })
    .listen(cfg.ports.http, bindHost, () => sysLog('HTTP  http://' + displayHost + ':' + cfg.ports.http + (cfg.lan_mode ? ' (LAN mode, bound to 0.0.0.0)' : '')));

  if (cfg.ports && cfg.ports.https && Number(cfg.ports.https) > 0 && fs.existsSync(PFX_PATH)) {
    try {
      const pfx = fs.readFileSync(PFX_PATH);
      https.createServer({ pfx, passphrase: PFX_PASS }, handleRequest)
        .on('error', e => sysLog('HTTPS ' + cfg.ports.https + ' error: ' + (e.code || e.message)))
        .listen(cfg.ports.https, bindHost, () => sysLog('HTTPS https://' + displayHost + ':' + cfg.ports.https + (cfg.lan_mode ? ' (LAN mode, bound to 0.0.0.0)' : '')));
    } catch (e) {
      sysLog('HTTPS disabled: ' + e.message);
    }
  }
  setTimeout(() => cleanupCache(false).catch(() => {}), 5000);
  // 后台扫描建索引库：
  // 1) 启动时若有收藏项目 → 只扫收藏夹目录（不扫全盘），且在空闲时每 60 分钟强制重扫一次收藏夹目录；
  //    若无收藏项目 → 触发全盘扫描。
  // 2) 停止机制不变：页面进入任一非盘符/非根主机目录即调用 stopGlobalScan() 立即中止。
  recoverDirtyDirs();   // 2026-12-15：启动恢复——崩溃窗口内未 flush 的写先失效兜底
  setTimeout(() => { startInitialScan(cfg).catch(() => {}); }, 3000);
  setInterval(() => { scheduleIdleFavoritesScan().catch(() => {}); }, FAV_SCAN_INTERVAL_MS).unref();
  // 临时文件兜底清扫（#11/#12）：启动后延时首扫，此后每 6h
  setTimeout(() => { try { sweepStaleTemp(); } catch (_) {} }, 7000);
  setInterval(() => { try { sweepStaleTemp(); } catch (_) {} }, 6 * 3600000).unref();
  // 自更新静默检查：启动 30s 后 + 每 4h（可通过 config.json 的 updateCheck:false 关闭）
  if (cfg.updateCheck !== false) startUpdateCheckLoop();
}

const FAV_SCAN_INTERVAL_MS = 60 * 60 * 1000;   // 空闲时收藏夹目录重扫周期：60 分钟
const IDLE_QUIET_MS        = 30 * 1000;        // 距最后一次 HTTP 请求满 30 秒视为空闲
const IDLE_RECHECK_MS      = 60 * 1000;        // 60 分钟定时点撞上忙碌时的重试间隔：1 分钟
let _activeReqs = 0;
let _lastReqAt = 0;

function isSystemIdle() {
  if (_activeReqs > 0) return false;
  if (_jobs.size > 0) {
    for (const j of _jobs.values()) {
      if (j.state === 'queued' || j.state === 'running') return false;
    }
  }
  return (Date.now() - _lastReqAt) >= IDLE_QUIET_MS;
}

function handleRequest(req, res) {
  _activeReqs++;
  _lastReqAt = Date.now();
  const finish = () => { _activeReqs = Math.max(0, _activeReqs - 1); _lastReqAt = Date.now(); };
  let ret;
  try {
    ret = _handleRequestImpl(req, res);
  } catch (e) {
    finish();
    throw e;
  }
  if (ret && typeof ret.then === 'function') {
    return ret.then(
      (v) => { finish(); return v; },
      (e) => { finish(); throw e; }
    );
  }
  finish();
  return ret;
}

function _handleRequestImpl(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (req.headers.origin && requestOriginAllowed(req)) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers',
    'Content-Type, X-Requested-With, X-Auth-Token, Access-Control-Request-Private-Network');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '600');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  let parsed;
  try { parsed = urlLib.parse(req.url, true); }
  catch (e) { return sendJson(res, 400, { ok: false, error: 'bad url' }); }

  const p = parsed.pathname, q = parsed.query || {};
  const cfg = loadConfig();

  if (p === '/ping' || p === '/open' || p === '/exists' || p === '/reveal' ||
      p === '/open-folder' || p === '/cache/clear') {
    if (!isAllowedHostHeader(req.headers.host)) {
      return sendJson(res, 403, { ok: false, error: 'invalid host header' });
    }
    const secLegacy = cfg.security || {};
    if (secLegacy.requireLocalOrigin !== false && !requestOriginAllowed(req)) {
      return sendJson(res, 403, { ok: false, error: 'origin not allowed' });
    }
  }

  if (p === '/ping') {
    getWin32Finder();
    return sendJson(res, 200, {
      ok: true, service: APP_NAME, name: APP_NAME, version: SERVICE_VER, pid: process.pid,
      isLocal: isLocalRequest(req),
      remoteIp: normalizeIp(req.socket && req.socket.remoteAddress),
      host: String((req.headers && req.headers.host) || ''),
      localPort: (req.socket && req.socket.localPort) || 0,
      ports: cfg.ports,
      sources: Object.keys(cfg.sources),
      mode: cfg.mode,
      updateCheck: cfg.updateCheck !== false,
      allowAllExtensions: cfg.allowedExtensions.length === 0,
      allowedExtensions: cfg.allowedExtensions
    });
  }

  if (p === '/open' || p === '/exists' || p === '/reveal' || p === '/open-folder') {
    return handleFileOp(p, q, res, cfg).catch(err => {
      sendJson(res, err && err.status || 500, { ok: false, error: String(err && err.message || err) });
    });
  }

      if (p === '/cache/clear') {
    cleanupCache(true).then(() => sendJson(res, 200, { ok: true }))
      .catch(e => sendJson(res, 500, { ok: false, error: String(e) }));
    return;
  }

      if (p === '/' || p === '/index.html' || p === '/ui') {
        return serveUI(res);
      }

      if (p.startsWith('/api/')) {
        return handleApi(req, res, p, q, cfg);
      }

      sendJson(res, 404, { ok: false, error: 'not found' });
}

// ============ UI 页面加载（index.html 独立文件，带 mtime 缓存） ============
// 查找顺序：优先 INSTALL_DIR，其次 exe 同目录，最后开发期脚本目录（编译产物不烘焙构建机绝对路径）
const IS_COMPILED_EXE = typeof __IS_COMPILED_EXE__ !== 'undefined' ? !!__IS_COMPILED_EXE__ : false;
const DEV_SCRIPT_DIR = (!IS_COMPILED_EXE && typeof __dirname !== 'undefined') ? __dirname : '';
function findUIDirCandidates() {
  const list = [
    path.join(path.dirname(process.execPath), 'index.html') // exe 自身旁边
  ];
  if (DEV_SCRIPT_DIR) list.push(path.join(DEV_SCRIPT_DIR, 'index.html')); // 脚本旁（仅开发模式）
  list.push(path.join(process.cwd(), 'index.html'));       // 当前目录兜底
  return list;
}
function findUIFile() {
  const candidates = [
    path.join(INSTALL_DIR, 'index.html'), // 优先部署目录
    ...findUIDirCandidates()
  ];
  for (const f of candidates) {
    try {
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
    } catch {}
  }
  return null;
}

// ★ 部署资源：install() 时自动释放 index.html 到 INSTALL_DIR（用户可自行修改）
const UI_HTML_DEPLOY = __EMBEDDED_UI_HTML__;

// ★ 第三方开源许可全文（嵌入 exe，--licenses 可随时查看）
const THIRD_PARTY_NOTICES = __EMBEDDED_NOTICES__;
const UNINSTALL_EXE_B64 = __EMBEDDED_UNINSTALL_EXE__;   // uninstall.exe（base64）；build.ts 注入，install() 落盘供用户一键卸载
const UIHOST_B64 = __EMBEDDED_UIHOST__;   // 原生 UI 辅助 uihost.exe（base64）；build.ts 注入，语言窗/进度窗/提示框秒开

// ★ Ghostscript 最小集 ZIP（base64，构建期注入）：首次渲染 EPS 时解包到 INSTALL_DIR\gs\
const EMBEDDED_GS_ZIP_B64 = __EMBEDDED_GS_ZIP_B64__;

let _uiCache = null, _uiMtime = 0, _uiPath = null;
function loadUI() {
  const f = findUIFile();
  if (!f) return null;
  try {
    const st = fs.statSync(f);
    if (_uiCache !== null && _uiPath === f && st.mtimeMs === _uiMtime) return _uiCache;
    _uiCache = fs.readFileSync(f, 'utf8');
    _uiMtime = st.mtimeMs;
    _uiPath = f;
    return _uiCache;
  } catch (e) {
    return _uiCache;
  }
}

function serveUI(res) {
  const body = loadUI();
  if (body == null) {
    return sendJson(res, 500, {
      ok: false,
      error: 'index.html not found (deployed at ' + INSTALL_DIR + '\\index.html)'
    });
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

// ============ 文件管理器 API ============
async function handleApi(req, res, p, q, cfg) {
  if (!isAllowedHostHeader(req.headers.host)) {
    return sendJson(res, 403, { ok: false, error: 'invalid host header' });
  }
  const sec = cfg.security || {};
  if (sec.requireLocalOrigin !== false && !requestOriginAllowed(req)) {
    return sendJson(res, 403, { ok: false, error: 'origin not allowed' });
  }
  if (sec.authToken && req.headers['x-auth-token'] !== sec.authToken) {
    return sendJson(res, 401, { ok: false, error: 'unauthorized' });
  }

  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p === '/api/roots')  return listRoots(res, cfg);
      if (p === '/api/drives') return listDrives(res, q.refresh === '1' || q.refresh === 'true');
      if (p === '/api/desktop') return await desktopInfo(res, cfg);
      if (p === '/api/ls')     return await listDir(req, res, q, cfg);
      if (p === '/api/newfile-types') return await newfileTypesOp(res);
      if (p === '/api/favorites') return await favoritesListOp(res);
      if (p === '/api/search')  return await searchOp(req, res, q, cfg);
      if (p === '/api/file-index') return await fileIndexQueryOp(req, res, q, cfg);
      if (p === '/api/recycle') return await recycleListOp(res);
      if (p === '/api/stat')   return await statPath(res, q, cfg);
      if (p === '/api/raw')    return await streamFile(req, res, q, cfg);
      if (p === '/api/read')   return await readTextFile(res, q, cfg);
      if (p === '/api/office-preview') return await officePreview(res, q, cfg);
      if (p === '/api/thumb') return await thumbFile(req, res, q, cfg);
      if (p === '/api/shortcut-info') return await shortcutInfoOp(res, q, cfg);
      if (p === '/api/archive-list') return await archiveList(res, q, cfg);
      if (p === '/api/archive-extract') return await archiveExtract(req, res, q, cfg);
      if (p === '/api/jobs') {
        // 任务列表（轻量任务面板刷新恢复用）：?active=1 只看活跃
        let list = [..._jobs.values()].map(jobPublic);
        if (String(q.active || '') === '1') list = list.filter(x => x.state === 'queued' || x.state === 'running');
        list.sort((a, b) => b.createdAt - a.createdAt);
        return sendJson(res, 200, { ok: true, jobs: list });
      }
      if (p === '/api/update-check') return updateCheckOp(req, res);
      return sendJson(res, 404, { ok: false, error: 'not found' });
    }

    if (req.method === 'POST') {
      if (p === '/api/upload') return await uploadOp(req, res, q, cfg);
      if (p === '/api/service-restart') return serviceRestartOp(res);
      // /api/write 放宽到 50MB（前端文本编辑器保存大文件，#21）；其余保持 10MB
      const body = await readBody(req, p === '/api/write' ? 50 * 1024 * 1024 : 10 * 1024 * 1024);
      const data = body ? JSON.parse(body) : {};
      if (p === '/api/mkdir')  return await mkdirOp(res, data, cfg);
      if (p === '/api/mkfile') return await mkfileOp(res, data, cfg);
      if (p === '/api/stat-batch') return await statBatchOp(req, res, data, cfg);
      if (p === '/api/favorites') return await favoritesAddOp(res, data, cfg);
      if (p === '/api/unfavorite') return await unfavoriteOp(res, data);
      if (p === '/api/rename') return await renameOp(res, data, cfg);
      if (p === '/api/rm')     return await rmOp(res, data, cfg);
      if (p === '/api/extract-all')       return await extractAllOp(res, data, cfg);
      if (p === '/api/props')             return await propsOp(res, data, cfg);
      if (p === '/api/zip-create')        return await zipCreateOp(res, data, cfg);
      if (p === '/api/recycle-restore')   return await recycleRestoreOp(res, data, cfg);
      if (p === '/api/recycle-restore-all') return await recycleRestoreAllOp(res, cfg);
      if (p === '/api/recycle-purge')     return await recyclePurgeOp(res, data, cfg);
      if (p === '/api/recycle-empty')     return await recycleEmptyOp(res, data, cfg);
      if (p === '/api/jobs/query')  { const j = _jobs.get(data.id); return sendJson(res, j ? 200 : 404, j ? { ok: true, job: jobPublic(j) } : { ok: false, error: 'job not found' }); }
      if (p === '/api/jobs/cancel') { const ok = jobCancel(data.id); return sendJson(res, ok ? 200 : 404, { ok }); }
      if (p === '/api/mv')     return await mvOp(res, data, cfg);
      if (p === '/api/cp')     return await cpOp(res, data, cfg);
      if (p === '/api/write')  return await writeFileOp(res, data, cfg);
      if (p === '/api/open')   return await openOp(res, data, cfg);
      if (p === '/api/share-copy') return await shareCopyOp(req, res, data, cfg);
      if (p === '/api/update-download') return await updateDownloadOp(req, res);
      if (p === '/api/update-install')  return updateInstallOp(req, res);
      if (p === '/api/update-skip')     return updateSkipOp(req, res, data);
      return sendJson(res, 404, { ok: false, error: 'not found' });
    }

    sendJson(res, 405, { ok: false, error: 'method not allowed' });
  } catch (e) {
    if (!res.headersSent) sendJson(res, e && e.status || 400, { ok: false, error: String(e.message || e) });
    else { try { res.end(); } catch (_) {} }
  }
}

// —— 作业队列（2026-12-15 性能改造）：重操作（复制/移动/真删/清空/解压）立即受理返回
// 202+jobId，后台状态机 queued→running→completed/failed/cancelled/partial；
// 查询 POST /api/jobs/query {id}，取消 POST /api/jobs/cancel {id}；idempotencyKey 幂等防重试
// 重复执行；背压排队上限 100 拒绝超额；执行前 realpath 复核（TOCTOU 防护）；审计记 jobId。
const _jobs = new Map();       // jobId -> job
const _idemKeys = new Map();   // idempotencyKey -> jobId
const JOB_QUEUE_MAX = 100;
let _jobSeq = 0;
function createJob(type, idempotencyKey) {
  if (idempotencyKey && _idemKeys.has(idempotencyKey)) return _jobs.get(_idemKeys.get(idempotencyKey));
  // 背压只数活跃任务（终态保留期不算），防终态占满队列误拒新任务
  let active = 0;
  for (const j of _jobs.values()) if (j.state === 'queued' || j.state === 'running') active++;
  if (active >= JOB_QUEUE_MAX) { const e = new Error('job queue full (max ' + JOB_QUEUE_MAX + ')'); e.status = 429; throw e; }
  const id = 'job_' + (++_jobSeq) + '_' + Date.now().toString(36);
  const job = { id, type, state: 'queued', progress: 0, failList: [], createdAt: Date.now(), idempotencyKey: idempotencyKey || null, abortSig: { cancelled: false }, done: null };
  _jobs.set(id, job);
  if (idempotencyKey) _idemKeys.set(idempotencyKey, id);
  job.done = new Promise(r => { job._resolve = r; });
  return job;
}
function jobPublic(j) {
  return { id: j.id, type: j.type, state: j.state, progress: j.progress, failList: j.failList, createdAt: j.createdAt };
}
function jobCancel(id) {
  const j = _jobs.get(id);
  if (!j) return false;
  j.abortSig.cancelled = true;
  if (j.state === 'queued') { j.state = 'cancelled'; j._resolve && j._resolve(); }
  return true;
}
async function jobRun(job, fn) {
  job.state = 'running';
  try {
    await fn(job);
    job.state = job.failList.length ? 'partial' : 'completed';
    job.progress = 1;
  } catch (e) {
    if (e && e.status === 499) job.state = 'cancelled';
    else { job.state = 'failed'; job.failList.push({ error: String(e && e.message || e) }); }
  }
  sysLog('job ' + job.id + ' [' + job.type + '] -> ' + job.state + (job.failList.length ? ' fails=' + job.failList.length : ''));
  // 终态保留 10 分钟供查询/幂等重放，到点再清（立即清会让调用方查不到终态，2026-12-15 冒烟修正）
  setTimeout(() => { _jobs.delete(job.id); if (job.idempotencyKey) _idemKeys.delete(job.idempotencyKey); }, 10 * 60 * 1000);
  job._resolve && job._resolve();
}
// 安全双阶段：入队时 resolveAllowedPath 已校验；执行前 realpath 复核防入队后路径被替换（TOCTOU）。
// 目标可尚不存在（复制/移动新建）：沿父链找最深已存在祖先做 realpath 复核，尾段拼回（2026-12-15）。
function jobSafePath(p, cfg) {
  const norm = normalizeAbs(p);
  let probe = norm, tail = '';
  for (;;) {
    try {
      const real = normalizeAbs(fs.realpathSync.native(probe));
      assertRealpathAllowed(real, cfg);
      return tail ? path.win32.join(real, tail) : real;
    } catch (e) {
      if (e && e.status === 403) throw e;   // 复核拒绝不降级
      const parent = path.win32.dirname(probe);
      if (parent === probe || !parent) throw e;
      tail = tail ? path.win32.join(path.win32.basename(probe), tail) : path.win32.basename(probe);
      probe = parent;
    }
  }
}

// —— 分级默认（2026-12-15 拍板）：小操作同步、重操作按规模阈值服务端强制异步，不依赖调用者自觉；
// async:true 任何操作强制异步；async:false 仅小操作允许强制同步，超阈值强制转异步并带 note
//（拒绝把超时风险放回 HTTP 线程）。异步响应 202+jobId+Location+Retry-After，同步 200 直接结果。
const ASYNC_FILE_THRESHOLD = 50;   // 小操作上限：文件数 ≤50 的目录视为小目录（早停计数）
function quickCount(root, cap) {
  cap = cap || ASYNC_FILE_THRESHOLD;
  let n = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of ents) {
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) stack.push(path.win32.join(dir, ent.name));
      else if (++n > cap) return n;
    }
  }
  return n;
}
function isCrossVolume(a, b) {
  return path.win32.parse(a).root.toLowerCase() !== path.win32.parse(b).root.toLowerCase();
}
function decideAsync(opts) {
  if (opts.data && opts.data.async === true) return { useAsync: true, note: null };
  if (opts.data && opts.data.async === false) {
    if (opts.heavy) return { useAsync: true, note: 'too large for sync; executed async' };
    return { useAsync: false, note: null };
  }
  return { useAsync: !!(opts.heavy || opts.defaultAsync), note: null };
}
// 202 契约响应：jobId + Location（查询端点）+ Retry-After（轮询建议）；extra 附加业务字段（如计划项数 count）
function sendJob(res, job, note, extra) {
  const body = JSON.stringify(Object.assign({ ok: true, jobId: job.id, note: note || undefined }, extra || {}));
  res.writeHead(202, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Location': '/api/jobs/' + job.id,
    'Retry-After': '1'
  });
  res.end(body);
}
// 真删进行中的回收站条目：还原/还原全部须避开（删除中被还原的竞态，2026-12-15）
const _purgingBinPaths = new Set();

// ---------- 辅助 ----------
function readBody(req, limit = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// 绝对路径归一。UNC（\\host[\...]）必须手工归一：
// path.win32.normalize 会把只有主机名的 \\host 错误吞成 \host，导致共享盘主机根入口
// 过不了绝对路径校验（打不开）；两级以上 \\host\share 不受影响（2026-11-13 修）
function normalizeAbs(s) {
  const m = s.match(/^[\\/]{2}(.*)$/);
  if (m) {
    const parts = m[1].split(/[\\/]+/).filter(Boolean);
    if (!parts.length) throw new Error('invalid path');
    // \\.\ 设备命名空间与 \\?\ 前缀一律拒绝（2026-11-19 安全审查 F1）：
    // 它们可绕开 roots/deniedPaths 的字符串比对，\\.\PhysicalDrive0 等裸设备可被直写
    if (parts[0] === '.' || parts[0] === '?') throw new Error('invalid path');
    let tail = parts.slice(1).join('\\');
    if (tail) {
      tail = path.win32.normalize(tail).replace(/[\\/]+$/, '');
      if (tail === '.' || tail === '') tail = '';
      else if (tail === '..' || tail.startsWith('..\\')) throw new Error('invalid path');
    }
    return '\\\\' + parts[0] + (tail ? '\\' + tail : '');
  }
  return path.win32.normalize(s);
}

// UNC 主机根（\\host，无共享段）
function isBareHost(p) {
  return /^\\\\[^\\]+$/.test(p);
}

// UNC 网络位置根（\\host 或 \\host\share，无更深路径）：服务器根/共享根整体作为
// 目标时是"网络位置"，stat 不可靠，按管理器导航语义处理
function isNetRoot(p) {
  return /^\\\\[^\\]+(\\[^\\]+)?$/.test(p);
}

// 控制台输出解码：net view 等系统命令按 OEM 代码页输出（中文 Windows = GBK），
// 直接当 UTF-8 解码会乱码（2026-11-13 修：共享名乱码导致子目录打不开）
function oemLabel() {
  try {
    const { dlopen, FFIType } = require('bun:ffi');
    const k32 = dlopen('kernel32.dll', { GetOEMCP: { returns: FFIType.u32, args: [] } });
    const cp = k32.symbols.GetOEMCP();
    const map = {
      936: 'gbk', 950: 'big5', 932: 'shift_jis', 949: 'euc-kr',
      1252: 'windows-1252', 437: 'windows-1252', 850: 'windows-1252', 65001: 'utf-8'
    };
    return map[cp] || 'gbk';
  } catch (e) {
    return 'gbk';
  }
}

function decodeConsole(buf) {
  // 纯 ASCII 直接解；非 ASCII 按 OEM 代码页解（GBK/Big5/Shift_JIS 均与 ASCII 兼容）
  let ascii = true;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] >= 0x80) { ascii = false; break; }
  }
  if (ascii) return buf.toString('latin1');
  try { return new TextDecoder(oemLabel()).decode(buf); }
  catch (e) { return new TextDecoder('gbk').decode(buf); }
}

// 列出 UNC 主机上的可见共享（net view = Windows 共享枚举；隐藏共享 $ 不列出）
async function listShares(hostPath) {
  let stdout = '';
  let killed = false;
  let failed = false;
  try {
    const proc = Bun.spawn(['net', 'view', hostPath], { windowsHide: true, stdout: 'pipe', stderr: 'pipe' });
    const killTimer = setTimeout(() => { killed = true; try { proc.kill(); } catch {} }, 8000);
    stdout = decodeConsole(Buffer.from(await new Response(proc.stdout).arrayBuffer()));
    // net view 的错误文案（系统错误 53 等）走 stderr——漏读会把"不可达"吞成静默空列表
    // （2026-11-18 修：双击网络位置无反应的另一半真相）
    try { stdout += '\n' + decodeConsole(Buffer.from(await new Response(proc.stderr).arrayBuffer())); } catch {}
    await proc.exited;
    clearTimeout(killTimer);
  } catch (e) {
    failed = true;
  }
  const lines = String(stdout).split(/\r?\n/);
  const dash = lines.findIndex((l) => /^\s*-{3,}\s*$/.test(l));
  const shares = [];
  if (dash >= 0) {
    for (let i = dash + 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t) continue;
      if (/^(命令|The command|发生系统错误|System error)/.test(t)) break;
      const m = t.match(/^(\S+)/);
      if (m) shares.push(m[1]);
    }
    return shares;
  }
  // 无表体：空列表原样返回；超时/系统错误报出来
  const joined = lines.join(' ').trim();
  if (failed || killed || /发生系统错误|System error|找不到网络路径|network path/i.test(joined)) {
    throw new Error('无法列出主机共享: ' + joined.slice(0, 120));
  }
  return shares;
}

// —— 路径黑名单（防篡改）：命中即拒绝 ——
// realPath：批量列表场景传入已解析的真实路径（调用方缓存父目录真实路径、拼接条目名），
// 免逐条目 realpathSync 系统调用（万级目录曾因此每条 0.12ms，2026-11-15 修）；
// 不传则回退 realpathSync（junction/符号链接指向黑名单目录时同样拒绝）
function isDenied(absNorm, cfg, realPath) {
  const list = cfg.deniedPaths || [];
  if (!list.length) return false;
  const nkey = (p) => path.win32.normalize(String(p)).replace(/[\\\/]+$/, '').toLowerCase();
  const nl = nkey(absNorm);
  for (const d of list) {
    if (d && (nl === d || nl.startsWith(d + '\\'))) return true;
  }
  // 真实路径兜底：junction/符号链接指向黑名单目录时同样拒绝
  try {
    const rl = realPath ? nkey(realPath) : nkey(fs.realpathSync(absNorm));
    for (const d of list) {
      if (d && (rl === d || rl.startsWith(d + '\\'))) return true;
    }
  } catch (_) {}
  return false;
}

// —— 回收站例外（只读）：回收站子树仅供"读"类接口直读（预览/下载/文本/Office/压缩包条目），
//    写入/删除/列目录/搜索仍受黑名单拒绝，保持"不可篡改/不可浏览"语义 ——
function isRecycleChild(absNorm) {
  try {
    const nkey = (p) => path.win32.normalize(String(p)).replace(/[\\\/]+$/, '').toLowerCase();
    const base = nkey(fs.realpathSync(RECYCLE_DIR));
    const rl = nkey(fs.realpathSync(absNorm));
    return rl === base || rl.startsWith(base + '\\');
  } catch (_) { return false; }
}

// —— 坏网络路径快速失败缓存：不可达 UNC 主机首次慢失败（SMB 超时 20s+）后，
//    5 分钟内对该主机的新请求直接快速拒绝，不反复踩网络超时把 fs 线程池堵死
//    （2026-11-16 服务端"塞车"修复，源自 2026-11-15 卡顿三刀验证版） ——
const _badHost = new Map();
function checkBadHost(norm) {
  if (!String(norm).startsWith('\\\\')) return;
  const host = String(norm).slice(2).split('\\')[0].toLowerCase();
  const until = _badHost.get(host);
  if (until) {
    if (Date.now() < until) {
      const e = new Error('network path temporarily unreachable');
      e.status = 400;
      throw e;
    }
    _badHost.delete(host);
  }
}
function markBadHost(absNorm) {
  if (!String(absNorm).startsWith('\\\\')) return;
  const host = String(absNorm).slice(2).split('\\')[0].toLowerCase();
  _badHost.set(host, Date.now() + 300000);
}

// —— 网络盘形态等价（2026-11-18）：映射盘符（Z:）↔ UNC（\\server\share）双向换算 —— //
// SMB 快捷方式目标与 roots 常以不同形态记录同一共享（一边映射盘、一边 UNC），
// 跨形态匹配不上会把真实存在的目标误报"找不到来源"；按当前会话磁盘映射换算形态重试。
// 映射查询缓存 15s（仅在失配兜底路径触发，spawnSync 百 ms 级可接受）。
let _driveMap = { at: 0, list: [] };
function getDriveMappingsSync() {
  if (Date.now() - _driveMap.at < 15000) return _driveMap.list;
  const list = [];
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-SmbMapping | ForEach-Object { Write-Output ($_.LocalPath + '|' + $_.RemotePath) }"],
      { encoding: 'utf8', windowsHide: true, creationFlags: PS_CREATION_FLAGS, timeout: 15000 });
    const out = String(r.stdout || '');
    for (const line of out.split(/\r?\n/)) {
      const i = line.indexOf('|');
      if (i <= 0) continue;
      const local = line.slice(0, i).trim().replace(/[\\\/]+$/, '').toLowerCase();
      const remote = line.slice(i + 1).trim().replace(/[\\\/]+$/, '').toLowerCase();
      if (/^[a-z]:$/.test(local) && remote.startsWith('\\\\')) list.push({ local, remote });
    }
  } catch {}
  _driveMap = { at: Date.now(), list };
  return list;
}

// 路径的等价形态列表（自身形态除外）：盘符形态 ↔ UNC 形态
function mapPathForms(p, maps) {
  const s = String(p || '');
  const out = [];
  const m = s.match(/^([a-zA-Z]):(.*)$/);
  if (m) {
    const hit = maps.find(x => x.local === (m[1] + ':').toLowerCase());
    if (hit) out.push(hit.remote + m[2]);
    return out;
  }
  const nl = s.toLowerCase();
  for (const x of maps) {
    if (nl === x.remote) out.push(x.local);
    else if (nl.startsWith(x.remote + '\\')) out.push(x.local + s.slice(x.remote.length));
  }
  return out;
}

// DOS 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9，含 CON.txt 形态）：Win32 会把它们
// 映射到设备而非文件（NUL 吞写入、COM1 开串口），路径闸与命名校验一律拒绝（2026-11-19 安全审查 F6）
const DOS_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
function isDosDeviceName(name) {
  return DOS_DEVICE_RE.test(String(name || '').replace(/[. ]+$/, ''));
}

function resolveAllowedPath(pathStr, cfg, opts) {
  const s = String(pathStr || '');
  if (!s) throw new Error('path required');
  if (/[\x00-\x1f]/.test(s)) throw new Error('invalid characters');
  let norm;
  try { norm = normalizeAbs(s); }
  catch (e) { throw new Error('invalid path'); }
  if (!norm.startsWith('\\\\') && !/^[A-Za-z]:\\/.test(norm)) {
    throw new Error('must be absolute path');
  }
  if (isDosDeviceName(path.win32.basename(norm))) {
    const e = new Error('forbidden path: reserved device name');
    e.status = 400;
    throw e;
  }
  checkBadHost(norm);   // 坏 UNC 主机 5 分钟内快速拒绝（2026-11-16）
  if (isDenied(norm, cfg) && !(opts && opts.trashRead && isRecycleChild(norm))) {
    const e = new Error('path is denied by blacklist');
    e.status = 403;
    throw e;
  }
  for (const name of Object.keys(cfg.sources)) {
    const src = cfg.sources[name];
    if (!src || (src.type && src.type !== 'local')) continue;
    if (matchAnyRoot(norm, src.roots)) { noteNetHost(norm); return norm; }
  }
  // —— 形态/短名兜底（2026-11-18）：网络盘快捷方式目标与 roots 常为同一共享的不同形态
  //    （映射盘 vs UNC）或 8.3 短名——换算形态 + realpath 解短名后重试，仍不匹配才拒绝 ——
  for (const alt of mapPathForms(norm, getDriveMappingsSync())) {
    for (const name of Object.keys(cfg.sources)) {
      const src = cfg.sources[name];
      if (!src || (src.type && src.type !== 'local')) continue;
      if (matchAnyRoot(alt, src.roots)) { noteNetHost(alt); return alt; }
    }
  }
  try {
    const real = normalizeAbs(fs.realpathSync.native(norm));
    if (real.toLowerCase() !== norm.toLowerCase()) {
      for (const name of Object.keys(cfg.sources)) {
        const src = cfg.sources[name];
        if (!src || (src.type && src.type !== 'local')) continue;
        if (matchAnyRoot(real, src.roots)) { noteNetHost(real); return real; }
      }
    }
  } catch {}
  const rootPeek = [];
  for (const name of Object.keys(cfg.sources)) {
    const src = cfg.sources[name];
    if (src && (!src.type || src.type === 'local')) for (const r of (src.roots || [])) rootPeek.push(r);
  }
  throw new Error('path not in any configured source: ' + norm
    + ' [roots: ' + rootPeek.slice(0, 3).join(' | ') + ']');
}

function listRoots(res, cfg) {
  const roots = [];
  const seen = new Set();
  for (const [name, src] of Object.entries(cfg.sources)) {
    if (!src || (src.type && src.type !== 'local')) continue;
    for (const r of (src.roots || [])) {
      if (!r) continue;
      if (r === '*' || r === '**') {
        if (!seen.has('*')) { seen.add('*'); roots.push({ source: name, path: '*', display: '所有位置' }); }
        continue;
      }
      let expanded = null;
      if (!/[?*]/.test(r)) {
        expanded = r.replace(/[\\\/]$/, '');
      } else if (/[\\\/]\*+$/.test(r)) {
        expanded = r.replace(/[\\\/]\*+$/, '');
      }
      if (!expanded) continue;
      if (isDenied(expanded, cfg)) continue;
      const key = name + '|' + expanded.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      roots.push({
        source: name,
        path: expanded,
        display: path.win32.basename(expanded) || expanded
      });
    }
  }
  sendJson(res, 200, { ok: true, roots });
}

function listDrives(res, forceRefresh) {
  const drives = [];
  for (let c = 65; c <= 90; c++) {
    const d = String.fromCharCode(c) + ':\\';
    try { fs.accessSync(d); drives.push(d); } catch {}
  }
  listNetShares(!!forceRefresh).then(net => sendJson(res, 200, { ok: true, drives, net }))
    .catch(() => sendJson(res, 200, { ok: true, drives, net: [] }));
}

// —— 网络共享盘：映射网络驱动器 + 连接过的 UNC 共享（用户机器上的远程共享） ——
let netCache = null, netCacheAt = 0;
// 零 PowerShell 枚举（2026-11-20 网络盘符消失根因修复）：
//   此前枚举走 PowerShell（冷启动秒级 + PS 损坏环境不可用），15s 被强杀后空结果写缓存，
//   首页网络条目消失 10 分钟——同一台机器换版本"时好时坏"的真正根因（与版本 diff 无关，
//   取决于服务启动那一刻 PS 枚举的成败）。现改走 reg.exe / net.exe（系统自带、毫秒级、
//   无冷启动无 JIT、不依赖 .NET），PS 冷启动/繁忙/损坏均不可再影响枚举。三源并集：
//   ① HKCU/HKU 用户 Network 键（映射盘符 letter+path）② MountPoints2（连过的 UNC）
//   ③ net use（现役映射，含非持久映射）。各源独立 8s 超时；空结果不得覆盖非空缓存
//   （一次超时/被杀 ≠ 网络盘消失），失败 2 分钟后自动重试；首查不阻塞首页（SWR 旧值先顶）。
async function runTool(args, timeoutMs) {
  // 返回解码后 stdout；超时强杀/进程失败/非零退出 = null（该源失败，不等于"确实没有条目"）
  try {
    const proc = Bun.spawn(args, { windowsHide: true, stdout: 'pipe', stderr: 'ignore' });
    let killed = false;
    const killTimer = setTimeout(() => { killed = true; try { proc.kill(); } catch {} }, timeoutMs);
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;
    clearTimeout(killTimer);
    return killed || code !== 0 ? null : out;
  } catch (e) { return null; }
}
function parseRegNetwork(text) {
  // reg query <Network 键> /s /v RemotePath：KEY 行 + "    RemotePath    REG_SZ    \\host\share"
  const out = [];
  let key = '';
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (/^HKEY_/i.test(t)) { key = t; continue; }
    const m = line.match(/^\s*RemotePath\s+REG_\w+\s+(.+?)\s*$/i);
    if (m && m[1] && m[1].startsWith('\\\\')) {
      const letter = key.split('\\').pop();
      if (/^[A-Za-z]$/.test(letter)) out.push({ path: m[1], letter: letter + ':' });
    }
  }
  return out;
}
function parseRegMounts(text, prefix) {
  // reg query <MountPoints2 键>（一层子键）：##host#share / ##host → \\host[/share]；十六进制键名 → UTF-16 解码
  const out = [];
  const pre = String(prefix).toLowerCase();
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!/^HKEY_/i.test(t)) continue;
    const i = t.toLowerCase().indexOf(pre);
    if (i < 0) continue;
    let name = t.slice(i + pre.length);
    if (name.startsWith('\\')) name = name.slice(1);   // 剥 KEY\子键 的分隔反斜杠
    if (!name || name.includes('\\')) continue;   // 只取一层子键
    if (name.startsWith('###')) continue;
    let p = null;
    if (name.startsWith('##')) p = '\\\\' + name.slice(2).replace(/#/g, '\\');
    else if (/^[0-9a-fA-F]+$/.test(name) && name.length % 4 === 0) {
      try {
        const s = Buffer.from(name, 'hex').toString('utf16le');
        if (s.startsWith('\\\\')) p = s;
      } catch {}
    }
    if (p) out.push({ path: p, letter: null });
  }
  return out;
}
function parseNetUse(text) {
  // net use 行（多语言环境）："状态  X:  \\host\share  ..."，按 盘符+UNC 模式匹配，天然跳过表头/分隔线
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*\S+\s+([A-Za-z]:)\s+(\\\\\S+)/);
    if (m) out.push({ path: m[2], letter: m[1] });
  }
  return out;
}
function parseHkuSids(text) {
  if (text == null) return null;
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^HKEY_USERS\\(S-1-5-21[^\s_\\]+)$/i);
    if (m) out.push(m[1]);
  }
  return out;
}
function parseMruValues(text) {
  if (text == null) return null;
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/\sREG_(?:EXPAND_)?SZ\s+(\\\\[^\s]+)/i);
    if (m && m[1]) out.push({ path: m[1].trim(), letter: null, keepShare: true });
  }
  return out;
}
// 从 UNC 路径提取前两段共享根 \\host\share（保留原始大小写与共享名）；若仅 \\host 返回 null
function extractUncShare(p) {
  const s = String(p || '').trim().replace(/\//g, '\\');
  const m = s.match(/^\\\\([^\\]+)\\([^\\]+)/);
  if (!m) return null;
  const share = m[2];
  if (!share) return null;
  return { path: '\\\\' + m[1] + '\\' + share, host: m[1].toLowerCase(), share };
}
// 扫描 Windows「添加网络位置」（Network Shortcuts\*.target），覆盖当前用户及本机全部用户目录，
// 零 PowerShell、纯文件读取，解决仅通过"添加网络位置"连接的共享在服务身份下枚举不到的问题。
function scanNetworkShortcuts() {
  const out = [];
  const seenDirs = new Set();
  const dirs = [];
  try {
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Network Shortcuts'));
  } catch {}
  try {
    const usersRoot = process.env.SystemDrive ? path.join(process.env.SystemDrive + '\\', 'Users') : 'C:\\Users';
    if (fs.existsSync(usersRoot)) {
      for (const ent of fs.readdirSync(usersRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        dirs.push(path.join(usersRoot, ent.name, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Network Shortcuts'));
      }
    }
  } catch {}
  for (const d of dirs) {
    const dl = d.toLowerCase();
    if (seenDirs.has(dl)) continue;
    seenDirs.add(dl);
    try {
      if (!fs.existsSync(d)) continue;
      for (const f of fs.readdirSync(d)) {
        if (!/\.target$/i.test(f)) continue;
        try {
          const buf = fs.readFileSync(path.join(d, f));
          let txt = '';
          if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) txt = buf.slice(2).toString('utf16le');
          else if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
            const swapped = Buffer.from(buf.slice(2));
            for (let i = 0; i + 1 < swapped.length; i += 2) { const t = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = t; }
            txt = swapped.toString('utf16le');
          } else txt = buf.toString('utf8');
          const matches = txt.match(/\\\\[^\\\r\n\t]+\\[^\\\r\n\t]+/g) || [];
          for (const raw of matches) {
            const ex = extractUncShare(raw.trim());
            if (ex) out.push({ path: ex.path, letter: null, label: ex.share, keepShare: true });
          }
        } catch {}
      }
    } catch {}
  }
  return out;
}
// —— 应用已知主机与显式共享补源（2026-11-20，通用增强）：零 PowerShell，确定性 ——
// 仅靠注册表/net use 会漏掉"只通过本应用访问、从未映射盘符、从未用资源管理器浏览过"的共享主机/共享目录。
// 来源：配置 roots 的 UNC 主机/共享 + 收藏夹的 UNC 共享 + 服务实际解析过的 UNC 路径主机。
const _appNetHosts = new Map();
function noteNetHost(p) {
  const s = String(p || '');
  if (!s.startsWith('\\\\')) return;
  const host = s.slice(2).split('\\')[0].toLowerCase();
  if (host) _appNetHosts.set(host, Date.now());
}
function collectAppNetInfo() {
  const explicitShares = [];
  const explicitSeen = new Set();
  const hostEntries = [];
  const hostSeen = new Set();
  const addHost = (p) => {
    const s = String(p || '');
    if (!s.startsWith('\\\\')) return;
    const host = s.slice(2).split('\\')[0].toLowerCase();
    if (host && !hostSeen.has(host)) { hostSeen.add(host); hostEntries.push({ path: '\\\\' + host, letter: null }); }
  };
  const addUncPath = (p, isExplicit) => {
    const s = String(p || '').trim();
    if (!s.startsWith('\\\\')) return;
    addHost(s);
    if (isExplicit) {
      const ex = extractUncShare(s);
      if (ex) {
        const key = ex.path.toLowerCase();
        if (!explicitSeen.has(key)) {
          explicitSeen.add(key);
          explicitShares.push({ path: ex.path, letter: null, label: ex.share, explicit: true });
        }
      }
    }
  };
  for (const h of _appNetHosts.keys()) addHost('\\\\' + h);
  try {
    const cfg = loadConfig();
    for (const src of Object.values(cfg.sources || {})) {
      if (!src || (src.type && src.type !== 'local')) continue;
      for (const r of (src.roots || [])) addUncPath(r, true);
    }
    for (const f of loadFavorites()) addUncPath(typeof f === 'string' ? f : f && f.path, true);
  } catch {}
  return { explicitShares, hostEntries };
}
const _knownSharesByHost = new Map();
function rememberKnownShare(uncPath) {
  const ex = extractUncShare(uncPath);
  if (!ex) return;
  _appNetHosts.set(ex.host, Date.now());
  let set = _knownSharesByHost.get(ex.host);
  if (!set) { set = new Set(); _knownSharesByHost.set(ex.host, set); }
  set.add(ex.share);
}
function knownSharesForHost(hostPath) {
  const hp = String(hostPath || '').trim().replace(/[\\\/]+$/, '').toLowerCase();
  if (!hp.startsWith('\\\\')) return [];
  const hostKey = hp.slice(2);
  const out = [];
  const seen = new Set();
  const addShare = (sh) => {
    const s = String(sh || '').trim();
    if (s && !seen.has(s.toLowerCase())) { seen.add(s.toLowerCase()); out.push(s); }
  };
  const addFrom = (p) => {
    const ex = extractUncShare(p);
    if (ex && ('\\\\' + ex.host) === hp) addShare(ex.share);
  };
  try {
    const set = _knownSharesByHost.get(hostKey);
    if (set) for (const sh of set) addShare(sh);
    const { explicitShares } = collectAppNetInfo();
    for (const it of explicitShares) addFrom(it.path);
    if (Array.isArray(netCache)) {
      for (const it of netCache) addFrom(it && it.path);
    }
    for (const unc of getUserMappedUncShares()) addFrom(unc);
  } catch {}
  return out;
}
async function refreshNetShares() {
  const EX_CU = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer';
  const MP_CU = EX_CU + '\\MountPoints2';
  const MRU_CU = EX_CU + '\\Map Network Drive MRU';
  const sids = parseHkuSids(await runTool(['reg', 'query', 'HKU'], 8000));
  const jobs = [
    runTool(['reg', 'query', 'HKCU\\Network', '/s', '/v', 'RemotePath'], 8000)
      .then(t => t == null ? null : parseRegNetwork(t)),
    runTool(['reg', 'query', MP_CU], 8000)
      .then(t => t == null ? null : parseRegMounts(t, MP_CU)),
    runTool(['reg', 'query', MRU_CU], 8000)
      .then(t => t == null ? null : parseMruValues(t)),
    runTool(['net', 'use'], 8000)
      .then(t => t == null ? null : parseNetUse(t)),
    Promise.resolve(scanNetworkShortcuts()),
  ];
  for (const sid of (sids || [])) {
    const nk = 'HKEY_USERS\\' + sid + '\\Network';
    const mk = 'HKEY_USERS\\' + sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\MountPoints2';
    const mrk = 'HKEY_USERS\\' + sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Map Network Drive MRU';
    jobs.push(runTool(['reg', 'query', nk, '/s', '/v', 'RemotePath'], 8000)
      .then(t => t == null ? null : parseRegNetwork(t)));
    jobs.push(runTool(['reg', 'query', mk], 8000)
      .then(t => t == null ? null : parseRegMounts(t, mk)));
    jobs.push(runTool(['reg', 'query', mrk], 8000)
      .then(t => t == null ? null : parseMruValues(t)));
  }
  const parts = await Promise.all(jobs);
  const { explicitShares, hostEntries } = collectAppNetInfo();
  const sysArr = [].concat(...parts.filter(p => p != null));
  // —— 通用呈现规则（产品级，既定设计） ——
  // 「所有位置」中所有网络共享条目一律收敛为主机根 \\host，与 C:\ D:\ 同级呈现；
  // 映射盘符保留盘符作为入口，不在首页平铺各具体共享子目录；点进 \\host 时通过 knownSharesForHost 合并兜底。
  const toHostRoot = (p) => {
    const s = String(p);
    if (s.startsWith('\\\\')) {
      const host = s.slice(2).split('\\')[0];
      if (host) return '\\\\' + host;
    }
    return s;
  };
  const arr = [].concat(sysArr, hostEntries);
  const mapped = arr.filter(x => x && x.path && /^\\\\/.test(x.path))
    .map(x => ({ path: toHostRoot(x.path), letter: x.letter || null }));
  mapped.sort((a, b) => (b.letter ? 1 : 0) - (a.letter ? 1 : 0));
  const list = mapped.filter((x, i, a) => a.findIndex(y => y.path.toLowerCase() === x.path.toLowerCase()) === i);

  const cleanRun = sids != null && parts.every(p => p != null);
  if (list.length || cleanRun || !netCache) netCache = list;
  // 空结果仅缓存 15~30 秒（避免开机初期网络/共享尚未就绪把空列表死缓存 10 分钟）；有源失败 30 秒后重试
  if (list.length > 0) {
    netCacheAt = Date.now();
  } else if (cleanRun) {
    netCacheAt = Date.now() - 585000;
  } else {
    netCacheAt = Date.now() - 570000;
  }
  return netCache;
}
async function listNetShares(forceRefresh) {
  const now = Date.now();
  if (forceRefresh) return refreshNetShares();
  // 仅非空列表走 10 分钟缓存；空数组绝不锁死 10 分钟
  if (netCache && netCache.length > 0 && now - netCacheAt < 600000) return netCache;
  return refreshNetShares();
}

// —— 桌面集成（所有位置页的桌面模块）——
function getDesktopDir() {
  // 优先使用提权前透传的原用户桌面路径（兼容 UAC 提权切换管理员上下文），其次注册表 User Shell Folders\Desktop（兼容桌面重定向到 OneDrive 等场景），回退 %USERPROFILE%\Desktop
  try {
    if (process.env.FIN_DESKTOP_DIR && fs.existsSync(process.env.FIN_DESKTOP_DIR)) return process.env.FIN_DESKTOP_DIR;
  } catch (_) {}
  try {
    const q = spawnSync('reg', ['query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', 'Desktop'],
      { encoding: 'utf8', windowsHide: true });
    if (q.status === 0) {
      const m = String(q.stdout).match(/Desktop\s+REG_(?:EXPAND_)?SZ\s+(.+)/i);
      let p = m && m[1] ? m[1].trim() : '';
      if (p) {
        p = p.replace(/%([^%]+)%/g, (_, k) => process.env[k] || ('%' + k + '%'));
        if (fs.existsSync(p)) return p;
      }
    }
  } catch (_) {}
  const prof = process.env.FIN_USERPROFILE_DIR || process.env.USERPROFILE || os.homedir();
  return path.join(prof, 'Desktop');
}

async function desktopInfo(res, cfg) {
  const dir = getDesktopDir();
  // 受 roots 约束校验：受限配置下桌面不可见时，前端隐藏/降级显示桌面模块
  resolveAllowedPath(dir, cfg);
  const st = await fs.promises.stat(dir);
  if (!st.isDirectory()) throw new Error('desktop not found');
  const ents = await fs.promises.readdir(dir, { withFileTypes: true });
  const items = [];
  for (const ent of ents) {
    const full = path.win32.join(dir, ent.name);
    if (isDenied(full, cfg)) continue;
    let type = 'other', size = 0, mtime = 0;
    try {
      const s = await fs.promises.stat(full);
      type = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
      size = s.size;
      mtime = s.mtimeMs;
    } catch (_) {}
    items.push({
      name: ent.name, path: full, type: type, size: size, mtime: mtime,
      ext: path.win32.extname(ent.name).toLowerCase().slice(1)
    });
  }
  sendJson(res, 200, { ok: true, path: dir, items: items });
}

// ============ 文件元数据索引（SQLite，2026-11-17）============
// 服务启动即后台全局扫描建库（位置/文件名/类型/大小/修改时间）；
// 页面进入任一非盘符/非根主机目录 = 用户真实连接 → 全局扫描立即停止且永不再启（用户优先，
// 宁可库不完整也绝不抢用户 IO）；未扫完的目录靠进入时的局部扫描逐目录补。
// /api/ls 优先查库秒回（fromDb:true），前端随后以 ?fresh=1 触发该目录局部扫描校准
// （增删改=该目录行全量替换入库）并刷新界面；库内没有的冷目录直接走实时扫描兜底。
// 索引任何异常（损坏/被锁/环境异常）整体降级为实时扫描（等同旧行为），绝不阻塞请求。
const INDEX_DB_PATH = path.join(INSTALL_DIR, 'file-index.db');
let _idxDb = null, _idxDead = false;
function indexDb() {
  if (_idxDead) return null;
  if (_idxDb) return _idxDb;
  const { Database } = require('bun:sqlite');
  const localFallback = path.join(process.env.LOCALAPPDATA || os.homedir(), 'html-FileNest', 'file-index.db');
  const candidates = [INDEX_DB_PATH, localFallback];
  let lastErr = null;
  for (const dbPath of candidates) {
    try {
      const dir = path.dirname(dbPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const db = new Database(dbPath, { create: true });
      db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;');
      db.exec(
        'CREATE TABLE IF NOT EXISTS dirs(path TEXT PRIMARY KEY COLLATE NOCASE, scanned_at INTEGER);' +
        'CREATE TABLE IF NOT EXISTS files(' +
        ' path TEXT PRIMARY KEY COLLATE NOCASE, parent TEXT NOT NULL COLLATE NOCASE,' +
        ' name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, ext TEXT NOT NULL,' +
        ' ctime INTEGER NOT NULL DEFAULT 0);' +
        'CREATE INDEX IF NOT EXISTS idx_files_parent ON files(parent);');
      // 旧库平滑迁移：若 files 表缺少 ctime 列则自动补列，不重建老库
      try {
        const cols = db.query('PRAGMA table_info(files)').all();
        if (Array.isArray(cols) && !cols.some(c => String(c && c.name).toLowerCase() === 'ctime')) {
          db.exec('ALTER TABLE files ADD COLUMN ctime INTEGER NOT NULL DEFAULT 0;');
        }
      } catch {}
      _idxDb = db;
      return db;
    } catch (e) {
      lastErr = e;
    }
  }
  _idxDead = true;
  sysLog('index db disabled: ' + (lastErr && lastErr.message || lastErr));
  return null;
}

// 全局扫描停止标志（一次性、永不再启）
let _scanStopped = false;
function stopGlobalScan() {
  if (_scanStopped) return;
  _scanStopped = true;
  sysLog('global scan stopped by user connection');
}

// 页面进入任一非盘符/非根主机目录 = 用户真实连接（2026-11-17 定）：
// 盘符根（C:\）与裸主机根（\\host）不触发，进入任一更深层目录即触发停止
function isRootLevel(dir) {
  return isBareHost(dir) || /^[A-Za-z]:[\\\/]?$/.test(dir);
}

// 首次扫描到文件时确定真实创建时间：
// 1) 优先使用底层文件系统返回的真实创建时间（ftCreationTime / birthtimeMs）；
// 2) 若底层未返回有效创建时间（<=0 或超前未来 >1天），用修改时间 mtime（或当前时刻）兜底；
// 3) 防御 SMB 共享/同步盘缺陷：老文件（mtime 早于当前 1 分钟以上）若被底层在扫描瞬间返回了“当前时刻”冒充创建时间，
//    自动回退为该文件自身的真实修改时间 mtime；
// 4) 一旦首次入库记录，后续再扫到同一文件永久沿用首次 ctime，绝不更新。
function resolveInitialCtime(rawCtime, mtime, now) {
  let c = Number(rawCtime) || 0;
  const m = Number(mtime) || 0;
  const curNow = Number(now) || Date.now();
  if (c <= 0 || c > curNow + 86400000) {
    return Math.trunc(m > 0 && m <= curNow + 86400000 ? m : curNow);
  }
  if (c >= curNow - 5000 && m > 0 && m < curNow - 60000) {
    return Math.trunc(m);
  }
  return Math.trunc(c);
}
// 局部校准写库（防误删增量写库）：已有文件保留首次入库的 ctime 不更新；
// 若扫描/补齐过程中某些条目 stat 失败（如 SMB 瞬时锁/权限波动），传入 failedPaths 保护既有库行不被误删。
function writeDirIndex(dir, items, failedPaths) {
  const db = indexDb();
  if (!db) return;
  _dirtyDirs.delete(dir);   // 2026-12-15：扫描写库后清 overlay（以库为准）
  const now = Date.now();
  const prevCtimeMap = new Map();
  const prevRows = [];
  try {
    for (const pr of db.query('SELECT path, ctime FROM files WHERE parent = ?').all(dir)) {
      const c = Number(pr && pr.ctime) || 0;
      const pk = String(pr.path || '').toLowerCase();
      if (c > 0) prevCtimeMap.set(pk, Math.trunc(c));
      prevRows.push({ path: String(pr.path || ''), key: pk });
    }
  } catch {}
  const failedSet = new Set();
  if (failedPaths) {
    for (const fp of failedPaths) {
      if (fp) failedSet.add(String(fp).toLowerCase());
    }
  }
  const seenKeys = new Set();
  db.transaction(() => {
    const ins = db.query('INSERT OR REPLACE INTO files(path,parent,name,type,size,mtime,ext,ctime) VALUES(?,?,?,?,?,?,?,?)');
    for (const it of items) {
      const pk = String(it.path || '').toLowerCase();
      seenKeys.add(pk);
      const prevC = prevCtimeMap.get(pk) || 0;
      const finalC = prevC > 0 ? prevC : resolveInitialCtime(it.ctime, it.mtime, now);
      it.ctime = finalC;
      ins.run(it.path, dir, it.name, it.type, it.size || 0, it.mtime || 0, it.ext || '', finalC);
    }
    const del = db.query('DELETE FROM files WHERE parent = ? AND path = ?');
    for (const pr of prevRows) {
      if (!seenKeys.has(pr.key) && !failedSet.has(pr.key)) {
        del.run(dir, pr.path);
      }
    }
    db.query('INSERT OR REPLACE INTO dirs(path,scanned_at) VALUES(?,?)').run(dir, now);
  })();
}

// 查库：{scanned, items}；scanned=false = 冷目录（走实时扫描兜底，绝不空屏）
function queryDirIndex(dir) {
  const db = indexDb();
  if (!db) return { scanned: false, items: [] };
  const d = db.query('SELECT path FROM dirs WHERE path = ?').get(dir);
  if (!d) return { scanned: false, items: [] };
  watchDir(dir);   // 2026-12-15：增量扫描——访问过的目录挂 watch（LRU 上限 256）
  const rows = db.query('SELECT path,name,type,size,mtime,ext,ctime FROM files WHERE parent = ?').all(dir);
  return {
    scanned: true,
    items: mergeOverlay(dir, rows.map(r => ({ name: r.name, path: r.path, type: r.type, size: r.size, mtime: r.mtime, ext: r.ext, ctime: r.ctime || 0 })))
  };
}

// —— 写操作库同步（2026-11-17）：页面删除/新建/移动/复制等写操作逐行同步库，
// 消除"写后读到旧数据"的幽灵窗口；目录级影响（删/改名/移动目录、解压、批量恢复）
// 用 indexInvalidate 子树失效兜底（下次进入实时校准自愈）。任何异常只记日志，
// 绝不影响写操作本身——库坏了写操作照样成功（实时扫描永远兜底）。
// —— 索引写批处理 + 读己之写 overlay（2026-12-15 性能改造）：
// 写操作先进内存 overlay（列表查询优先合并=读己之写一致），debounce 批量后台写库（小批量事务
// 防大事务卡事件循环）；崩溃窗口（debounce 100ms 内）由 dirty_dirs 表启动失效兜底。
const _dirtyDirs = new Map();   // dir -> { deleted:Set<name>, upserted:Map<name,row> }
let _flushTimer = null;
function markDirty(parent, name, rowOrDel) {
  let d = _dirtyDirs.get(parent);
  if (!d) { d = { deleted: new Set(), upserted: new Map() }; _dirtyDirs.set(parent, d); }
  if (rowOrDel === null) { d.deleted.add(name); d.upserted.delete(name); }
  else { d.upserted.set(name, rowOrDel); d.deleted.delete(name); }
  persistDirtyDir(parent);
  if (!_flushTimer) _flushTimer = setTimeout(flushIndexBatch, 100);
}
function persistDirtyDir(dir) {
  const db = indexDb(); if (!db) return;
  try {
    db.query('CREATE TABLE IF NOT EXISTS dirty_dirs(path TEXT PRIMARY KEY COLLATE NOCASE);').run();
    db.query('INSERT OR IGNORE INTO dirty_dirs(path) VALUES(?)').run(dir);
  } catch {}
}
function flushIndexBatch() {
  _flushTimer = null;
  const db = indexDb();
  if (!db || !_dirtyDirs.size) return;
  const batch = [..._dirtyDirs.entries()].slice(0, 50);   // 小批量事务防大事务卡事件循环
  try {
    db.transaction(() => {
      for (const [dir, d] of batch) {
        for (const name of d.deleted) db.query('DELETE FROM files WHERE parent = ? AND name = ?').run(dir, name);
        const ins = db.query('INSERT OR REPLACE INTO files(path,parent,name,type,size,mtime,ext,ctime) VALUES(?,?,?,?,?,?,?,?)');
        for (const r of d.upserted.values()) ins.run(r.path, dir, r.name, r.type, r.size || 0, r.mtime || 0, r.ext || '', r.ctime || 0);
        _dirtyDirs.delete(dir);
        db.query('DELETE FROM dirty_dirs WHERE path = ?').run(dir);
      }
    })();
  } catch (e) { sysLog('index flush skip: ' + (e && e.message || e)); }
  if (_dirtyDirs.size && !_flushTimer) _flushTimer = setTimeout(flushIndexBatch, 100);
}
// 读己之写：列表查询合并 overlay（脏目录的增删改覆盖库快照，API 返回后立即可见）
function mergeOverlay(dir, items) {
  const d = _dirtyDirs.get(dir);
  if (!d) return items;
  const map = new Map(items.map(it => [it.name, it]));
  for (const name of d.deleted) map.delete(name);
  for (const row of d.upserted.values()) map.set(row.name, row);
  return [...map.values()];
}
// 启动恢复（2026-12-15）：崩溃窗口内可能有未 flush 的写，启动时按 dirty_dirs 表失效这些目录
function recoverDirtyDirs() {
  const db = indexDb(); if (!db) return;
  try {
    const rows = db.query('SELECT path FROM dirty_dirs').all();
    for (const r of rows) indexInvalidate(r.path);
    db.query('DELETE FROM dirty_dirs').run();
    if (rows.length) sysLog('index recovery: invalidated ' + rows.length + ' dirty dirs after restart');
  } catch {}
}

// —— 增量扫描（2026-12-15 性能改造）：fs.watch 目录事件 + debounce 批量 rescan 替代全量轮询；
// watch 事件会丢/重复/合并，绝不当唯一真相源——保留低频对账（每 5 分钟局部 rescan）兜底慢性漂移；
// 能力探测降级：watch 建不起来就静默放弃（全量扫描+实时校准永远兜底，绝不空屏）；
// 非递归 per-dir watch（Windows/Bun 递归 watch 行为不一致），句柄上限 256 LRU 淘汰防 EMFILE。
const _watchers = new Map();       // dir -> { watcher, lastUsed }
const _rescanPending = new Set();
let _rescanTimer = null;
const WATCH_MAX = 256;
function watchDir(dir) {
  if (_watchers.has(dir)) { _watchers.get(dir).lastUsed = Date.now(); return; }
  if (!indexDb()) return;
  let w;
  try { w = fs.watch(dir, { persistent: false }, () => markRescan(dir)); } catch (e) { return; }
  _watchers.set(dir, { watcher: w, lastUsed: Date.now() });
  if (_watchers.size > WATCH_MAX) {
    let oldest = null;
    for (const [d, ent] of _watchers) if (!oldest || ent.lastUsed < _watchers.get(oldest).lastUsed) oldest = d;
    if (oldest) { try { _watchers.get(oldest).watcher.close(); } catch {} _watchers.delete(oldest); }
  }
}
function markRescan(dir) {
  _rescanPending.add(dir);
  if (!_rescanTimer) _rescanTimer = setTimeout(flushRescans, 500);   // debounce 合并事件风暴
}
async function flushRescans() {
  _rescanTimer = null;
  const dirs = [..._rescanPending];
  _rescanPending.clear();
  for (const dir of dirs) {
    try {
      const ents = await fs.promises.readdir(dir, { withFileTypes: true });
      const items = [];
      await withConcurrencyLimit(ents, 8, async (ent) => {
        try {
          const full = path.win32.join(dir, ent.name);
          const st = await fs.promises.lstat(full);
          items.push({
            name: ent.name, path: full,
            type: st.isDirectory() ? 'dir' : 'file',
            size: st.size, mtime: st.mtimeMs,
            ext: (path.win32.extname(ent.name) || '').toLowerCase()
          });
        } catch {}
      });
      writeDirIndex(dir, items);   // 目录级全量替换（写库+清 overlay）
    } catch {}
  }
}
// 低频对账：watch 丢事件的慢性漂移兜底（启动后 5 分钟起，每 5 分钟一轮局部 rescan）
setInterval(() => { for (const dir of _watchers.keys()) markRescan(dir); }, 5 * 60 * 1000);
function indexRowUpsert(parent, name, type, size, mtime) {
  // 2026-12-15 改走 overlay（读己之写）+debounce 批写，不再同步写库
  const full = path.win32.join(parent, name);
  markDirty(parent, name, {
    path: full, name, type, size: size || 0, mtime: mtime || 0,
    ext: (path.win32.extname(name) || '').toLowerCase()
  });
}
function indexInvalidate(full) {
  // 子树失效：清自己（含父目录里的行）与整个子树的"已扫过"标记和条目行；
  // COLLATE NOCASE 对齐路径大小写；前缀区间走主键索引（2026-12-17：substr 全表扫描
  // 在 46 万行/300MB 库上单次删除要 30s，区间化后同查询计划变 SEARCH，单文件删除毫秒级）
  _dirtyDirs.delete(String(full));   // 2026-12-15：失效目录同时清 overlay
  const db = indexDb(); if (!db) return;
  try {
    const pre = String(full) + '\\';
    const preEnd = pre + '\uFFFF';
    db.query('DELETE FROM dirs WHERE path = ?1 COLLATE NOCASE').run(full);
    db.query('DELETE FROM dirs WHERE path >= ?1 COLLATE NOCASE AND path < ?2 COLLATE NOCASE').run(pre, preEnd);
    db.query('DELETE FROM files WHERE path = ?1 COLLATE NOCASE').run(full);
    db.query('DELETE FROM files WHERE path >= ?1 COLLATE NOCASE AND path < ?2 COLLATE NOCASE').run(pre, preEnd);
  } catch (e) { sysLog('index invalidate skip: ' + (e && e.message || e)); }
}
function indexMove(src, dst) {
  // 移动/改名：旧路径子树失效 + 新路径子树失效（防旧残留）+ 新行按磁盘现状写入
  indexInvalidate(src);
  indexInvalidate(dst);
  try {
    const st = fs.statSync(dst);
    indexRowUpsert(path.win32.dirname(dst), path.win32.basename(dst), st.isDirectory() ? 'dir' : 'file', st.size, st.mtimeMs);
  } catch {}
}
function indexWrite(full) {
  // 新建/上传/复制/恢复落成后：按磁盘现状写自己一行；目录先做子树失效（防旧残留）
  try {
    const st = fs.statSync(full);
    const isDir = st.isDirectory();
    if (isDir) indexInvalidate(full);
    indexRowUpsert(path.win32.dirname(full), path.win32.basename(full), isDir ? 'dir' : 'file', st.size, st.mtimeMs);
  } catch {}
}

// 源头定序（2026-11-16）：目录优先固定（不随方向翻转），语义与前端 sortItems 一致；
// 库快照与实时扫描共用同一比较函数，两条路径排序结果逐项一致。
// 模块级复用 Intl.Collator，避免在 O(n log n) 比较器内反复构造 collator。
const _zhNameCollator = (typeof Intl !== 'undefined' && Intl.Collator)
  ? new Intl.Collator('zh', { numeric: true })
  : null;
const _zhExtCollator = (typeof Intl !== 'undefined' && Intl.Collator)
  ? new Intl.Collator('zh')
  : null;

function cmpZhName(a, b) {
  return _zhNameCollator
    ? _zhNameCollator.compare(a, b)
    : String(a || '').localeCompare(String(b || ''), 'zh', { numeric: true });
}

function sortDirItems(items, sortKey, sortAsc) {
  const dir = sortAsc ? 1 : -1;
  items.sort((a, b) => {
    if (a.type === 'dir' && b.type !== 'dir') return -1;
    if (b.type === 'dir' && a.type !== 'dir') return 1;
    let r = 0;
    if (sortKey === 'size') r = (a.size || 0) - (b.size || 0);
    else if (sortKey === 'mtime') r = (a.mtime || 0) - (b.mtime || 0);
    else if (sortKey === 'ctime') r = (a.ctime || 0) - (b.ctime || 0);
    else if (sortKey === 'type') {
      const ea = a.ext || '', eb = b.ext || '';
      r = _zhExtCollator ? _zhExtCollator.compare(ea, eb) : ea.localeCompare(eb, 'zh');
    }
    if (r === 0) r = cmpZhName(a.name, b.name);
    return r * dir;
  });
}

// —— Win32 单次枚举（FindFirstFileExW + FindNextFileW）：
//    Windows 在单次目录遍历中即返回 WIN32_FIND_DATAW（含 size / mtime / attributes），
//    冷目录与 NAS/SMB 共享盘无需再做 N 次 fs.promises.stat（仅对符号链接/junction 补 stat）。
//    仅 Bun+Windows 生效；Node.js / 非 Windows / 超长路径 / 加载或调用异常一律返回 null，
//    无缝回落原 fs.promises.readdir + stat 路径。
const _FILE_ATTRIBUTE_DIRECTORY     = 0x10;
const _FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
const _FT_EPOCH_100NS = 11644473600000n * 10000n;
let _win32Finder; // undefined=未初始化, null=回落 fs, object=已绑定

function getWin32Finder() {
  if (_win32Finder !== undefined) return _win32Finder;
  _win32Finder = null;
  if (process.platform !== 'win32' || !process.versions || !process.versions.bun) {
    try { sysLog('dirEnum: fs-fallback (' + (process.versions && process.versions.bun ? process.platform : 'non-bun') + ')'); } catch {}
    return _win32Finder;
  }
  try {
    const { dlopen, FFIType, ptr } = require('bun:ffi');
    const lib = dlopen('kernel32.dll', {
      FindFirstFileExW: {
        args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32],
        returns: FFIType.ptr,
      },
      FindNextFileW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      FindClose: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    _win32Finder = {
      ptr,
      FindFirstFileExW: lib.symbols.FindFirstFileExW,
      FindNextFileW: lib.symbols.FindNextFileW,
      FindClose: lib.symbols.FindClose,
    };
    try { sysLog('dirEnum: win32 (FindFirstFileExW)'); } catch {}
  } catch (e) {
    try { sysLog('dirEnum: fs-fallback (ffi load failed: ' + (e && e.message || e) + ')'); } catch {}
  }
  return _win32Finder;
}

function _isInvalidFindHandle(h) {
  return !h || h === -1 || h === -1n || h === 0xffffffff || h === 0xffffffffffffffffn;
}

async function tryEnumDirWin32(dir, cfg, shouldStop, statConcurrency = 64) {
  const finder = getWin32Finder();
  if (!finder) return null;
  const searchPath = dir.endsWith('\\') || dir.endsWith('/') ? (dir + '*') : (dir + '\\*');
  if (searchPath.length >= 248) return null;
  const buf = new Uint8Array(592);
  const dv = new DataView(buf.buffer);
  let searchW;
  try {
    searchW = Buffer.from(searchPath + '\0', 'utf16le');
  } catch {
    return null;
  }
  const h = finder.FindFirstFileExW(finder.ptr(searchW), 1, finder.ptr(buf), 0, null, 2);
  if (_isInvalidFindHandle(h)) return null;

  let realDir = '';
  if ((cfg.deniedPaths || []).length) {
    try { realDir = path.win32.normalize(fs.realpathSync(dir)).replace(/[\\\/]+$/, ''); } catch {}
  }

  const items = [];
  const reparseItems = [];
  let seen = 0;
  try {
    for (;;) {
      let name = '';
      for (let i = 0; i < 260; i++) {
        const ch = dv.getUint16(44 + i * 2, true);
        if (ch === 0) break;
        name += String.fromCharCode(ch);
      }
      if (name && name !== '.' && name !== '..') {
        if ((++seen & 255) === 0) {
          await sleep(0);
          if (shouldStop()) return { aborted: true, items: [] };
        }
        const full = path.win32.join(dir, name);
        const attrs = dv.getUint32(0, true);
        const isReparse = !!(attrs & _FILE_ATTRIBUTE_REPARSE_POINT);
        if (isReparse) {
          if (!isDenied(full, cfg)) {
            const it = {
              name,
              path: full,
              type: (attrs & _FILE_ATTRIBUTE_DIRECTORY) ? 'dir' : 'file',
              size: 0,
              mtime: 0,
              ctime: 0,
              ext: (path.win32.extname(name) || '').toLowerCase(),
            };
            items.push(it);
            reparseItems.push(it);
          }
        } else {
          if (!isDenied(full, cfg, realDir ? realDir + '\\' + name : undefined)) {
            const isDir = !!(attrs & _FILE_ATTRIBUTE_DIRECTORY);
            const cLo = dv.getUint32(4, true);
            const cHi = dv.getUint32(8, true);
            const sLo = dv.getUint32(32, true);
            const sHi = dv.getUint32(28, true);
            const fLo = dv.getUint32(20, true);
            const fHi = dv.getUint32(24, true);
            const size = isDir ? 0 : (sHi * 4294967296 + sLo);
            const mtime = Number((((BigInt(fHi) << 32n) | BigInt(fLo)) / 10000n) - 11644473600000n);
            const ctime = (cLo || cHi) ? Number((((BigInt(cHi) << 32n) | BigInt(cLo)) / 10000n) - 11644473600000n) : 0;
            items.push({
              name,
              path: full,
              type: isDir ? 'dir' : 'file',
              size,
              mtime,
              ctime,
              ext: (path.win32.extname(name) || '').toLowerCase(),
            });
          }
        }
      }
      if (!finder.FindNextFileW(h, finder.ptr(buf))) break;
    }
  } catch {
    return null;
  } finally {
    try { finder.FindClose(h); } catch {}
  }

  // 符号链接 / junction 仅对少量重解析点补 stat（获取目标真实类型/大小/时间）
  if (reparseItems.length) {
    let idx = 0;
    const workers = [];
    const nWorkers = Math.max(1, Math.min(statConcurrency, reparseItems.length));
    for (let w = 0; w < nWorkers; w++) {
      workers.push((async () => {
        while (idx < reparseItems.length) {
          if (shouldStop()) return { aborted: true, items: [] };
          const it = reparseItems[idx++];
          try {
            const s = await fs.promises.stat(it.path);
            it.type = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
            it.size = s.size;
            it.mtime = s.mtimeMs;
            it.ctime = s.birthtimeMs || 0;
          } catch {
            markBadHost(it.path);
          }
        }
      })());
    }
    await Promise.all(workers);
    if (shouldStop()) return { aborted: true, items: [] };
  }
  return { aborted: false, items };
}

function expandScanRoots(cfg) {
  const roots = ((cfg.sources || {}).default || {}).roots || [];
  const out = [];
  for (const r of roots) {
    if (r === '*') {
      for (let c = 65; c <= 90; c++) {
        const d = String.fromCharCode(c) + ':\\';
        try { fs.accessSync(d); out.push(d); } catch {}
      }
    } else out.push(r);
  }
  return out;
}

function expandFavoriteDirs(cfg) {
  const favs = loadFavorites();
  if (!Array.isArray(favs) || !favs.length) return [];
  const localRoots = [];
  for (const name of Object.keys((cfg && cfg.sources) || {})) {
    const src = cfg.sources[name];
    if (src && (!src.type || src.type === 'local') && Array.isArray(src.roots)) localRoots.push(...src.roots);
  }
  const seen = new Set();
  const dirs = [];
  for (const f of favs) {
    const raw = typeof f === 'string' ? f : (f && typeof f.path === 'string' ? f.path : '');
    if (!raw) continue;
    let norm;
    try { norm = normalizeAbs(raw); } catch { continue; }
    if (!norm.startsWith('\\\\') && !/^[A-Za-z]:\\/.test(norm)) continue;
    if (isBareHost(norm) || isDenied(norm, cfg)) continue;
    let dir = norm;
    const explicitType = f && typeof f === 'object' ? f.type : '';
    if (explicitType === 'file') {
      dir = path.win32.dirname(norm);
    } else if (explicitType !== 'dir') {
      try {
        dir = fs.statSync(norm).isDirectory() ? norm : path.win32.dirname(norm);
      } catch {
        dir = path.win32.dirname(norm);
      }
    }
    if (!dir || (!dir.startsWith('\\\\') && !/^[A-Za-z]:\\/.test(dir))) continue;
    if (isBareHost(dir) || isDenied(dir, cfg)) continue;
    if (localRoots.length && !matchAnyRoot(dir, localRoots)) continue;
    const key = dir.replace(/[\\\/]+$/, '').toLowerCase() + '\\';
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(dir);
  }
  return dirs;
}

function isPathInDirs(targetPath, dirKeys) {
  if (!targetPath || !dirKeys || !dirKeys.length) return false;
  let norm;
  try { norm = normalizeAbs(targetPath); } catch { return false; }
  const nl = norm.toLowerCase();
  for (const k of dirKeys) {
    if (nl === k.slice(0, -1) || nl.startsWith(k)) return true;
  }
  return false;
}

// 全局/收藏夹后台扫描建库：目录串行，每 256 条目检查停止标志；符号链接/junction 目录不入队（防链接环）；
// 无权限/坏盘跳过不入库（冷路径会报真实错误）；条目 key 统一由 path.win32.join 生成，与 listDir 同源保证库命中。
// 优先走 Win32 FindFirstFileExW 单次枚举（零逐条 stat）；异常回落 readdir + 8 路并发 stat。
let _scanRunning = false;
let _favScanRetryTimer = null;

async function scanDirList(roots, cfg, label) {
  if (!indexDb()) return;
  if (!roots || !roots.length || _scanRunning) return;
  _scanRunning = true;
  const queue = roots.slice();
  const tag = label || 'global scan';
  sysLog(tag + ' start: ' + queue.join(', '));
  let ndir = 0, nfile = 0;
  try {
    while (queue.length) {
      if (_scanStopped) { sysLog(tag + ' aborted: ' + ndir + ' dirs, ' + nfile + ' files'); return; }
      const dir = queue.shift();
      let items = null;
      try {
        const winRes = await tryEnumDirWin32(dir, cfg, () => _scanStopped, 8);
        if (winRes) {
          if (winRes.aborted) { sysLog(tag + ' aborted: ' + ndir + ' dirs'); return; }
          items = winRes.items;
          for (const it of items) {
            if (it.type === 'dir') queue.push(it.path);
          }
        }
      } catch {}
      if (!items) {
        items = [];
        try {
          const ents = await fs.promises.readdir(dir, { withFileTypes: true });
          let _n = 0;
          for (const ent of ents) {
            if ((++_n & 255) === 0 && _scanStopped) { sysLog(tag + ' aborted: ' + ndir + ' dirs'); return; }
            const full = path.win32.join(dir, ent.name);
            const link = ent.isSymbolicLink();
            if (isDenied(full, cfg)) continue;
            items.push({
              name: ent.name, path: full,
              type: ent.isDirectory() ? 'dir' : ent.isFile() ? 'file' : 'other',
              size: 0, mtime: 0, ctime: 0,
              ext: (path.win32.extname(ent.name) || '').toLowerCase()
            });
            if (!link && ent.isDirectory()) queue.push(full);
          }
        } catch (e) { continue; }
        // 8 路消费式并发 stat 补齐 size/mtime/ctime/type（快者多干，无批栅栏）
        let idx = 0;
        const workers = [];
        for (let w = 0; w < 8 && w < items.length; w++) {
          workers.push((async () => {
            while (idx < items.length) {
              if (_scanStopped) return;
              const it = items[idx++];
              try {
                const s = await fs.promises.stat(it.path);
                it.type = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
                it.size = s.size;
                it.mtime = s.mtimeMs;
                it.ctime = s.birthtimeMs || 0;
              } catch {}
            }
          })());
        }
        await Promise.all(workers);
      }
      if (_scanStopped) { sysLog(tag + ' aborted: ' + ndir + ' dirs'); return; }
      try { writeDirIndex(dir, items); } catch {}
      ndir++; nfile += items.length;
      if ((ndir % 200) === 0) sysLog(tag + ': ' + ndir + ' dirs, ' + nfile + ' files');
      await sleep(0);   // 让出事件循环：前台请求永远优先
    }
    sysLog(tag + ' done: ' + ndir + ' dirs, ' + nfile + ' files');
  } finally {
    _scanRunning = false;
  }
}

async function startGlobalScan(cfg) {
  return scanDirList(expandScanRoots(cfg), cfg, 'global scan');
}

async function startInitialScan(cfg) {
  const favDirs = expandFavoriteDirs(cfg);
  if (favDirs.length > 0) {
    return scanDirList(favDirs, cfg, 'favorites scan');
  }
  return startGlobalScan(cfg);
}

async function runIdleFavoritesScan() {
  const cfg = loadConfig();
  const favDirs = expandFavoriteDirs(cfg);
  if (!favDirs.length) return;
  _scanStopped = false;
  try {
    await scanDirList(favDirs, cfg, 'favorites idle scan');
    await cleanupCache(false);
  } finally {
    _scanStopped = true;
  }
}

async function scheduleIdleFavoritesScan() {
  if (_scanRunning) return;
  const cfg = loadConfig();
  const favDirs = expandFavoriteDirs(cfg);
  if (!favDirs.length) return;
  if (!isSystemIdle()) {
    if (!_favScanRetryTimer) {
      _favScanRetryTimer = setTimeout(() => {
        _favScanRetryTimer = null;
        scheduleIdleFavoritesScan().catch(() => {});
      }, IDLE_RECHECK_MS);
      _favScanRetryTimer.unref();
    }
    return;
  }
  if (_favScanRetryTimer) {
    clearTimeout(_favScanRetryTimer);
    _favScanRetryTimer = null;
  }
  await runIdleFavoritesScan();
}


async function listDir(req, res, q, cfg) {
  const dir = resolveAllowedPath(q.path, cfg);
  // 页面进入任一非盘符/非根主机目录 = 用户真实连接：全局扫描立即永久停止（用户优先）
  if (!isRootLevel(dir)) stopGlobalScan();
  // 客户端已断开（AbortController）则放弃剩余处理：否则旧请求跑完才放行新
  // 请求，快速进/返回时服务端排队塞车（2026-11-15）
  const dead = () => !!(req && req.signal && req.signal.aborted);
  // 一次性读取 + 源头定序（2026-11-16）：按用户设定的排序方式一次读全量（readdir+stat）
  // 并在服务端排好序再返回，页面拿到后按序流式加载；不再两阶段补齐（stat-batch）
  const sortKey = (q.sort || '').toLowerCase();      // name|size|mtime|type
  const sortAsc = q.asc !== '0';
  // fast 骨架无条件生效（2026-11-18 两阶段）：即使 sort=size/mtime 也先出骨架
  // （元数据空、同值按名并列序），补齐请求全量 stat 后按用户排序整体替换——
  // 首屏速度优先于骨架期的临时顺序（默认排序就是 mtime，忽略 fast 会让两阶段失效）
  const fast = q.fast === '1' || q.fast === 'true';
  // UNC 主机根（\\host）不能用 readdir 列目录——Windows 共享枚举是另一套 API，
  // 优先用 net view 列出主机上的可见共享，并与配置/收藏夹/缓存中该主机已知共享合并兜底
  if (isBareHost(dir)) {
    const known = knownSharesForHost(dir);
    const seenN = new Set();
    const names = [];
    const pushName = (n) => {
      const s = String(n || '').trim();
      if (!s || seenN.has(s.toLowerCase())) return;
      if (isDenied(dir + '\\' + s, cfg)) return;
      seenN.add(s.toLowerCase());
      names.push(s);
    };
    for (const k of known) pushName(k);
    try {
      const listed = await listShares(dir);
      for (const n of listed) pushName(n);
    } catch (e) {
      if (!names.length) throw e;
    }
    const items = names.map((n) => ({
      name: n, path: dir + '\\' + n, type: 'dir', size: 0, mtime: 0, ctime: 0, ext: ''
    }));
    items.sort((a, b) => (sortAsc ? 1 : -1) * cmpZhName(a.name, b.name));
    sendJson(res, 200, { ok: true, path: dir, fast, items });
    return;
  }
  // 快路径（2026-11-17）：库内已扫过的目录查库秒回（fromDb），前端随后 ?fresh=1 局部校准；
  // 冷目录/库禁用/任何异常一律落回实时扫描兜底（=旧行为），绝不空屏、绝不塞车
  if (q.fresh !== '1' && !isBareHost(dir)) {
    try {
      const hit = queryDirIndex(dir);
      if (hit.scanned) {
        const items = hit.items;
        sortDirItems(items, sortKey, sortAsc);
        sendJson(res, 200, { ok: true, path: dir, fromDb: true, items });
        return;
      }
    } catch {}
  }
  const st = await fs.promises.stat(dir);
  if (!st.isDirectory()) throw new Error('not a directory');

  let items = null;
  const failedPaths = new Set();
  // 非 fast 且非 UNC 主机根目录：优先走 Win32 FindFirstFileExW 单次枚举（直接带出 size/mtime，
  // 零逐条 stat）；仅符号链接/junction 补 stat；任意异常/非 Windows 无缝回落原 fs 路径
  if (!fast) {
    try {
      const winRes = await tryEnumDirWin32(dir, cfg, dead, 64);
      if (winRes) {
        if (winRes.aborted) return;
        items = winRes.items;
      }
    } catch {}
  }
  if (!items) {
    const ents = await fs.promises.readdir(dir, { withFileTypes: true });
    items = [];
    // realDir：父目录真实路径每目录解析一次；非符号链接条目的真实路径 = 父真实路径 + 条目名，
    // 免逐条目 realpathSync（万级目录曾因此每条 0.12ms，2026-11-15 修）
    let realDir = '';
    if ((cfg.deniedPaths || []).length) {
      try { realDir = path.win32.normalize(fs.realpathSync(dir)).replace(/[\\\/]+$/, ''); } catch {}
    }
    let _n = 0;
    for (const ent of ents) {
      if ((++_n & 255) === 0 && dead()) return;   // 每 256 条检查一次客户端是否已放弃
      const full = path.win32.join(dir, ent.name);
      const link = ent.isSymbolicLink();
      if (isDenied(full, cfg, link || !realDir ? undefined : realDir + '\\' + ent.name)) continue;
      let type = 'other', size = 0, mtime = 0, ctime = 0;
      if (fast) {
        // Dirent 自带类型（零系统调用）；符号链接/junction 需 stat 跟随判断
        if (link) {
          try {
            const s = await fs.promises.stat(full);
            type = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
          } catch (e) { markBadHost(full); }
        } else {
          type = ent.isDirectory() ? 'dir' : ent.isFile() ? 'file' : 'other';
        }
      }
      items.push({
        name: ent.name,
        path: full,
        type,
        size: fast ? null : size,
        mtime: fast ? null : mtime,
        ctime: fast ? null : ctime,
        ext: (path.win32.extname(ent.name) || '').toLowerCase()
      });
    }
    if (!fast) {
      // 消费式并发 stat（64 worker）：旧版逐条 await 是 N 次串行系统调用，万级目录耗时
      // 随文件数线性膨胀（2026-11-15 卡顿主因）；并发批的批栅栏会被慢条目拖住，改
      // 无栅栏消费式，快者多干
      let idx = 0;
      const workers = [];
      for (let w = 0; w < 64 && w < items.length; w++) {
        workers.push((async () => {
          while (idx < items.length) {
            if (dead()) return;
            const it = items[idx++];
            try {
              const s = await fs.promises.stat(it.path);
              it.type = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
              it.size = s.size;
              it.mtime = s.mtimeMs;
              it.ctime = s.birthtimeMs || 0;
            } catch (e) {
              markBadHost(it.path);
              failedPaths.add(it.path);
            }
          }
        })());
      }
      await Promise.all(workers);
      if (dead()) return;
    }
  }
  // 源头定序（2026-11-16）：目录优先固定（不随方向翻转），语义与前端 sortItems 一致
  sortDirItems(items, sortKey, sortAsc);

  // 局部校准入库（防误删增量写库）：同步落库后才响应；stat 失败条目保留旧行不被误删
  if (!fast) { try { writeDirIndex(dir, items, failedPaths); } catch {} }
  sendJson(res, 200, { ok: true, path: dir, fast, items });
}

async function statPath(res, q, cfg) {
  const file = resolveAllowedPath(q.path, cfg);
  const s = await fs.promises.stat(file);
  const dbCtime = lookupDbCtime(file);
  const ctime = dbCtime > 0 ? dbCtime : resolveInitialCtime(s.birthtimeMs, s.mtimeMs, Date.now());
  sendJson(res, 200, {
    ok: true, path: file,
    type: s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other',
    size: s.size, mtime: s.mtimeMs, ctime,
    ext: (path.win32.extname(file) || '').toLowerCase()
  });
}
function lookupDbCtime(filePath) {
  try {
    const db = indexDb();
    if (!db) return 0;
    const r = db.query('SELECT ctime FROM files WHERE path = ?').get(filePath);
    return Number(r && r.ctime) || 0;
  } catch { return 0; }
}

// 批量 stat：两阶段加载的第二阶段——前端分批补齐 fast 列表的 size/mtime。
// 单批上限 2000；逐路径过 resolveAllowedPath + isDenied 同门禁，只读。
// 真实路径兜底与逐条 realpathSync 语义等价：parent realpath 每目录缓存一次，
// lstat 判符号链接、仅链接条目逐条 realpath（2026-11-15 提速，防万条逐条系统调用）
async function statBatchOp(req, res, data, cfg) {
  const paths = Array.isArray(data && data.paths) ? data.paths.slice(0, 2000) : [];
  const list = cfg.deniedPaths || [];
  const nkey = (x) => path.win32.normalize(String(x)).replace(/[\\\/]+$/, '').toLowerCase();
  const hit = (rl) => {
    for (const d of list) { if (d && (rl === d || rl.startsWith(d + '\\'))) return true; }
    return false;
  };
  const realCache = new Map();
  const out = await Promise.all(paths.map(async (p) => {
    // 断开检测用 socket 语义：Bun 里 POST body 读完后 req.signal 即 abort，不能当断开用
    if (res.writableEnded || (req.socket && req.socket.destroyed)) return null;
    try {
      const full = resolveAllowedPath(p, cfg);
      if (hit(nkey(full))) return null;
      let s;
      if (list.length) {
        const parent = path.win32.dirname(full);
        let realParent = realCache.get(parent);
        if (realParent === undefined) {
          try { realParent = nkey(fs.realpathSync(parent)); } catch (e) { realParent = ''; }
          realCache.set(parent, realParent);
        }
        const lst = await fs.promises.lstat(full);
        if (lst.isSymbolicLink()) {
          let rl;
          try { rl = nkey(fs.realpathSync(full)); } catch (e) { markBadHost(full); return null; }
          if (hit(rl)) return null;
          s = await fs.promises.stat(full);        // 链接条目跟随取目标真值
        } else {
          if (realParent && hit(realParent + '\\' + nkey(path.win32.basename(full)))) return null;
          s = lst;                                  // 非链接：lstat 即目标元数据
        }
      } else {
        s = await fs.promises.stat(full);
      }
      return {
        path: full,
        type: s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other',
        size: s.size,
        mtime: s.mtimeMs,
        ctime: resolveInitialCtime(s.birthtimeMs, s.mtimeMs, Date.now())
      };
    } catch (e) { markBadHost(p); return null; }
  }));
  sendJson(res, 200, { ok: true, items: out.filter(Boolean) });
}

// —— 文本解码：识别 BOM（UTF-8 / UTF-16 LE / UTF-16 BE），修复 UTF-16 文本被误判为 binary ——
function utf16beToString(buf) {
  // 手动交换字节序后按 utf16le 解码（不依赖 ICU 的 utf-16be 支持）
  const swapped = Buffer.allocUnsafe(buf.length - (buf.length % 2));
  for (let i = 0; i + 1 < buf.length; i += 2) {
    swapped[i] = buf[i + 1];
    swapped[i + 1] = buf[i];
  }
  return swapped.toString('utf16le');
}

// 合理性检查：解码结果中控制字符（除常见空白）占比过高 => 不是文本
function looksLikeText(str) {
  if (!str.length) return false;
  let bad = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13 || c === 11 || c === 12) continue; // \t \n \r \v \f
    if (c === 0 || c < 32 || c === 127 || c === 0xFFFE || c === 0xFFFF) bad++;
  }
  return bad / str.length < 0.05;
}

function decodeTextBuffer(buf) {
  // 1) BOM 检测
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return { encoding: 'utf-8', content: buf.slice(3).toString('utf8') };
  }
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    // FF FE 00 00 是 UTF-32 LE BOM，不支持，按二进制处理
    if (buf.length >= 4 && buf[2] === 0x00 && buf[3] === 0x00) throw new Error('binary file');
    return { encoding: 'utf-16le', content: buf.slice(2).toString('utf16le') };
  }
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    return { encoding: 'utf-16be', content: utf16beToString(buf.slice(2)) };
  }

  // 2) 无 BOM：扫描前 4096 字节的 null 分布
  const n = Math.min(buf.length, 4096);
  let nulls = 0, evenNulls = 0, oddNulls = 0;
  for (let i = 0; i < n; i++) {
    if (buf[i] === 0) {
      nulls++;
      if (i % 2 === 0) evenNulls++; else oddNulls++;
    }
  }
  // 完全没有 null 字节 => 按 UTF-8 解码，若结果含替换字符(U+FFFD)则回退 GB18030
  if (nulls === 0) {
    const utf8 = buf.toString('utf8');
    if (!utf8.includes('\uFFFD')) return { encoding: 'utf-8', content: utf8 };
    // UTF-8 解码失败（含替换字符）→ 尝试 GB18030（兼容 GBK/GB2312）
    try {
      const gb = new TextDecoder('gb18030', { fatal: false }).decode(buf);
      if (looksLikeText(gb) && (gb.match(/\uFFFD/g) || []).length < (utf8.match(/\uFFFD/g) || []).length) {
        return { encoding: 'gb18030', content: gb };
      }
    } catch (_) {}
    return { encoding: 'utf-8', content: utf8 };
  }

  // 有 null 字节：UTF-16 文本的 ASCII 字符后跟 0x00，先按 UTF-16 启发式解码再验证
  // 奇数位 null 多 => UTF-16 LE；偶数位 null 多 => UTF-16 BE
  const tryDecode = (enc) => {
    if (enc === 'utf-16le') {
      const b = buf.slice(0, buf.length - (buf.length % 2));
      return b.toString('utf16le');
    }
    return utf16beToString(buf);
  };
  const candidates = oddNulls >= evenNulls
    ? ['utf-16le', 'utf-16be']
    : ['utf-16be', 'utf-16le'];
  for (const enc of candidates) {
    const str = tryDecode(enc);
    if (str.length && looksLikeText(str)) return { encoding: enc, content: str };
  }
  // UTF-16 也解不出 → 最后试 GB18030（GBK 混合少量 null 字节的情况）
  try {
    const gb = new TextDecoder('gb18030', { fatal: false }).decode(buf);
    if (looksLikeText(gb)) return { encoding: 'gb18030', content: gb };
  } catch (_) {}
  // 确实无法解码为合理文本 => 才报 binary
  throw new Error('binary file');
}

async function readTextFile(res, q, cfg) {
  const file = resolveAllowedPath(q.path, cfg, { trashRead: true });
  const extCheck = checkExtension(file, cfg);
  if (!extCheck.ok) return sendJson(res, 403, { ok: false, error: extCheck.reason });
  const s = await fs.promises.stat(file);
  if (!s.isFile()) throw new Error('not a file');
  const MAX = 5 * 1024 * 1024;
  if (s.size > MAX) throw new Error('file too large (max ' + (MAX / 1048576) + 'MB)');
  const buf = await fs.promises.readFile(file);
  const decoded = decodeTextBuffer(buf);
  sendJson(res, 200, {
    ok: true, path: file, content: decoded.content, encoding: decoded.encoding
  });
}

// —— PSD 缩略图提取：解析 Image Resources 区段的 Resource ID 1033/1036 ——
function extractPsdThumbnail(buf) {
  if (buf.length < 26) return null;
  // PSD 签名 '8BPS'
  if (buf[0] !== 0x38 || buf[1] !== 0x42 || buf[2] !== 0x50 || buf[3] !== 0x53) return null;
  let offset = 26;
  // 跳过 Color Mode Data
  if (offset + 4 > buf.length) return null;
  const colorModeLen = buf.readUInt32BE(offset);
  offset += 4 + colorModeLen;
  // 读 Image Resources 区段
  if (offset + 4 > buf.length) return null;
  const resourcesLen = buf.readUInt32BE(offset);
  offset += 4;
  const resourcesEnd = Math.min(offset + resourcesLen, buf.length);
  while (offset + 12 < resourcesEnd) {
    // '8BIM' 签名
    if (buf[offset] !== 0x38 || buf[offset + 1] !== 0x42 || buf[offset + 2] !== 0x49 || buf[offset + 3] !== 0x4D) break;
    offset += 4;
    const resourceId = buf.readUInt16BE(offset);
    offset += 2;
    // Pascal string name（1 字节长度 + 名称，补偶数）
    const nameLen = buf[offset];
    offset += 1 + nameLen;
    if ((nameLen + 1) % 2 !== 0) offset++;
    // 数据大小
    if (offset + 4 > buf.length) break;
    const dataSize = buf.readUInt32BE(offset);
    offset += 4;
    // Resource ID 0x0409 (1033) 或 0x040C (1036) = 缩略图
    if (resourceId === 0x0409 || resourceId === 0x040C) {
      if (offset + 24 > buf.length) break;
      const format = buf.readUInt32BE(offset); // 0=JPEG, 1=raw RGB
      if (format === 0) {
        // 跳过 format(4)+width(4)+height(4)+widthBytes(4)+totalSize(4)+compressedSize(4)=24
        const jpegEnd = Math.min(offset + dataSize, buf.length);
        return buf.slice(offset + 24, jpegEnd);
      }
    }
    offset += dataSize;
    if (dataSize % 2 !== 0) offset++;
  }
  return null;
}

// 增强版 PSD 内嵌 JPEG 提取：兼容 8BIM/MeSa/PHUT/AgHg/DCSR 与 format=1(offset+28)/format=0(offset+24)/前缀 JPEG 变体，1036 优先 1033 兜底
function extractPsdServerStyleJpeg(buf) {
  if (!buf || buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== '8BPS') return null;
  const version = buf.readUInt16BE(4);
  if (version !== 1 && version !== 2) return null;
  let offset = 26;
  if (offset + 4 > buf.length) return null;
  const colorModeLen = buf.readUInt32BE(offset);
  offset += 4 + colorModeLen;
  if (offset + 4 > buf.length) return null;
  const resourcesLen = buf.readUInt32BE(offset);
  offset += 4;
  const resourcesEnd = Math.min(offset + resourcesLen, buf.length);

  let fallbackJpeg = null;
  while (offset + 12 <= resourcesEnd) {
    const sig = buf.toString('ascii', offset, offset + 4);
    if (sig !== '8BIM' && sig !== 'MeSa' && sig !== 'PHUT' && sig !== 'AgHg' && sig !== 'DCSR') break;
    const id = buf.readUInt16BE(offset + 4);
    offset += 6;
    const nameLen = buf[offset];
    offset += 1 + nameLen;
    if (nameLen % 2 === 0) offset++;
    if (offset + 4 > resourcesEnd) break;
    const dataSize = buf.readUInt32BE(offset);
    offset += 4;
    if (offset + dataSize > resourcesEnd) break;
    if ((id === 1036 || id === 1033) && dataSize >= 24) {
      const format = buf.readUInt32BE(offset);
      if (format === 1 && dataSize >= 28) {
        const compressedSize = buf.readUInt32BE(offset + 20);
        const dataStart = offset + 28;
        const jpegLen = Math.min(compressedSize, dataSize - 28);
        if (jpegLen >= 4 && dataStart + jpegLen <= resourcesEnd && buf[dataStart] === 0xFF && buf[dataStart + 1] === 0xD8) {
          const cand = buf.subarray(dataStart, dataStart + jpegLen);
          if (id === 1036) return cand;
          if (!fallbackJpeg) fallbackJpeg = cand;
        }
      } else if (format === 0) {
        const dataStart = offset + 24;
        if (dataStart + 4 <= resourcesEnd && buf[dataStart] === 0xFF && buf[dataStart + 1] === 0xD8) {
          const cand = buf.subarray(dataStart, offset + dataSize);
          if (id === 1036) return cand;
          if (!fallbackJpeg) fallbackJpeg = cand;
        }
      }
      const scanned = scanFirstJpeg(buf.subarray(offset, offset + dataSize));
      if (scanned && !fallbackJpeg) fallbackJpeg = scanned;
    }
    offset += dataSize;
    if (dataSize % 2 === 1) offset += 1;
  }
  return fallbackJpeg;
}

function getJpegDimensions(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xFF) { i++; continue; }
    while (i < buf.length && buf[i] === 0xFF) i++;
    if (i >= buf.length) break;
    const marker = buf[i++];
    if (marker === 0xD9 || marker === 0xDA) break;
    if (marker >= 0xD0 && marker <= 0xD8) continue;
    if (i + 2 > buf.length) break;
    const len = buf.readUInt16BE(i);
    if (len < 2 || i + len > buf.length) break;
    if ((marker === 0xC0 || marker === 0xC1 || marker === 0xC2) && len >= 7) {
      const h = buf.readUInt16BE(i + 3);
      const w = buf.readUInt16BE(i + 5);
      if (w > 0 && h > 0) return { w, h };
      break;
    }
    i += len;
  }
  return null;
}

// 精准只读 PSD/PSB 的 Image Resources 区段：先读头 64 字节算出 resourcesEnd，避免 SMB 共享盘盲目读 64MB
async function readPsdResourcesBuf(fh, fileSize) {
  if (fileSize < 30) return null;
  const probeLen = Math.min(64, fileSize);
  const probe = Buffer.alloc(probeLen);
  const pr = await fh.read(probe, 0, probeLen, 0);
  if (pr.bytesRead < 30) return null;
  if (probe.toString('ascii', 0, 4) !== '8BPS') return null;
  const version = probe.readUInt16BE(4);
  if (version !== 1 && version !== 2) return null;
  let offset = 26;
  if (offset + 4 > probe.length) return null;
  const colorModeLen = probe.readUInt32BE(offset);
  offset += 4 + colorModeLen;
  let resourcesLenPos = offset;
  let resourcesLen = 0;
  if (resourcesLenPos + 4 > probe.length) {
    const need = resourcesLenPos + 4;
    if (need > fileSize || need > 4 * 1048576) return null;
    const head2 = Buffer.alloc(need);
    const hr = await fh.read(head2, 0, need, 0);
    if (hr.bytesRead < need) return null;
    resourcesLen = head2.readUInt32BE(resourcesLenPos);
  } else {
    resourcesLen = probe.readUInt32BE(resourcesLenPos);
  }
  const resourcesEnd = resourcesLenPos + 4 + resourcesLen;
  if (resourcesEnd <= resourcesLenPos + 4 || resourcesEnd > fileSize || resourcesEnd > 64 * 1048576) {
    return null;
  }
  if (resourcesEnd <= probe.length) return probe.subarray(0, resourcesEnd);
  const buf = Buffer.alloc(resourcesEnd);
  const r = await fh.read(buf, 0, resourcesEnd, 0);
  if (r.bytesRead < resourcesEnd) return buf.subarray(0, r.bytesRead);
  return buf;
}

// —— PSD 复合图像提取：解析尾部 Image Data 区段（8-bit RGB/RGBA, raw/RLE）——
function extractPsdComposite(buf) {
  if (buf.length < 30) return null;
  if (buf[0] !== 0x38 || buf[1] !== 0x42 || buf[2] !== 0x50 || buf[3] !== 0x53) return null;
  const ver = buf.readUInt16BE(4);   // 1=PSD, 2=PSB（层区长度与 RLE 行长表宽度不同）
  let offset = 26;
  // 跳过 Color Mode Data
  const cmLen = buf.readUInt32BE(offset); offset += 4 + cmLen;
  // 跳过 Image Resources
  const irLen = buf.readUInt32BE(offset); offset += 4 + irLen;
  // 跳过 Layer & Mask Info（PSD 4 字节长度，PSB 8 字节长度）
  if (ver >= 2) {
    const lmLen = Number(buf.readBigUInt64BE(offset)); offset += 8 + lmLen;
  } else {
    const lmLen = buf.readUInt32BE(offset); offset += 4 + lmLen;
  }
  // Image Data 区段
  if (offset + 2 > buf.length) return null;
  const compression = buf.readUInt16BE(offset); offset += 2;
  const height = buf.readUInt32BE(14);  // header: height at offset 14
  const width = buf.readUInt32BE(18);   // header: width at offset 18
  const channels = buf.readUInt16BE(12); // header: channels at offset 12
  const depth = buf.readUInt16BE(22);    // header: depth at offset 22
  if (depth !== 8 && depth !== 16) return null;
  const bytesPerSample = depth / 8;
  if (width === 0 || height === 0 || width > 30000 || height > 30000) return null;
  const pxCount = width * height;
  if (pxCount > 36000000) return null; // 3600 万像素上限：防超大 PSD 解码/渲染 OOM
  const planeSize = pxCount * bytesPerSample;

  // 解码为 RGBA
  const rgba = Buffer.alloc(pxCount * 4);

  if (compression === 0) {
    // Raw: 按通道顺序存储（R平面, G平面, B平面, A平面）
    for (let ch = 0; ch < Math.min(channels, 4); ch++) {
      const chStart = offset + ch * planeSize;
      for (let i = 0; i < pxCount; i++) {
        const byteOff = chStart + i * bytesPerSample;
        if (byteOff < buf.length) {
          rgba[i * 4 + ch] = depth === 16 ? buf[byteOff] : buf[byteOff]; // 16-bit 取高字节
        }
      }
    }
  } else if (compression === 1) {
    // RLE (PackBits): 先读行长度表，再解压数据（PSD 每项 2 字节，PSB 4 字节）
    const rowsPerChannel = height;
    const rowCount = rowsPerChannel * channels;
    const countsStart = offset;
    const rlSize = ver >= 2 ? 4 : 2;
    // 读每行压缩长度
    const rowLengths = [];
    for (let r = 0; r < rowCount; r++) {
      rowLengths.push(rlSize === 4 ? buf.readUInt32BE(countsStart + r * 4) : buf.readUInt16BE(countsStart + r * 2));
    }
    let dataStart = countsStart + rowCount * rlSize;
    // 按通道解压每行（dataOff 全程顺序推进；PSB 行长表 4 字节，PSD 2 字节）
    let dataOff = dataStart;
    for (let ch = 0; ch < Math.min(channels, 4); ch++) {
      for (let r = 0; r < rowsPerChannel; r++) {
        const rowLen = rowLengths[ch * rowsPerChannel + r];
        // PackBits 解压一行
        const row = Buffer.alloc(width);
        let ri = 0;
        let end = Math.min(dataOff + rowLen, buf.length);
        while (dataOff < end && ri < width) {
          const n = buf.readInt8(dataOff++);
          if (n >= 0) {
            // literal: n+1 bytes
            const count = n + 1;
            for (let k = 0; k < count && ri < width && dataOff < end; k++) {
              row[ri++] = buf[dataOff++];
            }
          } else if (n !== -128) {
            // repeat: 1-n times
            const count = 1 - n;
            const val = dataOff < end ? buf[dataOff++] : 0;
            for (let k = 0; k < count && ri < width; k++) {
              row[ri++] = val;
            }
          }
          // n === -128: no-op
        }
        // 写入 RGBA
        for (let x = 0; x < width; x++) {
          rgba[(r * width + x) * 4 + ch] = row[x];
        }
        dataOff = dataStart + rowLengths.slice(0, ch * rowsPerChannel + r + 1).reduce((a, b) => a + b, 0);
      }
    }
  } else if (compression === 2 || compression === 3) {
    // ZIP (deflate): 直接解压整个 Image Data，再按通道平面处理
    const zlib = require('zlib');
    let decompressed;
    try {
      decompressed = zlib.inflateRawSync(buf.slice(offset));
    } catch (e1) {
      try { decompressed = zlib.inflateSync(buf.slice(offset)); } catch (e2) { return null; }
    }
    if (decompressed.length < pxCount * Math.min(channels, 4)) return null;
    // compression 3 = ZIP + prediction（每行每字节是前一字节的增量）
    if (compression === 3) {
      for (let ch = 0; ch < Math.min(channels, 4); ch++) {
        for (let r = 0; r < height; r++) {
          const rowStart = ch * pxCount + r * width;
          for (let x = 1; x < width; x++) {
            decompressed[rowStart + x] = (decompressed[rowStart + x - 1] + decompressed[rowStart + x]) & 0xFF;
          }
        }
      }
    }
    for (let ch = 0; ch < Math.min(channels, 4); ch++) {
      for (let i = 0; i < pxCount; i++) {
        rgba[i * 4 + ch] = decompressed[ch * planeSize + i * bytesPerSample];
      }
    }
  } else {
    return null;
  }

  // 确保 Alpha 通道存在
  if (channels < 4) {
    for (let i = 0; i < pxCount; i++) rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

// —— ZIP 压缩包浏览：列出内容 ——
// ============ 多格式压缩包支持 ============
// 文件名编码解码：优先 UTF-8，有替换字符则回退 GB18030（中文 Windows 常见编码）
function decodeArchiveName(buf) {
  if (!buf || buf.length === 0) return '';
  let bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  // 去掉尾部 NUL 填充（TAR 头按定长字段填充），避免稀释极短名的判断（#10）
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  if (end === 0) return '';
  bytes = bytes.slice(0, end);
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  // 极短名（<=5 字节）：GB18030 双字节序列可能恰好是合法 UTF-8（如 GBK "啊" = B0A1），
  // 两边都解、取"常见字符占比"更高的一侧（#10）；平手取 UTF-8（维持原行为）
  if (bytes.length <= 5) {
    const decode = (enc) => { try { return new TextDecoder(enc, { fatal: false }).decode(bytes); } catch (_) { return null; } };
    const gb = decode('gb18030');
    if (gb && gb !== utf8) {
      const plausible = (s) => {
        const cs = Array.from(s);
        if (!cs.length) return 0;
        let ok = 0;
        for (const ch of cs) {
          const c = ch.codePointAt(0);
          const good = (c >= 0x20 && c <= 0x7e) ||
            (c >= 0xa0 && c <= 0xff && c !== 0xd7 && c !== 0xf7) ||
            (c >= 0x100 && c <= 0x24f) || (c >= 0x370 && c <= 0x4ff) ||
            (c >= 0x3000 && c <= 0x303f) || (c >= 0x3040 && c <= 0x30ff) ||
            (c >= 0x4e00 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) ||
            (c >= 0xff00 && c <= 0xffef);
          if (good) ok++;
        }
        return ok / cs.length;
      };
      if (plausible(gb) > plausible(utf8)) return gb;
    }
    return utf8;
  }
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad === 0) return utf8;
  try {
    return new TextDecoder('gb18030', { fatal: false }).decode(bytes);
  } catch (_) { return utf8; }
}

function detectArchiveFormat(filePath) {
  const ext = path.extname(filePath).toLowerCase().replace('.', '');
  if (ext === 'zip' || ext === 'jar') return 'zip';
  if (ext === 'tar') return 'tar';
  if (ext === 'gz' || ext === 'tgz') return 'gz';
  if (ext === 'rar' || ext === '7z' || ext === 'bz2' || ext === 'xz') return 'sevenzip';
  return null;
}

// TAR 解析器：解析 512 字节文件头（USTAR + GNU 扩展）
function parseTarEntries(buf, stopAt) {
  const entries = [];
  let offset = 0;
  let longName = null; // GNU 长文件名缓冲
  let paxName = null;  // PaxHeaders 真实文件名缓冲
  while (offset + 512 <= buf.length) {
    const header = buf.slice(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) { if (header[i] !== 0) { allZero = false; break; } }
    if (allZero) break;
    // 文件名 (0-99)：编码自适应
    let name = decodeArchiveName(header.slice(0, 100)).replace(/\0.*$/, '');
    // USTAR 前缀 (345-499) 用于长路径
    const prefix = decodeArchiveName(header.slice(345, 500)).replace(/\0.*$/, '');
    if (prefix) name = prefix + '/' + name;
    // 文件大小 (124-135, 八进制)
    const sizeStr = header.slice(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr, 8) || 0;
    // 类型标志 (156)：'5'=目录, '0'/'\0'=普通文件, 'L'=GNU长文件名, 'K'=GNU长链接名, 'x'/'g'=PaxHeaders
    const typeFlag = String.fromCharCode(header[156]);
    const dataStart = offset + 512;
    // GNU 长文件名（type 'L'）：文件名存储在数据区，应用到下一个条目
    if (typeFlag === 'L') {
      longName = decodeArchiveName(buf.slice(dataStart, dataStart + size)).replace(/\0.*$/, '');
      offset = dataStart + Math.ceil(size / 512) * 512;
      continue;
    }
    // PaxHeaders（type 'x'/'g'）：解析 path= 真实文件名，应用到下一个条目
    if (typeFlag === 'x' || typeFlag === 'g') {
      const data = buf.slice(dataStart, dataStart + size);
      const text = decodeArchiveName(data);
      // PaxHeaders 格式: "LENGTH key=value\n" 每行
      for (const line of text.split('\n')) {
        const eqIdx = line.indexOf('=');
        if (eqIdx < 0) continue;
        const spaceIdx = line.indexOf(' ');
        if (spaceIdx < 0 || spaceIdx > eqIdx) continue;
        const key = line.slice(spaceIdx + 1, eqIdx);
        if (key === 'path') {
          paxName = line.slice(eqIdx + 1).replace(/\r$/, '');
        }
      }
      offset = dataStart + Math.ceil(size / 512) * 512;
      continue;
    }
    // 应用 GNU 长文件名或 PaxHeaders 真实文件名
    if (longName) { name = longName; longName = null; }
    if (paxName) { name = paxName; paxName = null; }
    const isDir = typeFlag === '5' || name.endsWith('/');
    if (name !== '.' && name !== './' && name !== '' && !name.startsWith('PaxHeaders.')) {
      entries.push({ name: name, size: isDir ? 0 : size, type: isDir ? 'dir' : 'file', dataOffset: dataStart });
      // 命中目标条目即停止解析（stopAt，#16）：避免大 TAR 全量扫描
      if (stopAt && name === stopAt && !isDir) return entries;
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function extractTarEntry(buf, entryPath) {
  const norm = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const entries = parseTarEntries(buf, norm);
  const target = entries.find(e => e.name === norm && e.type === 'file');
  if (!target) throw new Error('entry not found: ' + entryPath);
  // 越界校验：声明 size 超出实际缓冲区时 Buffer.slice 会静默截断 → 无声数据损坏，显式拒绝
  if (target.dataOffset + target.size > buf.length) throw new Error('corrupted archive: entry size out of range');
  return buf.slice(target.dataOffset, target.dataOffset + target.size);
}

// 7z CLI 集成（RAR / 7Z / 其他 7z 支持的格式）
let _7zExeCache;
function get7zExe() {
  if (_7zExeCache) return _7zExeCache;
  const known = ['C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe'];
  for (const p of known) { try { if (fs.existsSync(p)) return (_7zExeCache = p); } catch (_) {} }
  // 自定义安装路径：查 PATH（#18），找不到给出明确错误而非静默 spawn ENOENT
  try {
    const which = spawnSync('where', ['7z'], { encoding: 'utf8', windowsHide: true });
    if (which.status === 0) {
      const hit = String(which.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0];
      if (hit) return (_7zExeCache = hit);
    }
  } catch (_) {}
  throw new Error('未找到 7z.exe，请安装 7-Zip 或将其加入 PATH');
}

function run7z(args) {
  return new Promise((resolve, reject) => {
    const exe = get7zExe();
    const proc = spawn(exe, args, { windowsHide: true });
    const chunks = [], errChunks = [];
    proc.stdout.on('data', d => chunks.push(d));
    proc.stderr.on('data', d => errChunks.push(d));
    proc.on('close', code => {
      // 7z exit code 1 = warning (非致命)
      if (code !== 0 && code !== 1) return reject(new Error('7z exit ' + code + ': ' + Buffer.concat(errChunks).toString('utf-8')));
      resolve(Buffer.concat(chunks));
    });
    proc.on('error', reject);
  });
}

async function list7zEntries(filePath) {
  const out = await run7z(['l', '-slt', '-y', filePath]);
  // 7z 输出在中文 Windows 下可能是 GBK/GB18030 编码
  const text = decodeArchiveName(out);
  const entries = [];
  // ---------- 只在头部和条目之间出现一次；条目之间用空行分隔
  const sepIdx = text.indexOf('----------');
  const afterSep = sepIdx >= 0 ? text.slice(sepIdx + 10) : text;
  // 按空行分隔条目（兼容 \r\n 和 \n）
  const sections = afterSep.split(/\r?\n\s*\r?\n/);
  for (const section of sections) {
    const lines = section.split(/\r?\n/);
    let p = '', size = 0, isDir = false;
    for (const line of lines) {
      if (line.startsWith('Path = ')) p = line.slice(7);
      else if (line.startsWith('Size = ')) size = parseInt(line.slice(7)) || 0;
      else if (line.startsWith('Attributes = ')) isDir = line.slice(13, 14) === 'D';
    }
    if (p) entries.push({ name: p, size: isDir ? 0 : size, type: isDir ? 'dir' : 'file' });
  }
  return entries;
}

async function extract7zEntry(filePath, entryPath) {
  // -spd: 禁用通配符匹配（entryPath 含 * ? 时按字面处理）; -y: 假设全部提示为是; --: 终止选项解析（防 entryPath 以 - 开头被当选项）
  const out = await run7z(['x', filePath, '-so', '-spd', '-y', '--', entryPath]);
  if (!out.length) {
    // 空输出：区分"真实空文件"与"条目不存在"（-spd 后通配符不再匹配会静默给出空输出）
    const entries = await list7zEntries(filePath);
    const norm = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!entries.some(e => e.name.replace(/\\/g, '/') === norm && e.type === 'file')) {
      throw new Error('entry not found: ' + entryPath);
    }
  }
  return out;
}

// 统一提取接口：按格式分发
async function extractEntryFromArchive(filePath, entryPath) {
  const format = detectArchiveFormat(filePath);
  if (!format) throw new Error('unsupported archive format');
  if (format === 'zip') {
    const buf = await fs.promises.readFile(filePath);
    const zip = await JSZip.loadAsync(buf);
    const target = zip.file(entryPath);
    if (!target) throw new Error('entry not found: ' + entryPath);
    return await target.async('nodebuffer');
  }
  if (format === 'tar') {
    const buf = await fs.promises.readFile(filePath);
    return extractTarEntry(buf, entryPath);
  }
  if (format === 'gz') {
    const buf = await fs.promises.readFile(filePath);
    const decompressed = zlib.gunzipSync(buf);
    if (decompressed.length >= 262 && decompressed.slice(257, 262).toString('ascii') === 'ustar') {
      return extractTarEntry(decompressed, entryPath);
    }
    // 单文件 GZ：虚拟条目名为去除 .gz/.tgz 后缀的文件名，须精确匹配（否则会把整个解压内容错发给任意请求）
    const baseName = path.basename(filePath).replace(/\.t?gz$/i, '') || 'content';
    if (entryPath.replace(/\\/g, '/') !== baseName) throw new Error('entry not found: ' + entryPath);
    return decompressed; // 单文件 GZ
  }
  if (format === 'sevenzip') {
    return await extract7zEntry(filePath, entryPath);
  }
  throw new Error('unsupported archive format');
}

// 平铺条目 → 虚拟目录树（共用逻辑）
function buildArchiveItems(rawEntries, subdir) {
  const items = [];
  const seen = {};
  for (const entry of rawEntries) {
    const norm = entry.name.replace(/\\/g, '/');
    if (subdir && !norm.startsWith(subdir + '/')) continue;
    const rel = subdir ? norm.slice(subdir.length + 1) : norm;
    const seg = rel.split('/')[0];
    if (!seg || seg === '.' || seg === '..' || seen[seg]) continue;
    seen[seg] = true;
    const isDir = entry.type === 'dir' || rel.endsWith('/') || rel.indexOf('/') > 0;
    const fullPath = subdir ? subdir + '/' + seg : seg;
    items.push({ name: seg, type: isDir ? 'dir' : 'file', entry: isDir ? fullPath + '/' : fullPath, size: isDir ? 0 : (entry.size || 0) });
  }
  items.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh', { numeric: true });
  });
  return items;
}

async function archiveList(res, q, cfg) {
  const file = resolveAllowedPath(q.path, cfg, { trashRead: true });
  const s = await fs.promises.stat(file);
  if (!s.isFile()) throw new Error('not a file');
  const format = detectArchiveFormat(file);
  if (!format) throw new Error('unsupported archive format');
  const subdir = (q.subdir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  let rawEntries = [];
  if (format === 'zip') {
    const buf = await fs.promises.readFile(file);
    const zip = await JSZip.loadAsync(buf);
    for (const name of Object.keys(zip.files)) {
      const entry = zip.files[name];
      const norm = name.replace(/\\/g, '/');
      rawEntries.push({ name: norm, size: entry._data ? entry._data.uncompressedSize : 0, type: (entry.dir || norm.endsWith('/')) ? 'dir' : 'file' });
    }
  } else if (format === 'tar') {
    const buf = await fs.promises.readFile(file);
    rawEntries = parseTarEntries(buf).map(e => ({ name: e.name, size: e.size, type: e.type }));
  } else if (format === 'gz') {
    const buf = await fs.promises.readFile(file);
    let decompressed;
    try { decompressed = zlib.gunzipSync(buf); } catch (e) { throw new Error('gzip decompress failed: ' + e.message); }
    if (decompressed.length >= 262 && decompressed.slice(257, 262).toString('ascii') === 'ustar') {
      rawEntries = parseTarEntries(decompressed).map(e => ({ name: e.name, size: e.size, type: e.type }));
    } else {
      const baseName = path.basename(file).replace(/\.t?gz$/i, '') || 'content';
      rawEntries = [{ name: baseName, size: decompressed.length, type: 'file' }];
    }
  } else if (format === 'sevenzip') {
    rawEntries = await list7zEntries(file);
  }
  const items = buildArchiveItems(rawEntries, subdir);
  sendJson(res, 200, { ok: true, subdir: subdir, items });
}

// 活动内容（浏览器可当文档执行的类型）：顶层导航到 /api/raw /api/archive-extract 会以应用
// 同源执行任意脚本并伪造文件管理 API 调用（安全审查 F3，2026-11-19）。
// 处置：html/xhtml/js/mjs/xml/mht → 强制 attachment（UI 预览走 fetch/textContent，不受影响）；
//       svg 保留 inline（<img> 缩略图需要）；活动内容一律加 CSP sandbox（导航渲染禁脚本）
const ACTIVE_CONTENT_ATTACH = new Set(['html', 'htm', 'xhtml', 'js', 'mjs', 'xml', 'mht', 'mhtml']);
function applyActiveContentGuard(headers, ext) {
  const e = String(ext || '').replace(/^\./, '').toLowerCase();
  if (e === 'svg' || ACTIVE_CONTENT_ATTACH.has(e)) headers['Content-Security-Policy'] = 'sandbox';
  if (ACTIVE_CONTENT_ATTACH.has(e)) {
    const d = headers['Content-Disposition'];
    // 显式下载（dl=1）已带 filename：保留不覆盖（2026-11-19 修 F3 回归——此前 dl 分支也被
    // 压成裸 attachment，下载出来丢了原始文件名）
    if (d && d.indexOf('attachment') === 0) return;
    headers['Content-Disposition'] = (d && d.indexOf('inline') === 0) ? ('attachment' + d.slice(6)) : 'attachment';
  }
}

// —— 多格式压缩包提取单个文件 ——
async function archiveExtract(req, res, q, cfg) {
  const file = resolveAllowedPath(q.path, cfg, { trashRead: true });
  const dl = q.download === '1' || q.download === 'true';
  if (isRecycleChild(file) && dl) {
    return sendJson(res, 403, { ok: false, error: 'recycle bin items cannot be downloaded' });
  }
  const entry = String(q.entry || '');
  if (!entry) throw new Error('missing entry');
  const data = await extractEntryFromArchive(file, entry);
  // 猜测 MIME：复用 getMime 全量表（#15，此前独立简表缺 20+ 种类型）
  const mime = getMime(path.extname(entry).toLowerCase().slice(1));
  const disp = dl
    ? 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(path.basename(entry))
    : 'inline; filename="' + path.basename(entry).replace(/[^\x20-\x7e]/g, '_') + '"; filename*=UTF-8\'\'' + encodeURIComponent(path.basename(entry));
  const headers = {
    'Content-Type': mime,
    'Content-Length': data.length,
    'Content-Disposition': disp
  };
  if (!dl) applyActiveContentGuard(headers, path.extname(entry));   // 预览活动内容防护；显式下载保持 attachment
  res.writeHead(200, headers);
  res.end(data);
}
// —— PPT (OLE2) 文本提取：扫描二进制中的 UTF-16LE / ASCII 文本串 ——
function extractPptText(buf) {
  const strings = [];
  const MIN_LEN = 4;

  // 扫描 UTF-16LE 文本（中文、英文混排）
  let text = '';
  for (let i = 0; i < buf.length - 1; i += 2) {
    const code = buf.readUInt16LE(i);
    const isPrintable =
      (code >= 0x20 && code <= 0x7e) ||   // ASCII
      (code >= 0xa0 && code <= 0xff) ||   // Latin-1
      (code >= 0x3000 && code <= 0x9fff) || // CJK
      (code >= 0xff00 && code <= 0xffef) || // Fullwidth
      code === 0x0a || code === 0x0d;
    if (isPrintable) {
      text += String.fromCharCode(code);
    } else {
      if (text.length >= MIN_LEN) strings.push(text.trim());
      text = '';
    }
  }
  if (text.length >= MIN_LEN) strings.push(text.trim());

  // 去重 + 过滤噪声（纯数字/符号、单行重复）
  const seen = new Set();
  const filtered = strings.filter(s => {
    if (!s || s.length < MIN_LEN) return false;
    // 过滤纯二进制噪声：要求至少 50% 可读字符
    let readable = 0;
    for (const ch of s) {
      const c = ch.charCodeAt(0);
      if ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x4e00 && c <= 0x9fff)) readable++;
    }
    if (readable / s.length < 0.5) return false;
    if (seen.has(s)) return false;
    seen.add(s);
    return true;
  });

  return filtered.length > 0 ? [filtered.join('\n')] : ['(未能提取文本内容，请用系统程序打开)'];
}

// —— 文件缩略图 /api/thumb（2026-11-16）：文件列表图标用低清小图（64px 长边）——
// PSD/PSB 复用内嵌 JPEG 提取（资源区段在文件头部，只读头 32MB）；
// AI/EPS 尽力提取（PDF 兼容型扫内嵌 JPEG / DOS EPS 头取 TIFF 预览转 JPEG，.eps 同族）；
// 图片走 GDI+ 缩放（PowerShell System.Drawing）存 cacheDir/thumbs（键含 mtime+size）；
// svg 原样回传（浏览器自缩放）。提不出缩略图回 404，前端保留原图标。
const THUMB_EDGE = 64;

function readHead(file, n) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const got = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally { try { fs.closeSync(fd); } catch {} }
}

function readTail(file, n, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const got = fs.readSync(fd, buf, 0, n, Math.max(0, size - n));
    return buf.subarray(0, got);
  } finally { try { fs.closeSync(fd); } catch {} }
}

// EPSI ASCII 预览（Adobe TN 5002 / Ghostscript ps2epsi 生成器同源语义）：
// %%BeginPreview: 宽 高 位深 行数，随后行数条 % 开头 hex 注释行（每行 ≤40 字节、行内无填充、
// 行序自顶向下，行间字节连续）；极性 0=白、最大值=黑（ps2epsi 注释 "EPSI 00 is white"）。
// 位深 1/2/4/8 灰阶、24=RGB。解码成 RGBA 返回 { rgba, w, h }，解析失败/数据不足返回 null。
function extractEpsiPreview(buf) {
  const winLen = Math.min(buf.length, 16 * 1048576);
  const win = buf.subarray(0, winLen).toString('latin1');
  const m = /%%BeginPreview:\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/.exec(win);
  if (!m) return null;
  const w = +m[1], h = +m[2], depth = +m[3], lines = +m[4];
  if (!(w >= 1 && h >= 1 && w <= 8192 && h <= 8192 && lines >= 1 && lines <= 400000)) return null;
  if (depth !== 1 && depth !== 2 && depth !== 4 && depth !== 8 && depth !== 24) return null;
  const rowBytes = depth === 24 ? w * 3 : Math.ceil(w * depth / 8);
  const need = rowBytes * h;
  if (need > 32 * 1048576) return null;
  // 逐行收 hex（顺带丢 %、空白、CR），凑满 need 字节；先跳过表头行尾，第一圈才开始收数据行
  const data = Buffer.alloc(need);
  let got = 0, nib = -1;
  let pos = m.index + m[0].length;
  const firstEol = win.indexOf('\n', pos);
  if (firstEol < 0) return null;
  pos = firstEol + 1;
  for (let n = 0; n < lines && got < need; n++) {
    let eol = win.indexOf('\n', pos);
    if (eol < 0) eol = winLen;
    for (let i = pos; i < eol && got < need; i++) {
      const c = win.charCodeAt(i);
      const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
      if (v < 0) continue;
      if (nib < 0) nib = v;
      else { data[got++] = (nib << 4) | v; nib = -1; }
    }
    pos = eol + 1;
  }
  if (got < need) return null;
  const rgba = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (depth === 24) {
        const p = y * rowBytes + x * 3;
        rgba[o] = 255 - data[p];
        rgba[o + 1] = 255 - data[p + 1];
        rgba[o + 2] = 255 - data[p + 2];
      } else if (depth === 8) {
        rgba[o] = rgba[o + 1] = rgba[o + 2] = 255 - data[y * rowBytes + x];
      } else {
        const per = 8 / depth;
        const b = data[y * rowBytes + Math.floor(x / per)];
        const shift = 8 - depth * ((x % per) + 1);
        const v = (b >> shift) & ((1 << depth) - 1);
        const g = 255 - Math.round(v * 255 / ((1 << depth) - 1));
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
      }
    }
  }
  return { rgba, w, h };
}

// 扫描内嵌 JPEG（SOI..EOI）；小于 1KB 的碎片（图标噪声）跳过继续找
function scanFirstJpeg(buf) {
  const sig = Buffer.from([0xFF, 0xD8, 0xFF]);
  let p = 0;
  while (p < buf.length) {
    const soi = buf.indexOf(sig, p);
    if (soi < 0) return null;
    let end = -1;
    for (let i = soi + 3; i + 1 < buf.length; i++) {
      if (buf[i] === 0xFF && buf[i + 1] === 0xD9) { end = i + 2; break; }
    }
    if (end < 0) return null;
    if (end - soi >= 1024) return buf.subarray(soi, end);
    p = end;
  }
  return null;
}

// DOS EPS 二进制头：magic(4)=C5 D0 D3 C6 + 5 组 uint32 偏移/长度 + uint16 校验，
// TIFF 预览偏移/长度在第 20~27 字节；字节序双向验证（TIFF 魔数 II*/MM* 对得上才算）。
// file 可选：TIFF 落在 head 之外（大 EPS 头只读 4MB）时按需范围读，防真文件提取断链
function extractEpsTiff(head, file) {
  if (head.length < 30) return null;
  if (!(head[0] === 0xC5 && head[1] === 0xD0 && head[2] === 0xD3 && head[3] === 0xC6)) return null;
  for (const be of [true, false]) {
    const off = be ? head.readUInt32BE(20) : head.readUInt32LE(20);
    const len = be ? head.readUInt32BE(24) : head.readUInt32LE(24);
    if (off <= 0 || len <= 24 || len > 20 * 1048576) continue;
    let tif;
    if (off + len <= head.length) tif = head.subarray(off, off + len);
    else if (file) {
      try {
        const fd = fs.openSync(file, 'r');
        const b = Buffer.alloc(len);
        const n = fs.readSync(fd, b, 0, len, off);
        fs.closeSync(fd);
        if (n === len) tif = b;
      } catch {}
    }
    if (!tif) continue;
    const sig = tif.subarray(0, 4);
    const tiff = (sig[0] === 0x49 && sig[1] === 0x49 && sig[2] === 0x2A && sig[3] === 0x00) ||
                 (sig[0] === 0x4D && sig[1] === 0x4D && sig[2] === 0x00 && sig[3] === 0x2A);
    if (tiff) return tif;
  }
  return null;
}

// PSD raw RGB 缩略图（8BIM 1033/1036，format 1）：BGR 底行在前、行宽 widthBytes
function extractPsdRawThumb(buf) {
  if (buf.length < 30) return null;
  if (buf[0] !== 0x38 || buf[1] !== 0x42 || buf[2] !== 0x50 || buf[3] !== 0x53) return null;
  let offset = 26;
  try {
    const cmLen = buf.readUInt32BE(offset); offset += 4 + cmLen;
    const irLen = buf.readUInt32BE(offset);
    const end = Math.min(offset + 4 + irLen, buf.length);
    offset += 4;
    while (offset + 12 < end) {
      if (buf[offset] !== 0x38 || buf[offset + 1] !== 0x42 || buf[offset + 2] !== 0x49 || buf[offset + 3] !== 0x4D) break;
      offset += 4;
      const resourceId = buf.readUInt16BE(offset); offset += 2;
      const nameLen = buf[offset];
      offset += 1 + nameLen;
      if ((nameLen + 1) % 2 !== 0) offset++;
      if (offset + 4 > end) break;
      const dataSize = buf.readUInt32BE(offset); offset += 4;
      if ((resourceId === 0x0409 || resourceId === 0x040C) && offset + 24 <= end) {
        const format = buf.readUInt32BE(offset);
        if (format === 1) {
          const w = buf.readUInt32BE(offset + 4), h = buf.readUInt32BE(offset + 8);
          const wbytes = buf.readUInt32BE(offset + 12), total = buf.readUInt32BE(offset + 16);
          if (w > 0 && h > 0 && w <= 4096 && h <= 4096 && wbytes >= w * 3 && wbytes * h <= 64 * 1048576) {
            // 像素区必须裁在资源载荷边界内：total 字段可能虚大，越界续读=跨资源垃圾噪点
            const payloadEnd = Math.min(offset + dataSize, end);
            const pixEnd = Math.min(offset + 24 + Math.min(total || wbytes * h, wbytes * h), payloadEnd);
            const pix = buf.subarray(offset + 24, pixEnd);
            // 载荷不足整幅 = 不是真 raw（可能是带前缀的 JPEG 变体），弃用防噪点
            if (pix.length >= wbytes * h) return { w, h, wbytes, pix };
          }
        }
      }
      offset += dataSize;
      if (dataSize % 2 !== 0) offset++;
    }
  } catch {}
  return null;
}

// PSD 1033/1036 资源载荷内 JPEG 扫描（缩略图专用变体兜底）：
// 真实文件变体实证：fmt=1 但载荷实为 JPEG（4 字节前缀 + FFD8..FFD9）。
// 只给 /api/thumb 管线用；预览窗格（officePreview）走 extractPsdThumbnail 原逻辑，严禁混用。
function extractPsdThumbVariant(buf) {
  if (buf.length < 26) return null;
  if (buf[0] !== 0x38 || buf[1] !== 0x42 || buf[2] !== 0x50 || buf[3] !== 0x53) return null;
  let offset = 26;
  if (offset + 4 > buf.length) return null;
  const colorModeLen = buf.readUInt32BE(offset);
  offset += 4 + colorModeLen;
  if (offset + 4 > buf.length) return null;
  const resourcesLen = buf.readUInt32BE(offset);
  offset += 4;
  const resourcesEnd = Math.min(offset + resourcesLen, buf.length);
  while (offset + 12 < resourcesEnd) {
    if (buf[offset] !== 0x38 || buf[offset + 1] !== 0x42 || buf[offset + 2] !== 0x49 || buf[offset + 3] !== 0x4D) break;
    offset += 4;
    const resourceId = buf.readUInt16BE(offset);
    offset += 2;
    const nameLen = buf[offset];
    offset += 1 + nameLen;
    if ((nameLen + 1) % 2 !== 0) offset++;
    if (offset + 4 > buf.length) break;
    const dataSize = buf.readUInt32BE(offset);
    offset += 4;
    if (resourceId === 0x0409 || resourceId === 0x040C) {
      const payloadEnd = Math.min(offset + dataSize, buf.length);
      const found = scanFirstJpeg(buf.subarray(offset, payloadEnd));
      if (found) return found;
    }
    offset += dataSize;
    if (dataSize % 2 !== 0) offset++;
  }
  return null;
}

// %BeginPhotoshop: <len> ... %EndPhotoshop（EPS 内嵌 Photoshop 图像资源块，hex 文本）
// → 8BIM 资源缓冲（可再走 PSD 缩略图链）。行首 '%' 前缀/空白剔除后按 hex 解码。
function extractBeginPhotoshop(buf) {
  const marker = buf.indexOf('%BeginPhotoshop');
  if (marker < 0) return null;
  const dataStart = buf.indexOf(0x0A, marker);
  const end = buf.indexOf('%EndPhotoshop', dataStart > 0 ? dataStart : marker);
  if (dataStart < 0 || end < 0 || end - dataStart > 64 * 1048576) return null;
  const seg = buf.subarray(dataStart + 1, end);
  let hex = '';
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if ((c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)) hex += String.fromCharCode(c);
  }
  hex = hex.slice(0, hex.length - (hex.length % 2));
  if (hex.length < 32) return null;
  const dec = Buffer.from(hex, 'hex');
  if (dec.length < 16) return null;
  if (dec[0] !== 0x38 || dec[1] !== 0x42 || dec[2] !== 0x49 || dec[3] !== 0x4D) return null;
  // 包一层最小 PSD 文件壳（头 26 + ColorMode len 4 + 资源 len 4），
  // 让 extractPsdThumbnail / extractPsdRawThumb 等 PSD 布局解析器直接可用
  const wrap = Buffer.alloc(34);
  wrap.write('8BPS', 0, 'latin1');
  wrap.writeUInt16BE(1, 4);
  wrap.writeUInt16BE(3, 12); wrap.writeUInt32BE(1, 14); wrap.writeUInt32BE(1, 18);
  wrap.writeUInt16BE(8, 22); wrap.writeUInt16BE(3, 24);
  wrap.writeUInt32BE(0, 26);             // Color Mode Data 长度 0
  wrap.writeUInt32BE(dec.length, 30);    // Image Resources 长度 = 资源块全长
  return Buffer.concat([wrap, dec]);
}

// RGBA（顶行在前）→ 24bpp BMP（底行在前、行 4 字节对齐），给 GDI+ 当中间格式
function rgbaToBmp(rgba, w, h) {
  const rowRaw = w * 3;
  const pad = (4 - rowRaw % 4) % 4;
  const rowSz = rowRaw + pad;
  const dataSz = rowSz * h;
  const bmp = Buffer.alloc(54 + dataSz);
  bmp.write('BM', 0);
  bmp.writeUInt32LE(54 + dataSz, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(w, 18);
  bmp.writeInt32LE(h, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(dataSz, 34);
  for (let y = 0; y < h; y++) {
    const srcY = h - 1 - y;
    let o = 54 + y * rowSz;
    for (let x = 0; x < w; x++) {
      const s = (srcY * w + x) * 4;
      bmp[o++] = rgba[s + 2]; bmp[o++] = rgba[s + 1]; bmp[o++] = rgba[s];
    }
  }
  return bmp;
}

// raw RGB 缩略图（BGR 底行在前）→ RGBA（顶行在前）
function rawThumbToRgba(raw) {
  const w = raw.w, h = raw.h, wbytes = raw.wbytes, pix = raw.pix;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * wbytes;
    for (let x = 0; x < w; x++) {
      const s = src + x * 3, d = (y * w + x) * 4;
      rgba[d] = pix[s + 2]; rgba[d + 1] = pix[s + 1]; rgba[d + 2] = pix[s]; rgba[d + 3] = 255;
    }
  }
  return { rgba: rgba, w: w, h: h };
}

// raw RGB 缩略图（BGR 底行在前）→ BMP（备用桥接）
function rawThumbToBmp(raw) {
  const r = rawThumbToRgba(raw);
  return rgbaToBmp(r.rgba, r.w, r.h);
}

// JPEG 缩略图/预览转码（默认 q75、不放大；edge 默认 THUMB_EDGE 64px，预览窗格传大 edge 与高 q92）。
// 四级链：worker 池并行 GDI+ 解码（默认 q75）→ 内联 GDI+ FFI（默认 q75）→ jimp 纯 JS（支持自定义 quality）→
// PowerShell GDI+ 兜底（支持自定义 quality）。成功写 outFile 返回 true。
async function gdiThumb(srcFile, outFile, edge, quality) {
  const q = (quality && quality >= 10 && quality <= 100) ? Math.round(quality) : 75;
  if (q === 75) {
    const pool = thumbPool();
    if (pool && await pool.decode(srcFile, outFile, edge)) return true;
    if (gdiFfiThumb(srcFile, outFile, edge)) return true;
  }
  try {
    const im = await Jimp.fromBuffer(fs.readFileSync(srcFile), JIMP_DECODE_OPTS);
    await writeThumbJpeg(im, outFile, edge, q);
    return true;
  } catch (e) {
    return gdiFallback(srcFile, outFile, edge, q);
  }
}

// raw 像素直喂（PSD raw RGB / 合成图桥接 / EPSI 位图，免 BMP 转码）；RGBA 顶行在前
async function gdiThumbRgba(rgba, w, h, outFile, edge, quality) {
  const q = (quality && quality >= 10 && quality <= 100) ? Math.round(quality) : 75;
  try {
    await writeThumbJpeg(new Jimp({ data: Buffer.from(rgba), width: w, height: h }), outFile, edge, q);
    return true;
  } catch (e) { return false; }
}

// 解码选项：jpeg-js 有 decompression-bomb 内存/分辨率上限，按本机服务端放开
const JIMP_DECODE_OPTS = { 'image/jpeg': { maxMemoryUsageInMB: 1024, maxResolutionInMP: 100 } };

// 等比缩放到 edge（默认 THUMB_EDGE）内（不放大）→ JPEG 写盘（默认 q75）
async function writeThumbJpeg(im, outFile, edge, quality) {
  const EDGE = edge || THUMB_EDGE;
  const q = (quality && quality >= 10 && quality <= 100) ? Math.round(quality) : 75;
  const w = im.width, h = im.height;
  if (w > EDGE || h > EDGE) {
    const nw = w >= h ? EDGE : Math.max(1, Math.round(w * EDGE / h));
    const nh = w >= h ? Math.max(1, Math.round(h * EDGE / w)) : EDGE;
    im.resize({ w: nw, h: nh });
  }
  const buf = await im.getBuffer('image/jpeg', { quality: q });
  fs.writeFileSync(outFile, buf);
}

// PowerShell GDI+ 兜底（sharp 不支持的输入格式）。EncodedCommand 传脚本（路径引号/特殊
// 字符零注入），异步子进程 + 15s 强杀（Bun.spawn，同 listShares 模式）；成功写 outFile 返回 true
async function gdiFallback(srcFile, outFile, edge, quality) {
  const s = String(srcFile).replace(/'/g, "''");
  const o = String(outFile).replace(/'/g, "''");
  const q = (quality && quality >= 10 && quality <= 100) ? Math.round(quality) : 75;
  const ps = [
    'Add-Type -AssemblyName System.Drawing',
    "$src = New-Object System.Drawing.Bitmap('" + s + "')",
    '$max = ' + (edge || THUMB_EDGE),
    '$w = $src.Width; $h = $src.Height',
    'if ($w -lt 1 -or $h -lt 1) { exit 1 }',
    'if ($w -le $max -and $h -le $max) { $nw = $w; $nh = $h } elseif ($w -ge $h) { $nw = $max; $nh = [Math]::Max(1, [int]($h * $max / $w)) } else { $nh = $max; $nw = [Math]::Max(1, [int]($w * $max / $h)) }',
    '$dst = New-Object System.Drawing.Bitmap($nw, $nh)',
    '$g = [System.Drawing.Graphics]::FromImage($dst)',
    '$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '$g.DrawImage($src, 0, 0, $nw, $nh)',
    '$g.Dispose(); $src.Dispose()',
    "$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }",
    '$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)',
    '$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]' + q + ')',
    "$dst.Save('" + o + "', $enc, $ep)",
    '$dst.Dispose()'
  ].join('\n');
  try {
    const enc = Buffer.from(ps, 'utf16le').toString('base64');
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', enc],
      { windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'ignore', 'ignore'] });
    const killTimer = setTimeout(() => { try { proc.kill(); } catch {} }, 15000);
    const code = await new Promise((resolve) => {
      proc.once('error', () => resolve(-1));
      proc.once('close', (c) => resolve(c));
    });
    clearTimeout(killTimer);
    return code === 0 && fs.existsSync(outFile);
  } catch (e) { return false; }
}

// PowerShell WinRT PDF 首页渲染（Windows.Data.Pdf，系统自带组件、零第三方依赖）。
// LoadFromStreamAsync 走 AsTask 桥（PS5.1 实证可用）；RenderToStreamAsync 的 await 桥
// RCW 转型不可用，完成信号改用输出流长度稳定判据（6×50ms 不变 + PNG 魔数校验）。
// 输出 PNG 到 outPng，成功返回 true；EncodedCommand 传脚本 + 20s 强杀（gdiFallback 同款）。
async function pdfFallback(srcFile, outPng) {
  const s = String(srcFile).replace(/'/g, "''");
  const o = String(outPng).replace(/'/g, "''");
  const ps = [
    'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
    '$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]',
    "$gt = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 })[0]",
    'function Await($t, $r) { $a = $gt.MakeGenericMethod($r); $n = $a.Invoke($null, @($t)); $n.Wait(-1) | Out-Null; $n.Result }',
    "$b = [System.IO.File]::ReadAllBytes('" + s + "')",
    '$ms = New-Object System.IO.MemoryStream(,$b)',
    '$ra = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)',
    '$doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromStreamAsync($ra)) ([Windows.Data.Pdf.PdfDocument])',
    'if ($doc.PageCount -lt 1) { exit 1 }',
    '$page = $doc.GetPage(0)',
    '$sz = $page.Size',
    '$opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions',
    '$opts.DestinationWidth = [uint32]512',
    '$opts.DestinationHeight = [uint32]([Math]::Max(1, [Math]::Round(512 * $sz.Height / $sz.Width)))',
    '$out = New-Object System.IO.MemoryStream',
    '$ora = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($out)',
    '$op = $page.RenderToStreamAsync($ora, $opts)',
    '$deadline = (Get-Date).AddSeconds(15)',
    '$last = -1; $stable = 0',
    'while ((Get-Date) -lt $deadline) { $len = $out.Length; if ($len -gt 0 -and $len -eq $last) { $stable++; if ($stable -ge 6) { break } } else { $stable = 0 }; $last = $len; Start-Sleep -Milliseconds 50 }',
    'if ($out.Length -lt 24) { exit 1 }',
    "$out.Position = 0; [System.IO.File]::WriteAllBytes('" + o + "', $out.ToArray())",
    'exit 0'
  ].join('\n');
  try {
    const enc = Buffer.from(ps, 'utf16le').toString('base64');
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', enc],
      { windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'ignore', 'ignore'] });
    const killTimer = setTimeout(() => { try { proc.kill(); } catch {} }, 20000);
    const code = await new Promise((resolve) => {
      proc.once('error', () => resolve(-1));
      proc.once('close', (c) => resolve(c));
    });
    clearTimeout(killTimer);
    if (code !== 0 || !fs.existsSync(outPng)) return false;
    const h = fs.readFileSync(outPng);
    return h.length >= 24 && h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4E && h[3] === 0x47;
  } catch (e) { return false; }
}

// —— Ghostscript（AGPL，独立进程、-dSAFER 沙箱、30s 强杀；聚合作用分发，许可随包）——
// 探测链：FIN_GS_PATH 显式路径（off=禁用）→ INSTALL_DIR\gs → exe 旁 gs\ → PATH → Program Files\gs
let _gsExeCache;
function findGsExe() {
  if (_gsExeCache !== undefined) return _gsExeCache;
  _gsExeCache = null;
  const env = process.env.FIN_GS_PATH;
  if (env === 'off' || env === '0') return null;
  if (env && env !== 'auto') {
    try { if (fs.existsSync(env)) return (_gsExeCache = env); } catch (_) {}
  }
  const cands = [path.join(INSTALL_DIR, 'gs', 'bin', 'gswin64c.exe')];
  if (SELF_DIR) cands.push(path.join(SELF_DIR, 'gs', 'bin', 'gswin64c.exe'));
  for (const p of cands) { try { if (fs.existsSync(p)) return (_gsExeCache = p); } catch (_) {} }
  try {
    const r = spawnSync('where', ['gswin64c'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const line = String(r.stdout || '').split(/\r?\n/).map(s => s.trim()).find(s => /gswin64c\.exe$/i.test(s));
    if (line && fs.existsSync(line)) return (_gsExeCache = line);
  } catch (_) {}
  try {
    for (const base of ['C:\\Program Files\\gs', 'C:\\Program Files (x86)\\gs']) {
      if (!fs.existsSync(base)) continue;
      for (const d of fs.readdirSync(base).sort().reverse()) {
        const p = path.join(base, d, 'bin', 'gswin64c.exe');
        if (fs.existsSync(p)) return (_gsExeCache = p);
      }
    }
  } catch (_) {}
  return null;
}

// 嵌入的 gs-min.zip 首次解包到 INSTALL_DIR\gs（一次性，之后走探测缓存）
async function ensureGs() {
  let exe = findGsExe();
  if (exe) return exe;
  if (typeof EMBEDDED_GS_ZIP_B64 !== 'string' || EMBEDDED_GS_ZIP_B64.length < 64) return null;
  try {
    const zip = await JSZip.loadAsync(Buffer.from(EMBEDDED_GS_ZIP_B64, 'base64'));
    const dest = path.join(INSTALL_DIR, 'gs');
    // zip-slip 防护（2026-11-19 安全审查 N4，对齐 extractAllOp.writeEntry）：条目必须落在
    // INSTALL_DIR\gs 内，拒绝 .. 段/盘符前缀/越级名——嵌入 zip 不豁免（构建投毒或测试钩子
    // 替换 zip 时同样兜住）。先全量校验再落盘（all-or-nothing）：任一违规抛错整包中止
    // （外层 catch 归 null，fail-closed），不产生半套解包；JSZip loadAsync 已把 / 风格
    // .. 段钳到包根，此处补拦反斜杠形态与盘符前缀（win32 path.join 遇盘符绝对段会跳出）
    const entries = [];
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      // 条目形如 gs/bin/x、gs/Resource/y：剥掉 gs/ 前缀落到 INSTALL_DIR\gs\
      const rel = name.replace(/\//g, path.sep).replace(/^gs[\\\/]/, '');
      const relSafe = String(rel).replace(/^[\\/]+/, '');
      if (!relSafe || /^[a-zA-Z]:/.test(relSafe) || /(^|[\\/])\.\.([\\/]|$)/.test(relSafe)) {
        throw new Error('unsafe gs entry: ' + name);
      }
      entries.push([relSafe, entry]);
    }
    for (const [relSafe, entry] of entries) {
      const out = path.join(dest, relSafe);
      const dir = path.dirname(out);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(out, Buffer.from(await entry.async('uint8array')));
    }
    _gsExeCache = undefined;
    return findGsExe();
  } catch (e) { return null; }
}

// Ghostscript 渲染 EPS/PS 首页 → PNG。targetEdge=目标长边像素（按 %%BoundingBox 自适应 -r）。
async function gsFallback(srcFile, outPng, targetEdge) {
  const exe = await ensureGs();
  if (!exe) return false;
  let r = 150;
  try {
    const head = readHead(srcFile, 256 * 1024).toString('latin1');
    const m = /%%BoundingBox:\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)/.exec(head);
    if (m) {
      const w = Math.max(1, +m[3] - +m[1]), h = Math.max(1, +m[4] - +m[2]);
      r = Math.min(600, Math.max(36, Math.round(72 * (targetEdge || 1200) / Math.max(w, h))));
    }
  } catch {}
  try {
    const proc = Bun.spawn([exe, '-dSAFER', '-dNOPAUSE', '-dBATCH', '-dEPSCrop', '-sDEVICE=png16m',
      '-dGraphicsAlphaBits=4', '-dTextAlphaBits=4', '-r' + r, '-sOutputFile=' + outPng, String(srcFile)],
      { stdout: 'ignore', stderr: 'ignore', windowsHide: true });
    const killTimer = setTimeout(() => { try { proc.kill(); } catch {} }, 30000);
    const code = await proc.exited;
    clearTimeout(killTimer);
    if (code !== 0 || !fs.existsSync(outPng)) return false;
    const h = fs.readFileSync(outPng);
    return h.length >= 24 && h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4E && h[3] === 0x47;
  } catch (e) { return false; }
}

function sendImageFile(res, file, mime, extra, req) {
  const buf = fs.readFileSync(file);
  const headers = Object.assign({
    'Content-Type': mime,
    'Content-Length': buf.length,
    'Cache-Control': 'private, max-age=86400'
  }, extra || {});
  if (req && req.headers && req.headers.origin && requestOriginAllowed(req)) {
    headers['Access-Control-Allow-Origin'] = req.headers.origin;
    headers['Vary'] = 'Origin';
  }
  res.writeHead(200, headers);
  res.end(buf);
}

const _thumbInflight = new Map();
async function thumbFile(reqOrRes, resOrQ, qOrCfg, maybeCfg) {
  // 兼容 (req, res, q, cfg) 与旧签名 (res, q, cfg)
  let req = null, res, q, cfg;
  if (maybeCfg !== undefined) {
    req = reqOrRes; res = resOrQ; q = qOrCfg; cfg = maybeCfg;
  } else {
    res = reqOrRes; q = resOrQ; cfg = qOrCfg;
  }
  const file = resolveAllowedPath(q.path, cfg, {});
  // 快捷方式图标分支（2026-11-18）：.lnk 不在黑名单时继承目标原图标；在黑名单 → 全面封禁走统一拦截
  if (isLnkPath(file)) return await shortcutIconOp(res, file, cfg);   // 封禁语义由其内部 selfCheck 统一给出
  const chk = checkExtension(file, cfg);
  if (!chk.ok) return sendJson(res, 403, { ok: false, error: chk.reason });
  const st = await fs.promises.stat(file);
  if (!st.isFile()) throw new Error('not a file');
  const ext = path.extname(file).toLowerCase();
  const MIME = { '.svg': 'image/svg+xml', '.webp': 'image/webp', '.avif': 'image/avif', '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.bmp': 'image/bmp', '.ico': 'image/x-icon' };

  // 可选高清 edge 参数（默认 THUMB_EDGE=64，保持既有列表缓存键与性能完全不变；允许 64..512）
  const rawEdge = parseInt(q && q.edge, 10);
  const edge = (Number.isFinite(rawEdge) && rawEdge >= 64) ? Math.min(512, rawEdge) : THUMB_EDGE;
  const customEdge = edge !== THUMB_EDGE;
  const recThumb = (fn) => recordThumbCache(cfg, fn, file, st.mtimeMs, st.size, edge, customEdge);

  // svg 原样回传（浏览器自缩放），限 2MB；CSP sandbox 禁文档渲染执行（<img> 不受影响）（安全审查 F3）
  if (ext === '.svg') {
    if (st.size > 2 * 1048576) return sendJson(res, 404, { ok: false, error: 'too large' });
    return sendImageFile(res, file, MIME[ext], { 'Content-Security-Policy': 'sandbox', 'X-Thumb-Cache': 'RAW' }, req);
  }

  const tdir = path.join(cfg.cacheDir, 'thumbs');
  if (!fs.existsSync(tdir)) fs.mkdirSync(tdir, { recursive: true });
  const cacheKeySrc = customEdge
    ? (file.toLowerCase() + '|' + st.mtimeMs + '|' + st.size + '|' + edge)
    : (file.toLowerCase() + '|' + st.mtimeMs + '|' + st.size);
  const key = crypto.createHash('sha1').update(cacheKeySrc).digest('hex').slice(0, customEdge ? 24 : 20);
  const outFile = path.join(tdir, key + '.jpg');
  if (fs.existsSync(outFile)) {
    recThumb(path.win32.basename(outFile));
    return sendImageFile(res, outFile, 'image/jpeg', { 'X-Thumb-Cache': 'HIT' }, req);
  }

  const ik = outFile.toLowerCase();
  let task = _thumbInflight.get(ik);
  if (!task) {
    task = (async () => {
      const writeSrcOrScaled = async (jpgBuf) => {
        if (!customEdge) {
          fs.writeFileSync(outFile, jpgBuf);
          return true;
        }
        const dim = getJpegDimensions(jpgBuf);
        const maxAllowed = Math.max(edge * 2, 512);
        if (!dim || (dim.w <= maxAllowed && dim.h <= maxAllowed)) {
          fs.writeFileSync(outFile, jpgBuf);
          return true;
        }
        const tmpSrc = outFile + '.src.jpg';
        try {
          fs.writeFileSync(tmpSrc, jpgBuf);
          return await gdiThumb(tmpSrc, outFile, edge);
        } finally {
          try { fs.unlinkSync(tmpSrc); } catch {}
        }
      };

      // PSD/PSB：先只读头 64 字节定位 Image Resources，避免 SMB 共享盘盲读 64MB
      if (ext === '.psd' || ext === '.psb') {
        let fh = null;
        try {
          fh = await fs.promises.open(file, 'r');
          const resBuf = await readPsdResourcesBuf(fh, st.size);
          if (resBuf) {
            const thumb = extractPsdServerStyleJpeg(resBuf) || extractPsdThumbnail(resBuf);
            if (thumb && thumb.length >= 16 && thumb[0] === 0xFF && thumb[1] === 0xD8) {
              if (await writeSrcOrScaled(thumb)) return true;
            }
            const raw = extractPsdRawThumb(resBuf);
            if (raw) {
              const rr = rawThumbToRgba(raw);
              if (await gdiThumbRgba(rr.rgba, rr.w, rr.h, outFile, edge)) return true;
            }
            const vjpg = extractPsdThumbVariant(resBuf);
            if (vjpg && await writeSrcOrScaled(vjpg)) return true;
          }
          // 合成图兜底（无内嵌缩略图的 PSD/PSB）：仅小文件且压缩为 raw/RLE 才读全文件
          if (st.size <= 128 * 1048576) {
            try {
              const head = await fh.readFile();
              let off = 26;
              const cmL = head.readUInt32BE(off); off += 4 + cmL;
              const irL = head.readUInt32BE(off); off += 4 + irL;
              let lmL = head.readUInt32BE(off); off += 4 + lmL;
              if (head.readUInt16BE(4) >= 2) { lmL = Number(head.readBigUInt64BE(off - 4)); off += 4 + lmL; }
              const comp0 = head.readUInt16BE(off);
              if (comp0 <= 1) {
                const comp = extractPsdComposite(head);
                if (comp && comp.width > 0 && comp.height > 0 && comp.width * comp.height <= 20000000) {
                  if (await gdiThumbRgba(comp.rgba, comp.width, comp.height, outFile, edge)) return true;
                }
              }
            } catch {}
          }
          return false;
        } finally {
          if (fh) { try { await fh.close(); } catch {} }
        }
      }

      const head = readHead(file, (ext === '.ai' || ext === '.eps') ? 4 * 1048576 : 64 * 1048576);

      // AI/EPS 多级兜底：DOS EPS 头 TIFF 预览 → PDF 兼容段内嵌 JPEG → 全文扫 JPEG → EPSI ASCII 位图 → WinRT PDF / GS
      if (ext === '.ai' || ext === '.eps') {
        const tif = extractEpsTiff(head, file);
        if (tif && tif.length < 20 * 1048576) {
          const tifTmp = path.join(tdir, key + '.tif');
          fs.writeFileSync(tifTmp, tif);
          const ok = await gdiThumb(tifTmp, outFile, edge);
          try { fs.unlinkSync(tifTmp); } catch {}
          if (ok) return true;
        }
        let scanBufs;
        if (st.size <= 16 * 1048576) scanBufs = [readHead(file, st.size)];
        else scanBufs = [readTail(file, 12 * 1048576, st.size), head];
        for (const b of scanBufs) {
          const psBlock = extractBeginPhotoshop(b);
          if (!psBlock) continue;
          const th = extractPsdServerStyleJpeg(psBlock) || extractPsdThumbnail(psBlock);
          if (th && th.length >= 16 && th[0] === 0xFF && th[1] === 0xD8) {
            if (await writeSrcOrScaled(th)) return true;
          }
          const raw = extractPsdRawThumb(psBlock);
          if (raw) {
            const rr = rawThumbToRgba(raw);
            if (await gdiThumbRgba(rr.rgba, rr.w, rr.h, outFile, edge)) return true;
          }
        }
        for (const b of scanBufs) {
          const jpg = scanFirstJpeg(b);
          if (jpg) { if (await writeSrcOrScaled(jpg)) return true; }
        }
        for (const b of scanBufs) {
          const epsi = extractEpsiPreview(b);
          if (epsi && await gdiThumbRgba(epsi.rgba, epsi.w, epsi.h, outFile, edge)) return true;
        }
        if (head.length >= 5 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 && head[4] === 0x2D) {
          const pdfTmp = path.join(tdir, key + '.pv.png');
          let ok = false;
          if (await pdfFallback(file, pdfTmp)) {
            ok = await gdiThumb(pdfTmp, outFile, edge);
          }
          try { fs.unlinkSync(pdfTmp); } catch {}
          if (ok) return true;
        }
        if (head.length >= 2 && head[0] === 0x25 && head[1] === 0x21) {
          const gsTmp = path.join(tdir, key + '.pv.gs.png');
          let ok = false;
          if (await gsFallback(file, gsTmp, customEdge ? edge : 512)) {
            ok = await gdiThumb(gsTmp, outFile, edge);
          }
          try { fs.unlinkSync(gsTmp); } catch {}
          if (ok) return true;
        }
        return false;
      }

      // 普通图片：GDI+ 按 edge 缩放（200MB 以上不缩）
      if (st.size <= 200 * 1048576 && await gdiThumb(file, outFile, edge)) return true;
      return false;
    })().finally(() => { _thumbInflight.delete(ik); });
    _thumbInflight.set(ik, task);
  }
  const ok = await task;
  if (ok && fs.existsSync(outFile)) {
    recThumb(path.win32.basename(outFile));
    return sendImageFile(res, outFile, 'image/jpeg', { 'X-Thumb-Cache': 'MISS' }, req);
  }
  if (ext === '.ai' || ext === '.eps') return sendJson(res, 404, { ok: false, error: 'no embedded preview' });
  if (MIME[ext] && st.size < 2 * 1048576) return sendImageFile(res, file, MIME[ext], { 'X-Thumb-Cache': 'RAW' }, req);
  return sendJson(res, 404, { ok: false, error: 'no thumbnail' });
}

async function officePreview(res, q, cfg) {
  // 支持 :: 虚拟路径（压缩包内文件）
  let file, buf;
  const zipSep = String(q.path || '').indexOf('::');
  if (zipSep > 0) {
    const archivePath = q.path.substring(0, zipSep);
    const entry = q.path.substring(zipSep + 2);
    file = resolveAllowedPath(archivePath, cfg, { trashRead: true });
    buf = await extractEntryFromArchive(file, entry);
    if (!buf) throw new Error('entry not found: ' + entry);
  } else {
    file = resolveAllowedPath(q.path, cfg, { trashRead: true });
    const s = await fs.promises.stat(file);
    if (!s.isFile()) throw new Error('not a file');
    buf = await fs.promises.readFile(file);
  }
  const ext = path.extname(zipSep > 0 ? q.path.substring(zipSep + 2) : file).toLowerCase();

  if (ext === '.docx') {
    const r = await mammoth.convertToHtml({ buffer: buf });
    return sendJson(res, 200, { ok: true, type: 'html', html: r.value, ext: 'docx' });
  }

  if (ext === '.doc') {
    try {
      const extractor = new WordExtractor();
      const doc = await extractor.extract(buf);
      const text = doc.getBody();
      const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const html = '<pre style="white-space:pre-wrap;font-family:sans-serif;line-height:1.8;max-width:100%">' + escaped + '</pre>';
      return sendJson(res, 200, { ok: true, type: 'html', html, ext: 'doc' });
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: 'DOC parse error: ' + e.message });
    }
  }

  if (ext === '.xlsx' || ext === '.xls') {
    const wb = XLSX.read(buf, { type: 'buffer' });
    const sheets = {};
    for (const name of wb.SheetNames) {
      sheets[name] = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
    }
    return sendJson(res, 200, { ok: true, type: 'xlsx', sheets, names: wb.SheetNames, ext: 'xlsx' });
  }

  if (ext === '.pptx') {
    const zip = await JSZip.loadAsync(buf);
    const slideFiles = Object.keys(zip.files)
      .filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => {
        const na = parseInt(a.match(/slide(\d+)/)[1], 10);
        const nb = parseInt(b.match(/slide(\d+)/)[1], 10);
        return na - nb;
      });
    const slides = [];
    for (const sf of slideFiles) {
      const xml = await zip.files[sf].async('string');
      const texts = [];
      const re = /<a:t[^>]*>([^<]*)<\/a:t>/g;
      let m;
      while ((m = re.exec(xml)) !== null) {
        if (m[1].trim()) texts.push(m[1]);
      }
      slides.push(texts.join(' '));
    }
    return sendJson(res, 200, { ok: true, type: 'pptx', slides, ext: 'pptx' });
  }

  if (ext === '.ppt') {
    try {
      // PPT (OLE2) 无现成 JS 解析库，从二进制扫描提取文本
      const slides = extractPptText(buf);
      return sendJson(res, 200, { ok: true, type: 'pptx', slides, ext: 'ppt' });
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: 'PPT parse error: ' + e.message });
    }
  }

  // —— AI / EPS 文件：优先矢量 PDF 整页预览 → 高清位图转码（2400px q92）/ 合成大图 ——
  if (ext === '.ai' || ext === '.eps') {
    // ① 现代 AI 文件 (CS+) 是 PDF 兼容格式：优先整页矢量 PDF 渲染，最清晰
    if (buf.length >= 5 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2D) {
      return sendJson(res, 200, { ok: true, type: 'pdf', ext });
    }
    const tdir = path.join(cfg.cacheDir, 'thumbs');
    if (!fs.existsSync(tdir)) fs.mkdirSync(tdir, { recursive: true });
    const ckey = crypto.createHash('sha1').update(String(q.path) + '|' + buf.length).digest('hex').slice(0, 20);
    const pvJpg = path.join(tdir, ckey + '.pv.hd.jpg');
    const note = ext === '.eps' ? 'EPS 高清预览（完整内容请用 Illustrator 打开）' : 'AI 高清预览（完整内容请用 Illustrator 打开）';
    const showPv = () => sendJson(res, 200, {
      ok: true, type: 'image',
      dataUrl: 'data:image/jpeg;base64,' + pv.toString('base64'),
      note, ext
    });
    // 源文件字节 → 高清 JPEG（最大 2400px、质量 92，不压成低清缩略图）缓存 .pv.hd.jpg
    const transcodePv = async (bytes, suffix) => {
      const srcTmp = path.join(tdir, ckey + suffix);
      try {
        fs.writeFileSync(srcTmp, bytes);
        if (await gdiThumb(srcTmp, pvJpg, 2400, 92) && fs.existsSync(pvJpg)) return fs.readFileSync(pvJpg);
      } catch {}
      try { fs.unlinkSync(srcTmp); } catch {}
      return null;
    };
    let pv = null;
    if (fs.existsSync(pvJpg)) {
      try { pv = fs.readFileSync(pvJpg); } catch (e) { pv = null; }
      if (pv) recordThumbCache(cfg, path.win32.basename(pvJpg), String(q.path), 0, buf.length);
    } else {
      // ② DOS EPS 二进制头 TIFF 预览（Illustrator 8 及更早/导出 EPS 常见）
      const tif = extractEpsTiff(buf, zipSep > 0 ? null : file);
      if (tif && tif.length < 20 * 1048576) pv = await transcodePv(tif, '.pv.tif');
    }
    if (pv && pv.length) return showPv();

    // ③ %BeginPhotoshop 8BIM 资源块（优先全分辨率合成大图 → 1036 高清内嵌 JPEG → raw RGB）→ 内嵌 JPEG 扫描 → EPSI ASCII 位图
    {
      const psBlock = extractBeginPhotoshop(buf);
      if (psBlock) {
        const psComp = extractPsdComposite(psBlock);
        if (psComp && psComp.width > 0 && psComp.height > 0 && psComp.width * psComp.height <= 36000000) {
          if (psComp.width * psComp.height <= 12000000) {
            return sendJson(res, 200, {
              ok: true, type: 'raw-image',
              width: psComp.width, height: psComp.height,
              data: psComp.rgba.toString('base64'),
              note, ext
            });
          }
          try {
            if (await gdiThumbRgba(psComp.rgba, psComp.width, psComp.height, pvJpg, 2400, 92) && fs.existsSync(pvJpg)) {
              pv = fs.readFileSync(pvJpg);
              recordThumbCache(cfg, path.win32.basename(pvJpg), String(q.path), 0, buf.length);
            }
          } catch {}
        }
        if (!pv) {
          const th = extractPsdServerStyleJpeg(psBlock) || extractPsdThumbnail(psBlock);
          if (th && th.length >= 16 && th[0] === 0xFF && th[1] === 0xD8) pv = await transcodePv(th, '.pv.ps.jpg');
        }
        if (!pv) {
          const raw = extractPsdRawThumb(psBlock);
          if (raw) {
            const rr = rawThumbToRgba(raw);
            try {
              if (await gdiThumbRgba(rr.rgba, rr.w, rr.h, pvJpg, 2048, 92) && fs.existsSync(pvJpg)) {
                pv = fs.readFileSync(pvJpg);
                recordThumbCache(cfg, path.win32.basename(pvJpg), String(q.path), 0, buf.length);
              }
            } catch {}
          }
        }
      }
      if (!pv) {
        const jpg = scanFirstJpeg(buf);
        if (jpg) pv = await transcodePv(jpg, '.pv.src.jpg');
      }
      if (!pv) {
        const epsi = extractEpsiPreview(buf);
        if (epsi) {
          try {
            if (await gdiThumbRgba(epsi.rgba, epsi.w, epsi.h, pvJpg, 2048, 92) && fs.existsSync(pvJpg)) {
              pv = fs.readFileSync(pvJpg);
              recordThumbCache(cfg, path.win32.basename(pvJpg), String(q.path), 0, buf.length);
            }
          } catch {}
        }
      }
    }
    if (pv && pv.length) return showPv();

    // ④ %!PS-Adobe 头：Ghostscript 高清渲染（1600px → 2400px q92 JPEG）；无 gs 维持明确提示
    if (buf.length >= 2 && buf[0] === 0x25 && buf[1] === 0x21) {
      const gsSrc = path.join(tdir, ckey + '.pv.gs.src');
      const gsTmp = path.join(tdir, ckey + '.pv.gs.png');
      let ok = false;
      try {
        fs.writeFileSync(gsSrc, buf);
        ok = await gsFallback(gsSrc, gsTmp, 1600);
        if (ok) ok = await gdiThumb(gsTmp, pvJpg, 2400, 92);
      } catch {}
      try { fs.unlinkSync(gsSrc); } catch {}
      try { fs.unlinkSync(gsTmp); } catch {}
      if (ok && fs.existsSync(pvJpg)) {
        pv = fs.readFileSync(pvJpg);
        recordThumbCache(cfg, path.win32.basename(pvJpg), String(q.path), 0, buf.length);
        return showPv();
      }
      return sendJson(res, 200, { ok: true, type: 'fallback', message: (ext === '.eps' ? 'PostScript 格式 EPS 文件，需用 Illustrator 打开' : 'PostScript 格式 AI 文件，需用 Illustrator 打开'), ext });
    }
  }

  // —— PSD / PSB 右侧预览：优先全分辨率合成大图 → 极端不可解时降级 1036 高清预览 → raw RGB / 内嵌兜底 ——
  if (ext === '.psd' || ext === '.psb') {
    const tdir2 = path.join(cfg.cacheDir, 'thumbs');
    if (!fs.existsSync(tdir2)) fs.mkdirSync(tdir2, { recursive: true });
    const ckey2 = crypto.createHash('sha1').update(String(q.path) + '|' + buf.length).digest('hex').slice(0, 20);
    const out2 = path.join(tdir2, ckey2 + '.pv.hd.jpg');

    // ① 最高优先：全分辨率合成大图（Raw / RLE / ZIP 压缩均支持）
    const composite = (buf.length <= 300 * 1048576) ? extractPsdComposite(buf) : null;
    if (composite && composite.width > 0 && composite.height > 0) {
      const px = composite.width * composite.height;
      if (px <= 12000000) {
        // ≤1200 万像素：直接无损全分辨率 canvas 渲染
        return sendJson(res, 200, {
          ok: true, type: 'raw-image',
          width: composite.width, height: composite.height,
          data: composite.rgba.toString('base64'),
          note: 'PSD 全分辨率合成大图预览（图层内容请用 Photoshop 打开）',
          ext
        });
      }
      // 1200 万 ~ 3600 万像素：转 2400px q92 高清合成大图，避免超大 RGBA JSON 卡顿
      try {
        if (!fs.existsSync(out2)) await gdiThumbRgba(composite.rgba, composite.width, composite.height, out2, 2400, 92);
        if (fs.existsSync(out2)) {
          recordThumbCache(cfg, path.win32.basename(out2), String(q.path), 0, buf.length, 2400, true);
          return sendJson(res, 200, {
            ok: true, type: 'image',
            dataUrl: 'data:image/jpeg;base64,' + fs.readFileSync(out2).toString('base64'),
            note: 'PSD 高清合成大图预览（图层内容请用 Photoshop 打开）',
            ext
          });
        }
      } catch {}
      // 若 GDI/Jimp 转码不可用，仍直接返回原合成图
      return sendJson(res, 200, {
        ok: true, type: 'raw-image',
        width: composite.width, height: composite.height,
        data: composite.rgba.toString('base64'),
        note: 'PSD 全分辨率合成大图预览（图层内容请用 Photoshop 打开）',
        ext
      });
    }

    // ② 合成层无法解码时（如 32-bit / 超大文件）：优先提取 1036 高清内嵌预览（非 1033 小缩略图）
    const hdThumb = extractPsdServerStyleJpeg(buf);
    if (hdThumb && hdThumb.length >= 16 && hdThumb[0] === 0xFF && hdThumb[1] === 0xD8) {
      return sendJson(res, 200, {
        ok: true, type: 'image',
        dataUrl: 'data:image/jpeg;base64,' + hdThumb.toString('base64'),
        note: 'PSD 高清预览（图层内容请用 Photoshop 打开）',
        ext
      });
    }
    // ③ raw RGB 预览资源兜底（PSB 常见）→ 高清 2048px q92
    const raw = extractPsdRawThumb(buf);
    if (raw) {
      const rr = rawThumbToRgba(raw);
      try {
        if (!fs.existsSync(out2)) await gdiThumbRgba(rr.rgba, rr.w, rr.h, out2, 2048, 92);
        if (fs.existsSync(out2)) {
          recordThumbCache(cfg, path.win32.basename(out2), String(q.path), 0, buf.length, 2048, true);
          return sendJson(res, 200, {
            ok: true, type: 'image',
            dataUrl: 'data:image/jpeg;base64,' + fs.readFileSync(out2).toString('base64'),
            note: 'PSD 预览图（图层内容请用 Photoshop 打开）',
            ext
          });
        }
      } catch {}
    }
    // ④ 最末级兜底：原 extractPsdThumbnail
    const thumb = extractPsdThumbnail(buf);
    if (thumb && thumb.length >= 16 && thumb[0] === 0xFF && thumb[1] === 0xD8) {
      return sendJson(res, 200, {
        ok: true, type: 'image',
        dataUrl: 'data:image/jpeg;base64,' + thumb.toString('base64'),
        note: 'PSD 缩略图预览（完整内容请用 Photoshop 打开）',
        ext
      });
    }
    throw new Error('cannot extract image from PSD (ver=' + buf.readUInt16BE(4) + ' depth=' + buf.readUInt16BE(22) + ' ch=' + buf.readUInt16BE(12) + ' w=' + buf.readUInt32BE(18) + ' h=' + buf.readUInt32BE(14) + ' len=' + buf.length + ')');
  }

  // —— 浏览器无法直显的位图（TIFF/HEIC/TGA 等）：GDI+ 高清转码 JPEG 预览（2400px q92）——
  if (['.tif', '.tiff', '.heic', '.heif', '.tga'].includes(ext)) {
    const tdir3 = path.join(cfg.cacheDir, 'thumbs');
    if (!fs.existsSync(tdir3)) fs.mkdirSync(tdir3, { recursive: true });
    const ckey3 = crypto.createHash('sha1').update(String(q.path) + '|' + buf.length).digest('hex').slice(0, 20);
    const pvJpg3 = path.join(tdir3, ckey3 + '.pv.hd.jpg');
    if (!fs.existsSync(pvJpg3)) {
      const srcTmp = path.join(tdir3, ckey3 + '.pv.src');
      try {
        fs.writeFileSync(srcTmp, buf);
        await gdiThumb(srcTmp, pvJpg3, 2400, 92);
      } catch {}
      try { fs.unlinkSync(srcTmp); } catch {}
    }
    if (fs.existsSync(pvJpg3)) {
      recordThumbCache(cfg, path.win32.basename(pvJpg3), String(q.path), 0, buf.length, 2400, true);
      return sendJson(res, 200, {
        ok: true, type: 'image',
        dataUrl: 'data:image/jpeg;base64,' + fs.readFileSync(pvJpg3).toString('base64'),
        note: '高清转码预览（完整内容请用系统看图工具打开）', ext
      });
    }
    return sendJson(res, 200, { ok: true, type: 'fallback', message: '无法解码该图片格式，请用系统看图工具打开', ext });
  }

  throw new Error('unsupported office format: ' + ext);
}

function streamFile(req, res, q, cfg) {
  return new Promise(async (resolve, reject) => {
    try {
      const file = resolveAllowedPath(q.path, cfg, { trashRead: true });
      const st = await fs.promises.stat(file);
      if (!st.isFile()) throw new Error('not a file');

      const ext  = path.win32.extname(file).toLowerCase().slice(1);
      const mime = getMime(ext);
      const dl   = q.download === '1' || q.download === 'true';
      if (dl && isRecycleChild(file)) {
        sendJson(res, 403, { ok: false, error: 'recycle bin items cannot be downloaded' });
        return resolve();
      }
      const fname = path.win32.basename(file);

      const headers = {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache'
      };
      if (dl) {
        headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(fname);
      } else {
        const asciiName = fname.replace(/[^\x20-\x7e]/g, '_');
        headers['Content-Disposition'] = "inline; filename=\"" + asciiName + "\"; filename*=UTF-8''" + encodeURIComponent(fname);
      }
      applyActiveContentGuard(headers, ext);   // 活动内容强制下载（安全审查 F3）

      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (m) {
          let start = m[1] ? parseInt(m[1], 10) : 0;
          let end   = m[2] ? parseInt(m[2], 10) : st.size - 1;
          if (isNaN(start)) start = 0;
          if (isNaN(end) || end >= st.size) end = st.size - 1;
          if (start > end || start >= st.size) {
            res.writeHead(416, { 'Content-Range': 'bytes */' + st.size });
            res.end();
            return resolve();
          }
          headers['Content-Range']  = 'bytes ' + start + '-' + end + '/' + st.size;
          headers['Content-Length'] = end - start + 1;
          res.writeHead(206, headers);
          const rs = fs.createReadStream(file, { start, end });
          rs.on('error', reject);
          rs.on('end', resolve);
          res.on('close', () => { rs.destroy(); resolve(); }); // 客户端中断时销毁流，避免挂住连接
          rs.pipe(res);
          return;
        }
      }

      headers['Content-Length'] = st.size;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') { res.end(); return resolve(); }
      const rs = fs.createReadStream(file);
      rs.on('error', reject);
      rs.on('end', resolve);
      res.on('close', () => { rs.destroy(); resolve(); }); // 客户端中断时销毁流，避免挂住连接
      rs.pipe(res);
    } catch (e) { reject(e); }
  });
}

function getMime(ext) {
  const m = {
    txt: 'text/plain; charset=utf-8',
    html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'application/javascript; charset=utf-8',
    mjs: 'application/javascript; charset=utf-8',
    json: 'application/json; charset=utf-8',
    xml: 'application/xml; charset=utf-8',
    svg: 'image/svg+xml',
    md: 'text/markdown; charset=utf-8',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', jfif: 'image/jpeg',
    apng: 'image/apng', tif: 'image/tiff', tiff: 'image/tiff', avif: 'image/avif',
    heic: 'image/heic', heif: 'image/heif', dib: 'image/bmp', jp2: 'image/jp2',
    gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon',
    mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska',
    mov: 'video/quicktime', avi: 'video/x-msvideo',
    mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac',
    m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac',
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
    zip: 'application/zip', '7z': 'application/x-7z-compressed',
    rar: 'application/vnd.rar', gz: 'application/gzip', tar: 'application/x-tar'
  };
  return m[ext] || 'application/octet-stream';
}

async function mkdirOp(res, data, cfg) {
  const dir = resolveAllowedPath(data.path, cfg);
  const name = String(data.name || '').trim();
  if (!name || /[\\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || isDosDeviceName(name)) {
    throw new Error('invalid folder name');
  }
  const full = path.win32.join(dir, name);
  await fs.promises.mkdir(full);
  indexWrite(full);   // 库同步
  sendJson(res, 200, { ok: true, path: full });
}

async function mkfileOp(res, data, cfg) {
  const dir = resolveAllowedPath(data.path, cfg);
  const name = String(data.name || '').trim();
  if (!name || /[\\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name) || isDosDeviceName(name)) {
    throw new Error('invalid file name');
  }
  const full = resolveAllowedPath(path.win32.join(dir, name), cfg);
  // 扩展名黑名单前置（2026-11-18 定正）：.lnk 在黑名单 → 新建快捷方式同样封禁，跟随配置放行/封禁
  const extCheck = checkExtension(full, cfg);
  if (!extCheck.ok) return sendJson(res, 403, { ok: false, error: extCheck.reason });
  // —— 新建菜单"快捷方式"专用流：仅允许 .lnk 且带用户指定目标 ——
  const shortcutTarget = data.shortcutTarget ? String(data.shortcutTarget).trim() : '';
  if (shortcutTarget) {
    if (path.win32.extname(name).toLowerCase() !== '.lnk') return sendJson(res, 400, { ok: false, error: 'shortcut must be .lnk' });
    if (shortcutTarget.length > 2000 || /[\x00-\x1f]/.test(shortcutTarget)) return sendJson(res, 400, { ok: false, error: 'invalid shortcut target' });
    if (fs.existsSync(full)) return sendJson(res, 409, { ok: false, error: 'file exists' });
    await createShortcutLnk(full, shortcutTarget);
    indexWrite(full);   // 库同步
    return sendJson(res, 200, { ok: true, path: full });
  }
  // —— 与 Windows 同源：按 ShellNew 注册的创建方式生成新文件（模板拷贝/初始数据/创建命令/空文件），绝不覆盖已存在文件 ——
  const types = await getNewFileTypes();
  const ext = path.win32.extname(name).toLowerCase();
  const t = types.find(x => x.ext === ext) || null;
  if (t && t.kind === 'template' && t.template) {
    const tpl = expandEnvVars(t.template);
    if (fs.existsSync(tpl)) {
      await fs.promises.copyFile(tpl, full, fs.constants.COPYFILE_EXCL);
    } else {
      await fs.promises.writeFile(full, '', { flag: 'wx' });
    }
  } else if (t && t.kind === 'data' && t.data) {
    await fs.promises.writeFile(full, Buffer.from(t.data, 'base64'), { flag: 'wx' });
  } else if (t && t.kind === 'command' && t.command) {
    if (fs.existsSync(full)) throw new Error('file exists');
    await createViaShellNewCommand(t.command, full);
  } else {
    await fs.promises.writeFile(full, '', { flag: 'wx' });   // 已存在则报错，绝不覆盖
  }
  indexWrite(full);   // 库同步
  sendJson(res, 200, { ok: true, path: full });
}

// —— ShellNew 新建文件辅助 ——
function expandEnvVars(s) {
  return String(s).replace(/%([^%]+)%/g, (m, k) => {
    const v = process.env[k] != null ? process.env[k] : process.env[k.toUpperCase()];
    return v != null ? v : m;
  });
}

function parseCommandLine(line) {
  // CommandLineToArgvW 风格简单分词（双引号包裹成单参数，引号本身剥离）
  const args = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { inQ = !inQ; continue; }
    if (!inQ && (ch === ' ' || ch === '\t')) { if (cur !== '') { args.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur !== '') args.push(cur);
  return args;
}

async function createViaShellNewCommand(commandLine, fullPath) {
  // 与 Windows 行为一致：执行注册表里的创建命令，%1 = 新文件路径。
  // 直接按 argv 启动目标程序（不经 cmd shell），%1 只作独立参数传入，杜绝命令注入面。
  try {
    const argv = parseCommandLine(expandEnvVars(commandLine))
      .map(a => /%1/i.test(a) ? a.replace(/%1/gi, fullPath) : a);
    if (argv.length && argv[0]) {
      Bun.spawn([argv[0], ...argv.slice(1)], { windowsHide: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    }
  } catch (e) { /* 启动失败走兜底 */ }
  for (let i = 0; i < 30; i++) {   // 等命令把文件建出来（最多 3 秒）
    if (fs.existsSync(fullPath)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  await fs.promises.writeFile(fullPath, '', { flag: 'wx' }).catch(() => {});   // 兜底：空文件
}

async function createShortcutLnk(fullPath, target) {
  // WScript.Shell COM 生成真正的 .lnk；脚本经 -EncodedCommand 传递（UTF-16LE base64），
  // 目标字符串只做 PS 单引号转义，不经过任何 shell 解析，杜绝命令注入面。
  const esc = (s) => String(s).replace(/'/g, "''");
  const script = "$ErrorActionPreference='Stop'\n"
    + "$w=New-Object -ComObject WScript.Shell\n"
    + "$sc=$w.CreateShortcut('" + esc(fullPath) + "')\n"
    + "$sc.TargetPath='" + esc(target) + "'\n"
    + "$sc.Save()";
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    { windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'ignore', 'ignore'] });
  await new Promise((resolve) => {
    proc.once('error', resolve);
    proc.once('close', resolve);
  });
  if (!fs.existsSync(fullPath)) throw new Error('shortcut create failed');
}

// —— 快捷方式追溯（2026-11-18）：.lnk 不再一刀切拒绝，解析真实目标按目标类型/策略处理 —— //
function isLnkPath(p) {
  return path.win32.extname(String(p || '').replace(/[. ]+$/, '')).toLowerCase() === '.lnk';
}

// .lnk 二进制兜底解析（2026-11-18 v2，客户案例驱动）：部分网络盘/NAS/资源管理器生成的快捷
// 方式 COM 读回 TargetPath 为空（目标只存 ItemIDList/非常规块）；解析 LinkInfo/环境变量块的
// 结构化路径，再扫内嵌 UNC/盘符字符串救回。候选按【可靠度】排序而非“最长获胜”：
//   结构化 LinkInfo 拼接/ExpString(Unicode) > UTF-16LE 扫描（中文路径真身）> ANSI 扫描 >
//   latin1 容错扫描（GBK 断串 mojibake，垫底）；与 .lnk 同名的目标加权（共享空间.lnk
//   → ...\共享空间）。长垃圾不再抢戏（客户症状：中文 ANSI 断串 + 长垃圾赢真路径）。
function parseLnkCandidates(lnkPath) {
  const out = [];
  const push = (s, rank) => {
    const t = String(s || '').trim().replace(/\//g, '\\');
    if (t.length < 4 || t.length > 520) return;
    if (!/^[\\/]{2}/.test(t) && !/^[a-z]:[\\\/]/i.test(t) && !/^[a-z][a-z0-9+.-]*:/i.test(t)) return;  // UNC/盘符/URL
    out.push({ t, rank });
  };
  // ANSI 字节串按系统 ANSI 码页存盘（中文系统=GBK），latin1 直读=断串乱码。追加一份 GBK
  // 解码孪生候选（+5 微加权）同台竞逐，真身由候选选择的实存校验裁决（2026-12-18 中文目标修）
  const push2 = (s, rank) => {
    push(s, rank);
    const raw = String(s || '');
    if (raw && /[^\x00-\x7f]/.test(raw)) {
      try {
        const g = new TextDecoder('gbk').decode(Buffer.from(raw, 'latin1'));
        if (g && g !== raw) push(g, rank + 5);
      } catch {}
    }
  };
  try {
    const buf = fs.readFileSync(lnkPath);
    if (buf.length < 76 || buf.readUInt32LE(0) !== 0x4C) return [];
    const flags = buf.readUInt32LE(20);
    const readAnsiZ = (off) => {
      if (!off || off < 0 || off >= buf.length) return '';
      const end = buf.indexOf(0, off);
      return buf.slice(off, end < 0 ? buf.length : end).toString('latin1');
    };
    const readUtf16Z = (off) => {
      if (!off || off < 0 || off + 2 > buf.length) return '';
      let end = off;
      while (end + 1 < buf.length && !(buf[end] === 0 && buf[end + 1] === 0)) end += 2;
      return buf.subarray(off, end).toString('utf16le');
    };
    const join2 = (base, suf) => {
      const b2 = String(base || '').trim();
      const s2 = String(suf || '').trim();
      if (!b2 || !s2 || s2 === '.') return b2;
      if (/^[a-z]:[\\\/]/i.test(s2)) return s2;   // suffix 自身是完整路径（非规范 .lnk）→ 直接取
      return b2.replace(/[\\/]+$/, '') + '\\' + s2.replace(/^[\\/]+/, '');
    };
    let pos = 76;
    if (flags & 0x01) pos += 2 + buf.readUInt16LE(pos);   // LinkTargetIDList（PIDL 不重建，跳过）
    if ((flags & 0x02) && pos + 28 <= buf.length) {       // HasLinkInfo：顺序块（IDList 存在时不在 76）
      try {
        const liSize = buf.readUInt32LE(pos);
        const liEnd = Math.min(pos + (liSize || buf.length), buf.length);
        const hdrSize = buf.readUInt32LE(pos + 4);
        const liFlags = buf.readUInt32LE(pos + 8);
        const baseOff = buf.readUInt32LE(pos + 0x10);
        const netOff = buf.readUInt32LE(pos + 0x14);
        const sufOff = buf.readUInt32LE(pos + 0x18);
        const uni = hdrSize >= 0x24;
        const baseOffU = uni ? buf.readUInt32LE(pos + 0x1c) : 0;
        const sufOffU = uni ? buf.readUInt32LE(pos + 0x20) : 0;
        const rel = (off) => (off > 0 && pos + off < liEnd ? pos + off : 0);
        const suffix = (sufOffU && rel(sufOffU) ? readUtf16Z(rel(sufOffU)) : '')
          || readAnsiZ(rel(sufOff)) || '';
        if (netOff && rel(netOff)) {
          const cn = rel(netOff);
          const nnOffU = cn + 0x0c < liEnd ? buf.readUInt32LE(cn + 0x0c) : 0;
          const nnOff = cn + 0x08 < liEnd ? buf.readUInt32LE(cn + 0x08) : 0;
          const netName = (nnOffU && cn + nnOffU < liEnd ? readUtf16Z(cn + nnOffU) : '')
            || readAnsiZ(nnOff ? cn + nnOff : 0) || '';
          if (netName) push2(join2(netName, suffix), 900);
        }
        if ((liFlags & 0x01) && (baseOffU || baseOff)) {
          const base = (baseOffU && rel(baseOffU) ? readUtf16Z(rel(baseOffU)) : '')
            || readAnsiZ(rel(baseOff)) || '';
          if (base) push2(join2(base, suffix), 850);
        }
      } catch {}
    }
    // StringData（Name/RelativePath/WorkingDir/Args/Icon 按 flags 存在位，定长跳过找 ExtraData）
    try {
      for (const bit of [0x04, 0x08, 0x10, 0x20, 0x40]) {
        if (!(flags & bit)) continue;
        if (flags & 0x80) {                       // IsUnicode：UTF-16 双 0 结尾
          let e = pos;
          while (e + 1 < buf.length && !(buf[e] === 0 && buf[e + 1] === 0)) e += 2;
          pos = e + 2;
        } else {
          const e = buf.indexOf(0, pos);
          pos = e < 0 ? buf.length : e + 1;
        }
      }
    } catch {}
    // ExtraData：EnvironmentVariableDataBlock（0xA0000001）——完整目标的 Unicode/ANSI 双份
    try {
      let p = pos;
      while (p + 8 <= buf.length) {
        const sz = buf.readUInt32LE(p);
        if (!sz || sz < 8 || p + sz > buf.length) break;
        if (buf.readUInt32LE(p + 4) === 0xa0000001) {
          push(readUtf16Z(p + 268), 950);    // TargetUnicode（260 ANSI + 8 头之后）
          push2(readAnsiZ(p + 8), 800);      // TargetAnsi（GBK 断串风险，靠 Unicode 优先）
          break;
        }
        p += sz;
      }
    } catch {}
    // 字符串扫描兜底：UTF-16LE 先（中文路径真身），ANSI 后
    const rx = [
      /\\\\[A-Za-z0-9_.$-]+(?:\\[^\\/:*?"<>|\x00\r\n]+)+/g,
      /[A-Za-z]:\\(?:[^\\/:*?"<>|\x00\r\n]+\\)*[^\\/:*?"<>|\x00\r\n]+/g
    ];
    for (const [txt, rank, ansi] of [[buf.toString('utf16le'), 600, false], [buf.toString('latin1'), 100, true]]) {
      for (const re of rx) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(txt))) { if (ansi) push2(m[0], rank); else push(m[0], rank); }
      }
    }
  } catch { return []; }
  const stem = path.win32.basename(lnkPath).replace(/[. ]+$/, '').replace(/\.lnk$/i, '').toLowerCase();
  const seen = new Set();
  return out
    .map((c) => ({ ...c, score: c.rank + (stem && c.t.toLowerCase().endsWith(stem) ? 2000 : 0) }))
    .sort((a, b) => b.score - a.score || b.t.length - a.t.length)
    .filter((c) => (seen.has(c.t.toLowerCase()) ? false : (seen.add(c.t.toLowerCase()), true)));
}

function parseLnkTarget(lnkPath) {
  return (parseLnkCandidates(lnkPath)[0] || {}).t || '';
}

// WScript.Shell COM 解析 .lnk 目标（与 createShortcutLnk 同款 -EncodedCommand 零注入）；
// 目标含环境变量则展开；解析失败/空目标返回 ''；URL 目标原样返回（由调用方识别）
async function resolveShortcutTarget(lnkPath) {
  const esc = (s) => String(s).replace(/'/g, "''");
  // WScript.Shell 读 TargetPath；URL 目标 WScript 读回为空 → Shell.Application GetLink 备援
  const dir = path.win32.dirname(lnkPath);
  const base = path.win32.basename(lnkPath);
  const script = "$ErrorActionPreference='Stop'\n"
    + "$w=New-Object -ComObject WScript.Shell\n"
    + "$sc=$w.CreateShortcut('" + esc(lnkPath) + "')\n"
    + "$t=$sc.TargetPath\n"
    + "if(-not $t){ try { $sh=New-Object -ComObject Shell.Application\n"
    + "  $t=$sh.Namespace('" + esc(dir) + "').ParseName('" + esc(base) + "').GetLink().Target.Path } catch { $t='' } }\n"
    + "if($t -match '^[a-z]:[\\\\/]' -or $t -like '\\\\*'){ $t=[Environment]::ExpandEnvironmentVariables($t) }\n"
    // 控制台 stdout 是 OEM 码页（中文系统=GBK），UTF-8 直读会把中文目标毁成问号/乱码
    // （2026-12-18 修：中文目标快捷方式 stat failed 真凶）；改吐 Base64(UTF-16LE) 编码免疫
    + "Write-Output ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($t)))";
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  let out = '';
  try {
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'pipe', 'ignore'] });
    out = await new Promise((resolve) => {
      const chunks = [];
      proc.stdout.on('data', (c) => chunks.push(c));
      proc.once('error', () => resolve(''));
      proc.once('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
  } catch {}
  // 输出为 Base64(UTF-16LE)；非 Base64 行=PS 没跑成，走 cscript 备援
  const b64line = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
  let comT = '';
  if (/^[A-Za-z0-9+/=]+$/.test(b64line)) {
    try { comT = Buffer.from(b64line, 'base64').toString('utf16le').replace(/\0+$/, ''); } catch {}
  }
  if (!comT) comT = await comShortcutTargetCscript(lnkPath);   // PowerShell 失败/被禁 → cscript 备援
  // 二进制结构化候选优先、COM 兜底（2026-11-18 客户案例）：无 LinkInfo 的非常规 .lnk 里
  // WSH 会吐截断值（如 \\host\share 根，恰好存在会误导），ExpString/LinkInfo 的完整路径证据更强；
  // 候选已按可靠度排序（ExpString Unicode > LinkInfo 拼接 > UTF-16 扫描 > ANSI 扫描）+ .lnk 同名加权
  const cands = parseLnkCandidates(lnkPath);
  // 截断值剔除（2026-11-18 客户案例双向验证）：证据度低（同）的候选若是证据度高（同）候选
  // （或其映射形态/真实路径）的路径前缀 → 是残缺截断值（如 LinkInfo 只给到共享根、COM 只给
  // 到 \\host\share），弃；反之截断值证据更高（ExpString 完整路径）则保——防长垃圾/根值抢戏
  const keySet = (p) => {
    const ks = new Set();
    const add = (x) => { const v = String(x || '').toLowerCase().replace(/[\\/]+$/, ''); if (v) ks.add(v); };
    add(p);
    try { for (const f of mapPathForms(p, getDriveMappingsSync())) add(f); } catch {}
    // UNC 路径跳过 realpath：服务器/共享根本就无 fs 真身，且不可达主机会把 SMB 超时
    // （20s+）打进同步调用拖死问询（2026-11-18 修：shortcut-info 14.8s 慢源）
    try { if (!String(p).startsWith('\\\\')) add(fs.realpathSync.native(p)); } catch {}
    return ks;
  };
  const all = [];
  if (comT) all.push({ t: comT, rank: 920 });   // COM：结构化但非常规 .lnk 会吐截断值
  for (const c of cands) all.push(c);
  const keys = all.map((c) => keySet(c.t));
  const keep = all.filter((a, i) => !all.some((b, j) => j !== i && b.rank >= a.rank
    && [...keys[j]].some((k) => [...keys[i]].some((m) => m.length < k.length && k.startsWith(m + '\\')))));
  const list = keep.length ? keep : all;
  const fixup = (t0) => {
    let t = String(t0 || '').trim();
    if (t) t = t.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (m, k) => (process.env[k] != null ? process.env[k] : m));
    if (t && !/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[a-z]:[\\\/]/i.test(t) && !/^[\\/]{2}/.test(t)) {
      t = path.win32.resolve(dir, t);   // 相对目标 → 相对 .lnk 所在目录定绝对
    }
    return t;
  };
  // 本地盘候选按实存裁决（2026-12-18）：乱码/陈旧候选 stat 不到即让位下一个候选，谁真存在
  // 用谁；全部不存在取第一候选（报错文案保持原样）。UNC/URL 候选无可靠 fs 真身，按证据序取第一个。
  let first = '';
  for (const c of list) {
    const t = fixup(c.t);
    if (!t) continue;
    if (!first) first = t;
    if (!/^[a-z]:[\\\/]/i.test(t)) return t;
    try { if (fs.existsSync(t)) return t; } catch {}
  }
  return first;
}

// PowerShell 整体失败/被禁（执行策略/AppLocker）时的 COM 备援：cscript + WScript.Shell
// （临时 .vbs 传参，零注入；用完即删）
async function comShortcutTargetCscript(lnkPath) {
  try {
    const vf = path.join(os.tmpdir(), 'fin_lnk_' + crypto.randomBytes(6).toString('hex') + '.vbs');
    fs.writeFileSync(vf, 'Set w=CreateObject("WScript.Shell")\nSet s=w.CreateShortcut(WScript.Arguments(0))\nWScript.Echo s.TargetPath\n');
    const proc = Bun.spawn(['cscript', '//Nologo', vf, lnkPath], { windowsHide: true, stdout: 'pipe', stderr: 'ignore' });
    const out = decodeConsole(Buffer.from(await new Response(proc.stdout).arrayBuffer()));   // OEM 码页（中文=GBK），UTF-8 直读毁中文
    await proc.exited;
    try { fs.unlinkSync(vf); } catch {}
    return out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
  } catch { return ''; }
}

// 快捷方式打开计划：解析目标 → 过安全边界（roots+路径黑名单+扩展名黑名单按目标判定）→
// 返回 { kind:'dir'|'file'|'url', target }；不通过/目标失效抛 Error（原因即拦截理由）。
// 网络位置目标（\\host 主机根、\\host\share 共享根）与目录同语义 kind='dir'（管理器内导航进入）。
// 目标在黑名单（路径或扩展名）→ 拦截，杜绝用 .lnk 绕过黑名单；lnk 链目标仍是 .lnk →
// 命中扩展名黑名单拒绝（不做链式递归，防环）。
async function shortcutOpenPlan(lnkPath, cfg) {
  let target = await resolveShortcutTarget(lnkPath);
  // 链式快捷方式（.lnk→.lnk）逐级溯源到最终目标（上限 4 级防环）
  for (let hop = 0; hop < 4 && target && isLnkPath(target); hop++) {
    target = await resolveShortcutTarget(resolveAllowedPath(target, cfg));
  }
  if (!target || isLnkPath(target)) {
    throw new Error('shortcut target not found' + (target ? ' (lnk chain unresolved: ' + target + ')' : ' (no readable target in lnk)'));
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\\/]/i.test(target)) {
    return { kind: 'url', target };   // URL 目标（http/https/mailto 等）→ 系统默认处理
  }
  const abs = resolveAllowedPath(target, cfg);   // roots + 黑名单 + 符号链接真实路径
  // 网络位置目标（\\host 主机根或 \\host\share 共享根）：fs.stat 无法可靠判定
  // （Windows 共享枚举是另一套 API），产品自身对主机根按 net view 列共享、对共享根按
  // /api/ls 列目录——故与目录同语义：双击即在管理器内导航进入，与首页点击网络盘入口
  // 一致；不依赖系统窗口（服务上下文 spawn 的 explorer 窗口不可见，曾致"双击无反应
  // 无报错"）。
  if (isNetRoot(abs)) return { kind: 'dir', target: abs };
  let st = await fs.promises.stat(abs).catch(() => null);
  let openPath = abs;
  if (!st) {
    // 形态兜底（2026-11-18）：映射盘在本会话不可见时改走 UNC 形态（反之亦然）
    for (const alt of mapPathForms(abs, getDriveMappingsSync())) {
      st = await fs.promises.stat(alt).catch(() => null);
      if (st) { openPath = alt; break; }
    }
  }
  if (!st) {
    throw new Error('shortcut target not found: ' + abs + ' (stat failed)');
  }
  if (st.isDirectory()) return { kind: 'dir', target: openPath };
  const extCheck = checkExtension(openPath, cfg);
  if (!extCheck.ok) throw new Error(extCheck.reason);   // 目标扩展名在黑名单（如 .exe）→ 拦截
  return { kind: 'file', target: openPath };
}

// 快捷方式信息（UI 双击 .lnk 前问询）：文件夹目标→前端进目录，文件目标→前端走 /open
async function shortcutInfoOp(res, q, cfg) {
  const file = resolveAllowedPath(q.path, cfg, {});
  if (!isLnkPath(file)) return sendJson(res, 400, { ok: false, error: 'not a shortcut' });
  // .lnk 在黑名单 → 全面封禁（与打开/图标/创建同步）
  const selfCheck = checkExtension(file, cfg);
  if (!selfCheck.ok) return sendJson(res, 403, { ok: false, error: selfCheck.reason });
  let plan;
  try { plan = await shortcutOpenPlan(file, cfg); }
  catch (e) { return sendJson(res, 403, { ok: false, error: e.message }); }
  return sendJson(res, 200, { ok: true, kind: plan.kind, target: plan.target });
}

// ─── 进程内 FFI 图标提取（2026-11-19 提速）────────────────────────────────────
// 基准：PowerShell 路径每图标 ~1.0-1.3s（进程 spawn + Add-Type 税），FFI 直调 shell32/
// comctl32/user32/gdi32 取 jumbo 256px 图标帧并编透明 PNG，单图标 <20ms。失败退 PS 链路。
let _shellFfi = null;
function shellFfi() {
  if (_shellFfi) return _shellFfi;
  const { dlopen, FFIType } = require('bun:ffi');
  const U64 = FFIType.u64;   // 句柄/指针统一 u64 传参（BigInt），出参走 Buffer
  _shellFfi = {
    shell: dlopen('shell32.dll', {
      SHGetFileInfoW: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32], returns: U64 },
      SHGetImageList: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 }
    }).symbols,
    comctl: dlopen('comctl32.dll', {
      ImageList_GetIcon: { args: [U64, FFIType.i32, FFIType.u32], returns: U64 }
    }).symbols,
    user: dlopen('user32.dll', {
      DestroyIcon: { args: [U64], returns: FFIType.bool },
      GetIconInfo: { args: [U64, FFIType.ptr], returns: FFIType.bool }
    }).symbols,
    gdi: dlopen('gdi32.dll', {
      CreateCompatibleDC: { args: [U64], returns: U64 },
      DeleteDC: { args: [U64], returns: FFIType.bool },
      GetObjectW: { args: [U64, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
      GetDIBits: { args: [U64, U64, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      DeleteObject: { args: [U64], returns: FFIType.bool }
    }).symbols
  };
  return _shellFfi;
}

const wstr = (s) => Buffer.from(String(s) + '\0', 'utf16le');

// PNG 编码（RGBA8、filter 0、zlib 透明度无损）
let _crcT = null;
function crc32(buf) {
  if (!_crcT) {
    _crcT = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      _crcT[n] = c;
    }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = _crcT[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function pngChunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length);
  return out;
}
function encodePngRGBA(rgba, w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const stride = w * 4 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * stride + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// HICON → 32bpp BGRA（预乘）→ 反预乘 + 行翻转 → RGBA 顶行在前
function hiconToRgba(F, hIcon) {
  const ii = Buffer.alloc(32);
  if (!F.user.GetIconInfo(hIcon, ii)) return null;
  const hbmColor = ii.readBigUInt64LE(24);
  const hbmMask = ii.readBigUInt64LE(16);
  try {
    const bm = Buffer.alloc(64);
    if (F.gdi.GetObjectW(hbmColor, 64, bm) <= 0) return null;
    const w = bm.readInt32LE(4), h = bm.readInt32LE(8);
    if (w < 1 || h < 1 || w > 1024 || h > 1024) return null;
    const bmi = Buffer.alloc(40);
    bmi.writeUInt32LE(40, 0); bmi.writeInt32LE(w, 4); bmi.writeInt32LE(h, 8);
    bmi.writeUInt16LE(1, 12); bmi.writeUInt16LE(32, 14);
    const dib = Buffer.alloc(w * h * 4);
    const hdc = F.gdi.CreateCompatibleDC(0n);
    if (!hdc) return null;
    const got = F.gdi.GetDIBits(hdc, hbmColor, 0, h, dib, bmi, 0);
    F.gdi.DeleteDC(hdc);
    if (got < 1) return null;
    const rgba = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) {
      const src = (h - 1 - y) * w * 4;      // BMP 底行在前 → PNG 顶行在前
      for (let x = 0; x < w; x++) {
        const i = src + x * 4, o = (y * w + x) * 4;
        const b = dib[i], g = dib[i + 1], r = dib[i + 2], a = dib[i + 3];
        if (a > 0 && a < 255) {
          const k = 255 / a;
          rgba[o] = Math.min(255, r * k) | 0; rgba[o + 1] = Math.min(255, g * k) | 0; rgba[o + 2] = Math.min(255, b * k) | 0;
        } else { rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; }
        rgba[o + 3] = a;
      }
    }
    return { rgba, w, h };
  } finally {
    try { if (hbmColor) F.gdi.DeleteObject(hbmColor); } catch {}
    try { if (hbmMask) F.gdi.DeleteObject(hbmMask); } catch {}
  }
}

// 目标 shell 图标 → 透明 PNG（256 jumbo，退 32px SHGFI_ICON）；成功写 outFile 返回 true
function ffiIconPng(targetPath, outFile) {
  let hIcon = 0n, F;
  try {
    F = shellFfi();
    const sfi = Buffer.alloc(696);
    const p = wstr(targetPath);
    // jumbo 路线：系统图像列表索引 → SHIL_JUMBO(4) 256px 帧
    const r = F.shell.SHGetFileInfoW(p, 0, sfi, 696, 0x4000);
    if (r) {
      const iid = Buffer.from('2659eb462e5817409fdfe8998daa0950', 'hex');
      const himlOut = Buffer.alloc(8);
      const hr = F.shell.SHGetImageList(4, iid, himlOut);
      const himl = himlOut.readBigUInt64LE(0);
      if (hr >= 0 && himl) hIcon = F.comctl.ImageList_GetIcon(himl, sfi.readInt32LE(8), 1);
    }
    // 退 32px 大图标
    if (!hIcon) {
      const sfi2 = Buffer.alloc(696);
      const r2 = F.shell.SHGetFileInfoW(p, 0, sfi2, 696, 0x100);
      if (r2) hIcon = sfi2.readBigUInt64LE(0);
    }
    if (!hIcon) return false;
    const img = hiconToRgba(F, hIcon);
    if (!img) return false;
    fs.writeFileSync(outFile, encodePngRGBA(img.rgba, img.w, img.h));
    return true;
  } catch (e) {
    return false;
  } finally {
    try { if (hIcon && F) F.user.DestroyIcon(hIcon); } catch {}
  }
}

// GDI+ flat API FFI（2026-11-19 提速）：原生解码缩放缩略图，替换 jimp 纯 JS 大图路径
// （基准 12MP JPEG：jimp 1.5-3s 且阻塞事件循环 → GDI+ ~200ms）；系统自带 gdiplus.dll，
// 无新增打包依赖。失败逐级退 jimp → PowerShell 兜底。
let _gdiplusFfi = null;
function gdiplusFfi() {
  if (_gdiplusFfi) return _gdiplusFfi;
  const { dlopen, FFIType } = require('bun:ffi');
  const U64 = FFIType.u64, I32 = FFIType.i32, P = FFIType.ptr;
  const syms = dlopen('gdiplus.dll', {
    GdiplusStartup: { args: [P, P, P], returns: I32 },
    GdiplusShutdown: { args: [U64], returns: FFIType.void },
    GdipCreateBitmapFromFile: { args: [P, P], returns: I32 },
    GdipGetImageWidth: { args: [U64, P], returns: I32 },
    GdipGetImageHeight: { args: [U64, P], returns: I32 },
    GdipCreateBitmapFromScan0: { args: [I32, I32, I32, I32, U64, P], returns: I32 },
    GdipGetImageGraphicsContext: { args: [U64, P], returns: I32 },
    GdipSetInterpolationMode: { args: [U64, I32], returns: I32 },
    GdipDrawImageRectRect: { args: [U64, U64, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, I32, U64, U64, U64], returns: I32 },
    GdipSaveImageToFile: { args: [U64, P, P, U64], returns: I32 },
    GdipDisposeImage: { args: [U64], returns: I32 },
    GdipDeleteGraphics: { args: [U64], returns: I32 }
  }).symbols;
  // GdiplusStartupInput { u32 version; ptr DebugEventProc; i32 SuppressBackgroundThread; i32 SuppressExternalCodecs }
  const input = Buffer.alloc(24);
  input.writeUInt32LE(1, 0);
  const token = Buffer.alloc(8);
  if (syms.GdiplusStartup(token, input, 0n) !== 0) throw new Error('GdiplusStartup failed');
  _gdiplusFfi = { syms, token: token.readBigUInt64LE(0) };
  process.on('exit', () => { try { syms.GdiplusShutdown(_gdiplusFfi.token); } catch {} });
  return _gdiplusFfi;
}

// GDI+ 原生缩放转码：解码 → HighQualityBicubic 缩放到 edge（默认 THUMB_EDGE）内
// （不放大）→ JPEG q75（GDI+ 默认编码质量即 75，与 jimp/PS 路径一致）；成功写 outFile 返回 true
function gdiFfiThumb(srcFile, outFile, edge) {
  const EDGE = edge || THUMB_EDGE;
  let img = 0n, G;
  try {
    G = gdiplusFfi();
    const imgOut = Buffer.alloc(8);
    if (G.syms.GdipCreateBitmapFromFile(wstr(srcFile), imgOut) !== 0) return false;
    img = imgOut.readBigUInt64LE(0);
    if (!img) return false;
    const wb = Buffer.alloc(4), hb = Buffer.alloc(4);
    if (G.syms.GdipGetImageWidth(img, wb) !== 0 || G.syms.GdipGetImageHeight(img, hb) !== 0) return false;
    const w = wb.readUInt32LE(0), h = hb.readUInt32LE(0);
    if (w < 1 || h < 1) return false;
    let nw = w, nh = h;
    if (w > EDGE || h > EDGE) {
      nw = w >= h ? EDGE : Math.max(1, Math.round(w * EDGE / h));
      nh = w >= h ? Math.max(1, Math.round(h * EDGE / w)) : EDGE;
    }
    const dstOut = Buffer.alloc(8);
    if (G.syms.GdipCreateBitmapFromScan0(nw, nh, 0, 0x26200A /* PixelFormat32bppARGB */, 0n, dstOut) !== 0) return false;
    const dst = dstOut.readBigUInt64LE(0);
    try {
      // 两步缩放（与 THUMB_WORKER_SRC 内 decodeThumb 保持同步：Bilinear→INTER 中间图→
      // HQBicubic→EDGE，插值核成本砍 ~2.5 倍，质量贴一步 HQ）
      const INTER = Math.max(512, EDGE * 4);
      let drawSrc = img, drawW = w, drawH = h, inter = 0n;
      try {
        if (w > INTER || h > INTER) {
          const iw = w >= h ? INTER : Math.max(1, Math.round(w * INTER / h));
          const ih = w >= h ? Math.max(1, Math.round(h * INTER / w)) : INTER;
          const interOut = Buffer.alloc(8);
          if (G.syms.GdipCreateBitmapFromScan0(iw, ih, 0, 0x26200A, 0n, interOut) !== 0) return false;
          inter = interOut.readBigUInt64LE(0);
          const giOut = Buffer.alloc(8);
          if (G.syms.GdipGetImageGraphicsContext(inter, giOut) !== 0) return false;
          const gi = giOut.readBigUInt64LE(0);
          try {
            G.syms.GdipSetInterpolationMode(gi, 3 /* Bilinear 快缩 */);
            if (G.syms.GdipDrawImageRectRect(gi, img, 0, 0, iw, ih, 0, 0, w, h, 2 /* UnitPixel */, 0n, 0n, 0n) !== 0) return false;
          } finally { G.syms.GdipDeleteGraphics(gi); }
          drawSrc = inter; drawW = iw; drawH = ih;
        }
        const grOut = Buffer.alloc(8);
        if (G.syms.GdipGetImageGraphicsContext(dst, grOut) !== 0) return false;
        const gr = grOut.readBigUInt64LE(0);
        try {
          G.syms.GdipSetInterpolationMode(gr, 7 /* HighQualityBicubic */);
          if (G.syms.GdipDrawImageRectRect(gr, drawSrc, 0, 0, nw, nh, 0, 0, drawW, drawH, 2 /* UnitPixel */, 0n, 0n, 0n) !== 0) return false;
        } finally { G.syms.GdipDeleteGraphics(gr); }
        const clsidJpeg = Buffer.from('01f47c55041ad3119a730000f81ef32e', 'hex');  // {557CF401-1A04-11D3-9A73-0000F81EF32E}
        if (G.syms.GdipSaveImageToFile(dst, wstr(outFile), clsidJpeg, 0n) !== 0) return false;
        return fs.existsSync(outFile);
      } finally { if (inter) G.syms.GdipDisposeImage(inter); }
    } finally { G.syms.GdipDisposeImage(dst); }
  } catch (e) {
    return false;
  } finally {
    try { if (img && G) G.syms.GdipDisposeImage(img); } catch {}
  }
}

// ─── 缩略图并行解码 worker 池（2026-11-19 提速二）────────────────────────────────
// 基准：16 图文件夹（8×12MP+8×800px）冷缓存墙钟 7.2s——GDI+/jimp 解码同步占住事件
// 循环，6 并发也被串行化。4 worker 并行解码（写盘缓存各写各的键，天然无竞态）。
// eval worker + bun:ffi 在 bun build --compile 形态已实证可用；池不可用/单任务失败时
// 逐级退回内联 GDI+ → jimp → PowerShell，行为不劣于旧版。
const THUMB_WORKER_SRC = `
const { parentPort } = require('worker_threads');
const fs = require('fs');
const wstr = (s) => Buffer.concat([Buffer.from(String(s), 'utf16le'), Buffer.from([0, 0])]);
let G = null;
function gdiplus() {
  if (G) return G;
  const { dlopen, FFIType } = require('bun:ffi');
  const U64 = FFIType.u64, I32 = FFIType.i32, P = FFIType.ptr;
  const syms = dlopen('gdiplus.dll', {
    GdiplusStartup: { args: [P, P, P], returns: I32 },
    GdiplusShutdown: { args: [U64], returns: FFIType.void },
    GdipCreateBitmapFromFile: { args: [P, P], returns: I32 },
    GdipGetImageWidth: { args: [U64, P], returns: I32 },
    GdipGetImageHeight: { args: [U64, P], returns: I32 },
    GdipCreateBitmapFromScan0: { args: [I32, I32, I32, I32, U64, P], returns: I32 },
    GdipGetImageGraphicsContext: { args: [U64, P], returns: I32 },
    GdipSetInterpolationMode: { args: [U64, I32], returns: I32 },
    GdipDrawImageRectRect: { args: [U64, U64, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, I32, U64, U64, U64], returns: I32 },
    GdipSaveImageToFile: { args: [U64, P, P, U64], returns: I32 },
    GdipDisposeImage: { args: [U64], returns: I32 },
    GdipDeleteGraphics: { args: [U64], returns: I32 }
  }).symbols;
  const input = Buffer.alloc(24);
  input.writeUInt32LE(1, 0);
  const token = Buffer.alloc(8);
  if (syms.GdiplusStartup(token, input, 0n) !== 0) throw new Error('GdiplusStartup failed');
  G = { syms, token: token.readBigUInt64LE(0) };
  return G;
}
function decodeThumb(srcFile, outFile, edge) {
  let img = 0n, S;
  try {
    S = gdiplus().syms;
    const imgOut = Buffer.alloc(8);
    if (S.GdipCreateBitmapFromFile(wstr(srcFile), imgOut) !== 0) return false;
    img = imgOut.readBigUInt64LE(0);
    if (!img) return false;
    const wb = Buffer.alloc(4), hb = Buffer.alloc(4);
    if (S.GdipGetImageWidth(img, wb) !== 0 || S.GdipGetImageHeight(img, hb) !== 0) return false;
    const w = wb.readUInt32LE(0), h = hb.readUInt32LE(0);
    if (w < 1 || h < 1) return false;
    const EDGE = edge || 64;
    let nw = w, nh = h;
    if (w > EDGE || h > EDGE) {
      nw = w >= h ? EDGE : Math.max(1, Math.round(w * EDGE / h));
      nh = w >= h ? Math.max(1, Math.round(h * EDGE / w)) : EDGE;
    }
    const dstOut = Buffer.alloc(8);
    if (S.GdipCreateBitmapFromScan0(nw, nh, 0, 0x26200A, 0n, dstOut) !== 0) return false;
    const dst = dstOut.readBigUInt64LE(0);
    try {
      // 两步缩放（2026-11-19）：超大降采样一步 HQBicubic 的插值核是耗时大头（实测
      // 12MP→64px mode7 ~390ms vs mode3 ~140ms）；先 Bilinear 快缩到 INTER 长边中间图、
      // 再 HQBicubic 收到 EDGE——质量接近一步 HQ、耗时接近一步 Bilinear
      const INTER = Math.max(512, EDGE * 4);
      let drawSrc = img, drawW = w, drawH = h, inter = 0n;
      try {
        if (w > INTER || h > INTER) {
          const iw = w >= h ? INTER : Math.max(1, Math.round(w * INTER / h));
          const ih = w >= h ? Math.max(1, Math.round(h * INTER / w)) : INTER;
          const interOut = Buffer.alloc(8);
          if (S.GdipCreateBitmapFromScan0(iw, ih, 0, 0x26200A, 0n, interOut) !== 0) return false;
          inter = interOut.readBigUInt64LE(0);
          const giOut = Buffer.alloc(8);
          if (S.GdipGetImageGraphicsContext(inter, giOut) !== 0) return false;
          const gi = giOut.readBigUInt64LE(0);
          try {
            S.GdipSetInterpolationMode(gi, 3);
            if (S.GdipDrawImageRectRect(gi, img, 0, 0, iw, ih, 0, 0, w, h, 2, 0n, 0n, 0n) !== 0) return false;
          } finally { S.GdipDeleteGraphics(gi); }
          drawSrc = inter; drawW = iw; drawH = ih;
        }
        const grOut = Buffer.alloc(8);
        if (S.GdipGetImageGraphicsContext(dst, grOut) !== 0) return false;
        const gr = grOut.readBigUInt64LE(0);
        try {
          S.GdipSetInterpolationMode(gr, 7);
          if (S.GdipDrawImageRectRect(gr, drawSrc, 0, 0, nw, nh, 0, 0, drawW, drawH, 2, 0n, 0n, 0n) !== 0) return false;
        } finally { S.GdipDeleteGraphics(gr); }
        const clsidJpeg = Buffer.from('01f47c55041ad3119a730000f81ef32e', 'hex');
        if (S.GdipSaveImageToFile(dst, wstr(outFile), clsidJpeg, 0n) !== 0) return false;
        return fs.existsSync(outFile);
      } finally { if (inter) S.GdipDisposeImage(inter); }
    } finally { S.GdipDisposeImage(dst); }
  } catch (e) {
    return false;
  } finally {
    try { if (img && S) S.GdipDisposeImage(img); } catch {}
  }
}
parentPort.on('message', (m) => {
  let ok = false;
  try { ok = decodeThumb(m.src, m.out, m.edge); } catch (e) { ok = false; }
  parentPort.postMessage({ id: m.id, ok: ok === true });
});
`;

let _thumbPoolState = undefined;   // undefined=未初始化 / false=不可用（勿重复重试）/ object=池

// 预热用 4×4 24bpp BMP（54 字节头 + 像素），让 worker 走一遍完整解码路径
function tinyBmpBuffer() {
  const w = 4, h = 4, row = w * 3;
  const buf = Buffer.alloc(54 + row * h);
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(row * h, 34);
  return buf;
}
function thumbPool() {
  if (_thumbPoolState !== undefined) return _thumbPoolState || null;
  _thumbPoolState = false;
  try {
    const { Worker } = require('worker_threads');
    // 2 核机也要 2 worker（cpus-1 会限成 1 白搭；解码突发型负载可轻度超订）；上限 4
    const n = Math.max(2, Math.min(4, (os.cpus() || []).length || 2));
    const slots = [];
    const pending = new Map();
    let nextId = 1;

    const settle = (id, ok) => {
      const job = pending.get(id);
      if (!job) return;
      pending.delete(id);
      clearTimeout(job.timer);
      job.slot.busy--;
      job.resolve(ok);
    };
    const makeWorker = (slot) => {
      const w = new Worker(THUMB_WORKER_SRC, { eval: true });
      slot.w = w;
      w.on('message', (m) => {
        if (slot.w !== w) return;
        settle(m.id, m.ok === true);
      });
      const die = () => {
        if (slot.w !== w) return;
        slot.w = null;
        for (const [id, job] of [...pending]) {
          if (job.slot === slot) settle(id, false);
        }
        try { w.terminate(); } catch {}
        slot.fails = (slot.fails || 0) + 1;
        if (_thumbPoolState && slot.fails <= 2) {
          try { makeWorker(slot); } catch (e) { slot.w = null; }
        }
      };
      w.on('error', die);
      w.on('exit', die);
    };
    for (let i = 0; i < n; i++) {
      const slot = { w: null, busy: 0, fails: 0 };
      makeWorker(slot);
      slots.push(slot);
    }
    _thumbPoolState = {
      size: slots.length,
      decode(srcFile, outFile, edge) {
        return new Promise((resolve) => {
          const cand = slots.filter(s => s.w).sort((a, b) => a.busy - b.busy);
          if (!cand.length) return resolve(false);
          const slot = cand[0];
          const id = nextId++;
          const job = { slot, resolve, timer: null };
          job.timer = setTimeout(() => { settle(id, false); }, 30000);
          pending.set(id, job);
          slot.busy++;
          try { slot.w.postMessage({ id, src: srcFile, out: outFile, edge: edge || 0 }); }
          catch (e) { settle(id, false); }
        });
      }
    };
    return _thumbPoolState;
  } catch (e) {
    return null;
  }
}

// 快捷方式图标：继承目标在资源管理器显示的原图标（SHGetFileInfo 系统图像列表索引 →
// SHIL_JUMBO 256px 大图标；WPF Imaging 编码 PNG 保留 alpha 透明背景，失败退 GDI+ SourceCopy，
// 再退 SHGFI_ICON 32px）；存 cacheDir/thumbs；失败回 404 前端保留默认图标
// 2026-11-19 图标优化：旧版 SHGFI_ICON 32px + Icon.ToBitmap() 有两病——32px 放大到 64px 网格
// 显示发糊，ToBitmap() 烘死 alpha 通道背景变黑；jumbo+WPF 编码一次解决清晰度与透明背景
async function shortcutIconOp(res, lnkPath, cfg) {
  const st = await fs.promises.stat(lnkPath).catch(() => null);
  if (!st || !st.isFile()) return sendJson(res, 404, { ok: false, error: 'not found' });
  // .lnk 在黑名单 → 全面封禁（图标与打开/预览/创建同步）
  const selfCheck = checkExtension(lnkPath, cfg);
  if (!selfCheck.ok) return sendJson(res, 403, { ok: false, error: selfCheck.reason });
  const tdir = path.join(cfg.cacheDir, 'thumbs');
  if (!fs.existsSync(tdir)) fs.mkdirSync(tdir, { recursive: true });
  const key = crypto.createHash('sha1')
    .update('lnkico2|' + lnkPath + '|' + st.mtimeMs + '|' + st.size).digest('hex').slice(0, 20);
  const outFile = path.join(tdir, key + '.png');
  if (fs.existsSync(outFile)) {
    recordThumbCache(cfg, path.win32.basename(outFile), lnkPath, st.mtimeMs, st.size);
    return sendImageFile(res, outFile, 'image/png');
  }
  if (ffiIconPng(lnkPath, outFile)) {
    recordThumbCache(cfg, path.win32.basename(outFile), lnkPath, st.mtimeMs, st.size);
    return sendImageFile(res, outFile, 'image/png');  // FFI 快路径 <20ms
  }
  const esc = (s) => String(s).replace(/'/g, "''");
  const script = "$ErrorActionPreference='Stop'\n"
    + "Add-Type -AssemblyName System.Drawing\n"
    + "Add-Type -AssemblyName PresentationCore,WindowsBase\n"
    + "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class ShellIco{[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]public struct SHFILEINFO{public IntPtr hIcon;public int iIcon;public uint dwAttributes;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string szDisplayName;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=80)]public string szTypeName;}[DllImport(\"shell32.dll\",CharSet=CharSet.Unicode)]public static extern IntPtr SHGetFileInfo(string pszPath,uint dwFileAttributes,ref SHFILEINFO psfi,uint cbFileInfo,uint uFlags);[DllImport(\"shell32.dll\")]public static extern int SHGetImageList(int iImageList,ref Guid riid,out IntPtr ppv);[DllImport(\"comctl32.dll\")]public static extern IntPtr ImageList_GetIcon(IntPtr himl,int i,uint uFlags);[DllImport(\"user32.dll\")]public static extern bool DestroyIcon(IntPtr h);}'\n"
    + "function Save-IconPng([IntPtr]$hIcon,[string]$out){\n"
    + "  $src=[System.Windows.Interop.Imaging]::CreateBitmapSourceFromHIcon($hIcon,[System.Windows.Int32Rect]::Empty,[System.Windows.Media.Imaging.BitmapSizeOptions]::FromEmptyOptions())\n"
    + "  $enc=New-Object System.Windows.Media.Imaging.PngBitmapEncoder\n"
    + "  $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($src))\n"
    + "  $fs=[System.IO.File]::Create($out)\n"
    + "  try{$enc.Save($fs)}finally{$fs.Dispose()}\n"
    + "}\n"
    + "$sfi=New-Object ShellIco+SHFILEINFO\n"
    + "$sz=[uint32][System.Runtime.InteropServices.Marshal]::SizeOf($sfi)\n"
    + "$ptr=[ShellIco]::SHGetFileInfo('" + esc(lnkPath) + "',[uint32]0,[ref]$sfi,$sz,[uint32]0x4000)\n"
    + "$guid=[Guid]'46EB5926-582E-4017-9FDF-E8998DAA0950'\n"
    + "$himl=[IntPtr]::Zero\n"
    + "$hr=[ShellIco]::SHGetImageList(4,[ref]$guid,[ref]$himl)\n"
    + "$hIcon=[IntPtr]::Zero\n"
    + "if($hr -ge 0 -and $himl -ne [IntPtr]::Zero -and $ptr -ne [IntPtr]::Zero){$hIcon=[ShellIco]::ImageList_GetIcon($himl,$sfi.iIcon,[uint32]1)}\n"
    + "if($hIcon -eq [IntPtr]::Zero){$ptr2=[ShellIco]::SHGetFileInfo('" + esc(lnkPath) + "',[uint32]0,[ref]$sfi,$sz,[uint32]0x100);if($ptr2 -ne [IntPtr]::Zero){$hIcon=$sfi.hIcon}}\n"
    + "if($hIcon -eq [IntPtr]::Zero){ throw 'no icon' }\n"
    + "Save-IconPng $hIcon '" + esc(outFile) + "'\n"
    + "[ShellIco]::DestroyIcon($hIcon) | Out-Null";
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    { windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'ignore', 'ignore'] });
  await new Promise((resolve) => {
    proc.once('error', resolve);
    proc.once('close', resolve);
  });
  if (fs.existsSync(outFile)) return sendImageFile(res, outFile, 'image/png');
  return sendJson(res, 404, { ok: false, error: 'no icon' });
}

// —— Windows 右键"新建"菜单的文件类型（注册表 ShellNew，与桌面右键菜单同源） ——
// v2.1.0.1：补全 Windows 实际查找的全部注册位置——
//   ① .ext\ShellNew 顶层；② .ext\<ProgID>\ShellNew 嵌套层（Office/WPS/压缩文件夹的标准注册位）；
//   ③ 32 位视图（WOW6432Node，WPS 等 32 位程序的注册落点）；④ 所有已加载用户的 Software\Classes；
//   ⑤ Explorer 新建菜单缓存兜底（菜单有、注册表缺的类型不缺项）。
// 并按 NullFile/FileName/Data/Command 注册的创建方式生成初始内容（旧版一律写空文件）。
let newFileTypesCache = null;
async function getNewFileTypes() {
  if (!newFileTypesCache) newFileTypesCache = await queryShellNewTypes();
  return newFileTypesCache;
}

const SHELLNEW_QUERY_PS = String.raw`$ErrorActionPreference = 'SilentlyContinue'
try {
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  [Console]::OutputEncoding = $utf8NoBom
  $OutputEncoding = $utf8NoBom
} catch {}
if (-not ('SnNew2.SH' -as [type])) {
  Add-Type -Namespace SnNew2 -Name SH -MemberDefinition @'
[DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] public static extern int SHLoadIndirectString(string s, System.Text.StringBuilder b, uint c, IntPtr r);
[DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SHGetFileInfo(string pszPath, uint dwFileAttributes, out SHFILEINFO psfi, uint cbFileInfo, uint uFlags);
[DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr hIcon);
public struct SHFILEINFO { public IntPtr hIcon; public int iIcon; public uint dwAttributes; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName; }
'@
}
if (-not ('System.Drawing.Icon' -as [type])) { Add-Type -AssemblyName System.Drawing | Out-Null }
Add-Type -AssemblyName PresentationCore,WindowsBase

function Res3([string]$s) {
  if (-not $s) { return '' }
  if ($s.StartsWith('@')) {
    try {
      $sb = New-Object System.Text.StringBuilder 512
      if (([SnNew2.SH]::SHLoadIndirectString($s, $sb, 512, [IntPtr]::Zero)) -ge 0 -and $sb.Length -gt 0) { return $sb.ToString() }
    } catch { }
    return ''
  }
  return $s
}
function Strip-Accel3([string]$s) {
  if (-not $s) { return '' }
  return ($s -replace '\s*\(\&[^\)]*\)', '').Trim()
}
function Get-IconB64b([string]$ext) {
  $info = New-Object SnNew2.SH+SHFILEINFO
  $sz = [uint32]([System.Runtime.InteropServices.Marshal]::SizeOf($info))
  $h = [IntPtr]::Zero
  $tmp = $null
  try {
    # 策略1：虚拟文件名 + SHGFI_USEFILEATTRIBUTES（无 I/O）
    $h = [SnNew2.SH]::SHGetFileInfo(('x' + $ext), [uint32]0x80, [ref]$info, $sz, [uint32]0x180)
    if ($h -eq [IntPtr]::Zero -or $info.hIcon -eq [IntPtr]::Zero) {
      # 策略2：真实临时文件查类型图标（部分系统会话下虚拟查询返回空，2026-11-19 Server 2022 实证）
      $tmp = Join-Path $env:TEMP ('fnico_' + [Guid]::NewGuid().ToString('N').Substring(0,8) + $ext)
      [void](New-Item -Path $tmp -ItemType File -Force)
      $h = [SnNew2.SH]::SHGetFileInfo($tmp, [uint32]0, [ref]$info, $sz, [uint32]0x100)
    }
    if ($h -eq [IntPtr]::Zero -or $info.hIcon -eq [IntPtr]::Zero) { return '' }
    # WPF Imaging 编码保留 alpha 透明背景（Icon.ToBitmap() 会烘死 alpha 变黑底），32px 源图 16px 显示不糊
    $src = [System.Windows.Interop.Imaging]::CreateBitmapSourceFromHIcon($info.hIcon, [System.Windows.Int32Rect]::Empty, [System.Windows.Media.Imaging.BitmapSizeOptions]::FromEmptyOptions())
    $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
    $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($src))
    $ms = New-Object System.IO.MemoryStream
    $enc.Save($ms)
    $b64 = [Convert]::ToBase64String($ms.ToArray())
    $ms.Dispose()
    return $b64
  } catch { return '' }
  finally {
    if ($tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    if ($info.hIcon -ne [IntPtr]::Zero) { try { [void][SnNew2.SH]::DestroyIcon($info.hIcon) } catch { } }
  }
}

$items = New-Object System.Collections.Generic.List[object]
$extDef = @{}        # ext -> 默认 ProgID（按 HKCU > 已加载用户 > HKLM 优先级，先到先得）
$extPer = @{}        # ext -> PerceivedType（Windows 对伪注册的门禁：text/document/image 才进菜单）
$extUc   = @{}       # ext -> UserChoice ProgId 列表（文件类型默认打开方式 = Windows 菜单取名的第一来源）
$cacheSet = @{}      # Explorer 新建菜单缓存（Windows 菜单自己维护的清单）

function Add-SnEntry($cl, $sn, $ext, $progId, $prio) {
  $vFile = $sn.GetValue('FileName')
  $vData = $sn.GetValue('Data')
  $vNull = $sn.GetValue('NullFile')
  $vCmd  = $sn.GetValue('Command')
  $vHand = $sn.GetValue('Handler')
  $kind = 'none'; $template = $null; $data = $null; $command = $null
  if ($vFile) {
    $kind = 'template'; $template = [string]$vFile
  } elseif ($null -ne $vData) {
    $kind = 'data'
    if ($vData -is [byte[]]) { $data = [Convert]::ToBase64String($vData) }
    else { $data = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$vData)) }
  } elseif ($null -ne $vNull) {
    $kind = 'null'
  } elseif ($vHand) {
    $kind = 'handler'
  } elseif ($vCmd) {
    $kind = 'command'; $command = [string]$vCmd
  }
  $itemName = Res3 ([string]$sn.GetValue('ItemName'))
  $menuText = Strip-Accel3 (Res3 ([string]$sn.GetValue('MenuText')))
  $pd = ''
  if ($progId) {
    $pk = $cl.OpenSubKey($progId)
    if (-not $pk) { $pk = $cl.OpenSubKey($ext + '\' + $progId) }
    if ($pk) { $pd = Res3 ([string]$pk.GetValue('')); $pk.Close() }
  }
  $items.Add([PSCustomObject]@{
    ext = $ext; progId = $progId; prio = $prio; kind = $kind
    template = $template; data = $data; command = $command
    itemName = $itemName; menuText = $menuText; progDefault = $pd
    hasHandler = [bool]$vHand; hasNullFile = ($null -ne $vNull)
  })
}

# 根优先级：CurrentUser > 已加载用户 > LocalMachine（HKCR 合并语义：用户覆盖机器）
$hives = New-Object System.Collections.Generic.List[object]
$hives.Add(@{ h = 'CurrentUser';  p = 'Software\Classes' })
foreach ($s in [Microsoft.Win32.Registry]::Users.GetSubKeyNames()) {
  if ($s.StartsWith('S-1-5-21-')) { $hives.Add(@{ h = 'Users'; p = ($s + '\Software\Classes') }) }
}
$hives.Add(@{ h = 'LocalMachine'; p = 'Software\Classes' })
$roots = New-Object System.Collections.Generic.List[object]
foreach ($hv in $hives) {
  foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
    try {
      $hive = [Microsoft.Win32.RegistryHive]$hv.h
      $bk = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      $cl = $bk.OpenSubKey($hv.p)
      if ($cl) { $roots.Add($cl) }
    } catch { }
  }
}

# UserChoice（默认打开方式）+ Explorer 新建菜单缓存，两样都是 Windows 菜单自己读的
foreach ($hv in $hives) {
  try {
    $hive = [Microsoft.Win32.RegistryHive]$hv.h
    $bk = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, [Microsoft.Win32.RegistryView]::Registry64)
    $fx = $bk.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts')
    if ($fx) {
      foreach ($n in $fx.GetSubKeyNames()) {
        if (-not $n.StartsWith('.')) { continue }
        $uc = $fx.OpenSubKey($n + '\UserChoice')
        if ($uc) {
          $pid2 = [string]$uc.GetValue('ProgId')
          $uc.Close()
          if ($pid2) {
            if (-not $extUc.ContainsKey($n)) { $extUc[$n] = New-Object System.Collections.Generic.List[object] }
            if (-not $extUc[$n].Contains($pid2)) { $extUc[$n].Add($pid2) }
          }
        }
      }
      $fx.Close()
    }
    $cs = $bk.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Explorer\Discardable\PostSetup\ShellNew')
    if ($cs) {
      $cache = $cs.GetValue('Classes')
      $cs.Close()
      foreach ($c in @($cache)) {
        if ($c -and $c.StartsWith('.')) { $cacheSet[$c.ToLower()] = $true }
      }
    }
    $bk.Close()
  } catch { }
}

# 第一遍：扩展名默认 ProgID（按根优先级）；第二遍：枚举 ShellNew（顶层/嵌套/深嵌套/ProgID 根层）
foreach ($cl in $roots) {
  foreach ($n in $cl.GetSubKeyNames()) {
    if (-not $n.StartsWith('.')) { continue }
    $ek = $cl.OpenSubKey($n)
    if (-not $ek) { continue }
    $prog = [string]$ek.GetValue('')
    if ($prog -and (-not $extDef.ContainsKey($n))) { $extDef[$n] = $prog }
    $per = [string]$ek.GetValue('PerceivedType')
    if ($per -and (-not $extPer.ContainsKey($n))) { $extPer[$n] = $per }
    $sn = $ek.OpenSubKey('ShellNew')
    if ($sn) { Add-SnEntry $cl $sn $n $prog 0; $sn.Close() }
    foreach ($sub in $ek.GetSubKeyNames()) {
      if ($sub -eq 'ShellNew') { continue }
      $sn2 = $ek.OpenSubKey($sub + '\ShellNew')
      if ($sn2) { Add-SnEntry $cl $sn2 $n $sub 1; $sn2.Close() }
      $sk2 = $ek.OpenSubKey($sub)
      if ($sk2) {
        foreach ($sub2 in $sk2.GetSubKeyNames()) {
          if ($sub2 -eq 'ShellNew') { continue }
          $sn3 = $ek.OpenSubKey($sub + '\' + $sub2 + '\ShellNew')
          if ($sn3) { Add-SnEntry $cl $sn3 $n ($sub + '\' + $sub2) 2; $sn3.Close() }
        }
        $sk2.Close()
      }
    }
    $ek.Close()
  }
}
foreach ($cl in $roots) {
  foreach ($n in $cl.GetSubKeyNames()) {
    if ($n.StartsWith('.')) { continue }
    $sn = $cl.OpenSubKey($n + '\ShellNew')
    if (-not $sn) { continue }
    $sn.Close()
    foreach ($e in $extDef.Keys) {
      if ($extDef[$e] -eq $n) { $sn2 = $cl.OpenSubKey($n + '\ShellNew'); if ($sn2) { Add-SnEntry $cl $sn2 $e $n 0; $sn2.Close() } }
    }
  }
}

# 每扩展名取最优注册：UserChoice/默认 ProgID 优先 > 创建方式 > 顶层优先
$best = @{}
$scoreMap = @{ template = 5; data = 4; null = 3; handler = 2; none = 1; command = 0 }
foreach ($it in $items) {
  $k = $it.ext.ToLower()
  $def = $extDef[$it.ext]
  $uc = $extUc[$it.ext]
  $defRank = 0
  if ($def -and ($it.progId -ieq $def)) { $defRank = 1 }
  if ($uc -and (($uc | Where-Object { $_ -ieq $it.progId }).Count -gt 0)) { $defRank = 2 }
  $rank = $defRank * 1000 + $scoreMap[$it.kind] * 10 + (2 - $it.prio)
  if ((-not $best.ContainsKey($k)) -or ($rank -gt $best[$k].rank)) { $best[$k] = @{ rank = $rank; it = $it } }
}

function Get-FriendlyOf($cl, $ext, $progId) {
  if (-not $progId) { return '' }
  $pk = $cl.OpenSubKey($progId)
  if (-not $pk) { $pk = $cl.OpenSubKey($ext + '\' + $progId) }
  if (-not $pk) { return '' }
  $ftn = [string]$pk.GetValue('FriendlyTypeName')
  if (-not $ftn) { $ftn = [string]$pk.GetValue('') }
  $pk.Close()
  return (Res3 $ftn)
}

$out = New-Object System.Collections.Generic.List[object]
$allExt = New-Object System.Collections.Generic.HashSet[string]
foreach ($k in $best.Keys) { [void]$allExt.Add($k) }
foreach ($k in $cacheSet.Keys) { [void]$allExt.Add($k) }
foreach ($k in ($allExt | Sort-Object)) {
  $it = $null
  if ($best.ContainsKey($k)) { $it = $best[$k].it }
  $def = $extDef[$k]
  if (-not $def) {
    foreach ($e2 in $extDef.Keys) { if ($e2.ToLower() -eq $k) { $def = $extDef[$e2]; break } }
  }
  $ucList = $null
  foreach ($e2 in $extUc.Keys) { if ($e2.ToLower() -eq $k) { $ucList = $extUc[$e2]; break } }
  # —— Windows 菜单过滤规律（两台机器逐项实证） ——
  if ((-not $def) -and (-not $ucList)) { continue }                                   # ① 无默认 ProgID 不进菜单（.contact）
  if ($it -and $it.kind -eq 'command') { continue }                                   # ② 仅 Command 创建方式不进菜单
  if ($it -and $it.hasHandler -and $it.hasNullFile -and (-not $it.itemName) -and (-not $it.menuText)) { continue }  # ③ Handler+NullFile 无标签不进菜单（.library-ms）
  $perceived = ''
  foreach ($e2 in $extPer.Keys) { if ($e2.ToLower() -eq $k) { $perceived = $extPer[$e2]; break } }
  if ($it -and ($it.kind -eq 'none' -or $it.kind -eq 'handler')) {                    # ④ 伪注册（无创建值/仅 Handler）：
    if ($perceived -notin @('text', 'document', 'image')) { continue }                #    仅 文本/文档/图像 感知类型进菜单
  }                                                                                  #    （文本文档 text、BMP 图像 image 进；压缩 compressed、FontCreator 无 -> 不进）
  # —— 名称链条（与 Windows 菜单逐字一致）——
  # UserChoice 默认打开方式 -> 扩展名默认 ProgID -> 菜单文字 MenuText -> 所选注册 ProgID -> ItemName -> 扩展名
  $name = ''
  if ($ucList) { foreach ($u in $ucList) { if (-not $name) { $name = Get-FriendlyOf ([Microsoft.Win32.Registry]::ClassesRoot) $k $u } } }
  if (-not $name) { $name = Get-FriendlyOf ([Microsoft.Win32.Registry]::ClassesRoot) $k $def }
  if (-not $name -and $it) { $name = $it.menuText }
  if (-not $name -and $it) { $name = $it.progDefault }
  if (-not $name -and $it) { $name = $it.itemName }
  if (-not $name) { $name = $k }
  $kindOut = 'null'; $template = $null; $data = $null; $command = $null
  if ($it) {
    $kindOut = $it.kind
    if ($kindOut -eq 'none') { $kindOut = 'null' }
    $template = $it.template; $data = $it.data; $command = $it.command
  }
  $out.Add([PSCustomObject]@{
    ext = $k; name = $name; kind = $kindOut
    template = $template; data = $data; command = $command
    icon = (Get-IconB64b $k)
  })
}
$jsonStr = ($out | ConvertTo-Json -Compress)
'__FN_JSON__' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($jsonStr))
`;

async function queryShellNewTypes() {
  const tmpPs1 = path.join(process.env.TEMP || '.', 'fn_shellnew_' + process.pid + '_' + Date.now() + '.ps1');
  try {
    fs.writeFileSync(tmpPs1, '\uFEFF' + SHELLNEW_QUERY_PS, 'utf8');
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', tmpPs1],
      { windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'pipe', 'ignore'] });
    const out = await new Promise((resolve) => {
      const chunks = [];
      proc.stdout.on('data', (c) => chunks.push(c));
      proc.once('error', () => resolve(''));
      proc.once('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    let rawJson = '';
    const m = out.match(/__FN_JSON__([A-Za-z0-9+/=]+)/);
    if (m) {
      rawJson = Buffer.from(m[1], 'base64').toString('utf8');
    } else {
      rawJson = out.replace(/^\uFEFF/, '').trim();
    }
    let arr = [];
    try { const j = JSON.parse(rawJson || '[]'); arr = Array.isArray(j) ? j : [j]; } catch { }
    return arr.filter(x => x && x.ext && x.name)
      .map(x => ({
        ext: String(x.ext).toLowerCase(),
        name: String(x.name || x.ext),
        kind: x.kind || 'null',
        template: x.template || null,
        data: x.data || null,
        command: x.command || null,
        icon: typeof x.icon === 'string' && /^[A-Za-z0-9+/=]+$/.test(x.icon) ? x.icon : '',
      }))
      .sort((a, b) => a.ext.localeCompare(b.ext));
  } finally {
    try { fs.unlinkSync(tmpPs1); } catch {}
  }
}

async function newfileTypesOp(res) {
  const types = await getNewFileTypes();
  sendJson(res, 200, { ok: true, types: types.map(t => ({ ext: t.ext, name: t.name, icon: t.icon || '' })) });
}

// —— 我的收藏（持久化到安装目录 favorites.json） ——
function favoritesFile() { return path.join(INSTALL_DIR, 'favorites.json'); }
function loadFavorites() {
  try { return JSON.parse(fs.readFileSync(favoritesFile(), 'utf8')) || []; } catch { return []; }
}
function saveFavorites(list) {
  fs.writeFileSync(favoritesFile(), JSON.stringify(list, null, 2));
}
async function favoritesListOp(res) {
  sendJson(res, 200, { ok: true, favorites: loadFavorites() });
}
async function favoritesAddOp(res, data, cfg) {
  const p = resolveAllowedPath(data.path, cfg);
  const list = loadFavorites();
  if (!list.some(f => f.path === p)) {
    list.unshift({ path: p, name: path.win32.basename(p) || p, type: data.type === 'dir' ? 'dir' : 'file', addedAt: Date.now() });
    saveFavorites(list);
  }
  sendJson(res, 200, { ok: true, favorites: list });
}
async function unfavoriteOp(res, data) {
  const raw = String(data.path || '');
  const list = loadFavorites().filter(f => f.path !== raw);
  saveFavorites(list);
  sendJson(res, 200, { ok: true, favorites: list });
}

async function renameOp(res, data, cfg) {
  const src = resolveAllowedPath(data.path, cfg);
  const name = String(data.newName || '').trim();
  if (!name || /[\\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || isDosDeviceName(name)) {
    throw new Error('invalid name');
  }
  const dst = path.win32.join(path.win32.dirname(src), name);
  if (dst === src) return sendJson(res, 200, { ok: true, path: dst });
  const st = await fs.promises.stat(src);
  if (!st.isDirectory()) {
    const extCheck = checkExtension(dst, cfg);
    if (!extCheck.ok) return sendJson(res, 403, { ok: false, error: extCheck.reason });
  }
  await fs.promises.rename(src, dst);
  indexMove(src, dst);   // 库同步：旧行移除+新行写入，子树失效防幽灵
  sendJson(res, 200, { ok: true, path: dst });
}

// ============ 回收站（应用内，删除默认进回收站可恢复） ============
const RECYCLE_DIR  = path.join(INSTALL_DIR, 'recycle_bin');
const RECYCLE_META = path.join(INSTALL_DIR, 'recycle_meta.json');

async function recycleMetaList() {
  try { return JSON.parse(await fs.promises.readFile(RECYCLE_META, 'utf8')) || []; } catch (e) { return []; }
}
async function recycleSave(list) {
  await fs.promises.mkdir(RECYCLE_DIR, { recursive: true });
  await fs.promises.writeFile(RECYCLE_META, JSON.stringify(list, null, 2));
}
async function recycleMove(target, st) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const name = path.win32.basename(target);
  const binPath = path.join(RECYCLE_DIR, id + '__' + name);
  await fs.promises.mkdir(RECYCLE_DIR, { recursive: true });
  try {
    await fs.promises.rename(target, binPath);
  } catch (e) {
    if (e && e.code === 'EXDEV') {
      await copyRecursive(target, binPath);
      await verifyCopyComplete(target, binPath);   // 2026-12-15：校验一致才删源
      await fs.promises.rm(target, { recursive: true, force: true });
    } else throw e;
  }
  const list = await recycleMetaList();
  list.unshift({ id, name, originalPath: target, binPath, isDir: st.isDirectory(), size: st.size, deletedAt: Date.now() });
  await recycleSave(list);
  return id;
}

async function rmOp(res, data, cfg) {
  const target = resolveAllowedPath(data.path, cfg);
  const st = await fs.promises.stat(target);
  if (data.purge) {
    // 彻底删除（回收站专用入口）——真删默认 202；async:false 仅小目标同步，大目标强制转异步
    const mode = decideAsync({ heavy: st.isDirectory() && quickCount(target) > ASYNC_FILE_THRESHOLD, data, defaultAsync: true });
    if (mode.useAsync) {
      const job = createJob('rm-purge', data.idempotencyKey);
      jobRun(job, async () => {
        await jobSafePath(target, cfg);
        await fs.promises.rm(target, { recursive: true, force: true });
        indexInvalidate(target);
      });
      return sendJob(res, job, mode.note);
    }
    await fs.promises.rm(target, { recursive: true, force: true });
    indexInvalidate(target);   // 库同步：子树清扫
    return sendJson(res, 200, { ok: true, purged: true });
  }
  // 默认：移入回收站（可恢复），不再直接删除
  // 分级：移回收站同盘 rename O(1) 同步；跨盘（EXDEV 复制+删源）默认 202
  const mode = decideAsync({ heavy: isCrossVolume(target, RECYCLE_DIR), data, defaultAsync: false });
  if (mode.useAsync) {
    const job = createJob('rm-recycle', data.idempotencyKey);
    jobRun(job, async () => {
      await jobSafePath(target, cfg);
      await recycleMove(target, st);
      indexInvalidate(target);
    });
    return sendJob(res, job, mode.note);
  }
  const id = await recycleMove(target, st);
  indexInvalidate(target);   // 库同步：子树清扫
  sendJson(res, 200, { ok: true, recycled: id });
}

async function recycleListOp(res) {
  sendJson(res, 200, { ok: true, items: await recycleMetaList() });
}

async function recycleRestoreOne(info, cfg) {
  // 恢复目标复验（2026-11-19 安全复审）：journal 写入后配置可能变化（roots 缩窄/黑名单更新），
  // 恢复前按当前策略重过 resolveAllowedPath；越界条目抛错留在回收站，不写到当前策略外
  let dest = resolveAllowedPath(info.originalPath, cfg);
  if (fs.existsSync(dest)) {
    // 原位置已被占用：加后缀避免覆盖
    const ext = path.win32.extname(dest), base = dest.slice(0, dest.length - ext.length);
    dest = base + ' (restored)' + ext;
    let n = 2;
    while (fs.existsSync(dest)) dest = base + ' (restored' + n++ + ')' + ext;
  }
  await fs.promises.mkdir(path.win32.dirname(dest), { recursive: true });
  try {
    await fs.promises.rename(info.binPath, dest);
  } catch (e) {
    if (e && e.code === 'EXDEV') {
      await copyRecursive(info.binPath, dest);
      await verifyCopyComplete(info.binPath, dest);   // 2026-12-15：校验一致才删源
      await fs.promises.rm(info.binPath, { recursive: true, force: true });
    } else throw e;
  }
  return dest;
}

async function recycleRestoreOp(res, data, cfg) {
  const list = await recycleMetaList();
  const info = list.find(x => x.id === data.id);
  if (!info) throw new Error('recycle item not found');
  if (_purgingBinPaths.has(info.binPath)) return sendJson(res, 409, { ok: false, error: 'item is being deleted, cannot restore now' });   // 删除中被还原的竞态
  const dest = await recycleRestoreOne(info, cfg);
  indexWrite(dest);   // 库同步
  await recycleSave(list.filter(x => x.id !== info.id));
  sendJson(res, 200, { ok: true, restored: dest });
}

async function recycleRestoreAllOp(res, cfg) {
  const list = await recycleMetaList();
  const remain = [];
  let count = 0;
  for (const info of list) {
    if (_purgingBinPaths.has(info.binPath)) { remain.push(info); continue; }   // 真删进行中跳过，不与之竞态
    try { const d = await recycleRestoreOne(info, cfg); indexWrite(d); count++; } catch (e) { remain.push(info); }
  }
  await recycleSave(remain);
  sendJson(res, 200, { ok: true, count, failed: remain.length });
}

async function recyclePurgeOp(res, data, cfg) {
  const list = await recycleMetaList();
  const info = list.find(x => x.id === data.id);
  if (!info) throw new Error('recycle item not found');
  // 真删默认 202；async:false 仅小条目同步。purge 期间标记 binPath：还原须避开（删除中被还原的竞态）
  const mode = decideAsync({ heavy: info.isDir && quickCount(info.binPath) > ASYNC_FILE_THRESHOLD, data, defaultAsync: true });
  const purgeOne = async () => {
    _purgingBinPaths.add(info.binPath);
    try {
      await fs.promises.rm(info.binPath, { recursive: true, force: true });
      await recycleSave(list.filter(x => x.id !== info.id));
    } finally { _purgingBinPaths.delete(info.binPath); }
  };
  if (mode.useAsync) {
    const job = createJob('recycle-purge', data.idempotencyKey);
    jobRun(job, purgeOne);
    return sendJob(res, job, mode.note);
  }
  await purgeOne();
  sendJson(res, 200, { ok: true });
}

async function recycleEmptyOp(res, data, cfg) {
  const list = await recycleMetaList();
  // 清空必重：默认 202；async:false 也强制转异步（大操作不许同步，note 提示）
  const mode = decideAsync({ heavy: true, data, defaultAsync: true });
  const emptyOne = async (job) => {
    let remain = list;
    for (const info of list) {
      if (job && job.abortSig.cancelled) break;
      _purgingBinPaths.add(info.binPath);
      try {
        await fs.promises.rm(info.binPath, { recursive: true, force: true });
        remain = remain.filter(x => x.id !== info.id);
        await recycleSave(remain);   // 逐条落 meta：中断不丢状态
      } catch (e) {
        if (job) job.failList.push({ name: info.name, error: String(e && e.message || e) });
      } finally { _purgingBinPaths.delete(info.binPath); }
    }
  };
  if (mode.useAsync) {
    const job = createJob('recycle-empty', data.idempotencyKey);
    jobRun(job, () => emptyOne(job));
    // count=计划清空项数随 202 响应即回（前端 toast 计数用；此前响应无 count 显示 undefined 项）
    return sendJob(res, job, mode.note, { count: list.length });
  }
  await emptyOne(null);
  await recycleSave([]);
  sendJson(res, 200, { ok: true, count: list.length });
}

// ============ 递归搜索（文件名包含匹配，上限 500 条） ============
async function searchOp(req, res, q, cfg) {
  const root = resolveAllowedPath(String(q.path || ''), cfg);
  const kw = String(q.q || '').trim().toLowerCase();
  if (!kw) return sendJson(res, 200, { ok: true, results: [] });
  const results = [];
  const LIMIT = 500;
  async function walk(dir) {
    if (results.length >= LIMIT) return;
    if (req && req.signal && req.signal.aborted) return;   // 客户端已放弃
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
    // 父目录真实路径每层解析一次，免逐条目 realpathSync（同 listDir，2026-11-15 修）
    let realDir = '';
    if ((cfg.deniedPaths || []).length) {
      try { realDir = path.win32.normalize(fs.realpathSync(dir)).replace(/[\\\/]+$/, ''); } catch {}
    }
    for (const ent of entries) {
      if (results.length >= LIMIT) return;
      if (req && req.signal && req.signal.aborted) return;
      if (ent.isSymbolicLink()) continue;   // 防链接环
      const full = path.win32.join(dir, ent.name);
      if (isDenied(full, cfg, realDir ? realDir + '\\' + ent.name : undefined)) continue;
      if (ent.isDirectory()) {
        if (ent.name.toLowerCase().includes(kw)) {
          results.push({ name: path.win32.relative(root, full), path: full, type: 'dir', size: 0, mtime: 0, ext: '' });
        }
        await walk(full);
      } else if (ent.isFile()) {
        if (ent.name.toLowerCase().includes(kw)) {
          let size = 0, mtime = 0;
          try { const st = await fs.promises.stat(full); size = st.size; mtime = Math.floor(st.mtimeMs); } catch (e) { markBadHost(full); }
          results.push({ name: path.win32.relative(root, full), path: full, type: 'file', size, mtime, ext: path.win32.extname(ent.name).toLowerCase() });
        }
      }
    }
  }
  await walk(root);
  results.sort((a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1);
  sendJson(res, 200, { ok: true, results, truncated: results.length >= LIMIT });
}

// ============ 通用只读本机文件索引查询（GET /api/file-index） ============
// 复用本地 file-index.db 索引库，受完整 allowedOrigins / authToken / roots / deniedPaths / checkExtension 门禁保护；
// 不绑定任何特定目录结构，供本机或白名单授权的外部应用做高速文件索引检索。
function normalizeExtFilterList(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s === '*') return [];
  const out = [];
  for (const part of s.split(',')) {
    let e = part.trim().toLowerCase();
    if (!e) continue;
    if (e[0] !== '.') e = '.' + e;
    if (out.indexOf(e) < 0) out.push(e);
  }
  return out;
}
async function scanSubtreeIntoIndex(rootClean, cfg, req) {
  const queue = [rootClean];
  let scannedDirs = 0, scannedFiles = 0;
  while (queue.length) {
    if (req && req.signal && req.signal.aborted) break;
    const dir = queue.shift();
    let items = null;
    try {
      const winRes = await tryEnumDirWin32(dir, cfg, () => !!(req && req.signal && req.signal.aborted), 8);
      if (winRes && !winRes.aborted) items = winRes.items;
    } catch {}
    if (!items) {
      items = [];
      try {
        const ents = await fs.promises.readdir(dir, { withFileTypes: true });
        let realDir = '';
        if ((cfg.deniedPaths || []).length) {
          try { realDir = path.win32.normalize(fs.realpathSync(dir)).replace(/[\\\/]+$/, ''); } catch {}
        }
        for (const ent of ents) {
          if (ent.isSymbolicLink()) continue;
          const full = path.win32.join(dir, ent.name);
          if (isDenied(full, cfg, realDir ? realDir + '\\' + ent.name : undefined)) continue;
          if (ent.isDirectory()) {
            items.push({ name: ent.name, path: full, type: 'dir', size: 0, mtime: 0, ctime: 0, ext: '' });
            queue.push(full);
          } else if (ent.isFile()) {
            items.push({ name: ent.name, path: full, type: 'file', size: 0, mtime: 0, ctime: 0, ext: (path.win32.extname(ent.name) || '').toLowerCase() });
          }
        }
        let idx = 0;
        const filesToStat = items.filter(x => x.type === 'file');
        const workers = [];
        for (let w = 0; w < 16 && w < filesToStat.length; w++) {
          workers.push((async () => {
            while (idx < filesToStat.length) {
              const it = filesToStat[idx++];
              try {
                const s = await fs.promises.stat(it.path);
                it.size = s.size; it.mtime = s.mtimeMs; it.ctime = s.birthtimeMs || 0;
              } catch {}
            }
          })());
        }
        await Promise.all(workers);
      } catch { continue; }
    }
    try { writeDirIndex(dir, items); } catch {}
    scannedDirs++;
    scannedFiles += items.filter(x => x.type === 'file').length;
    await sleep(0);
  }
  return { scannedDirs, scannedFiles };
}
async function fileIndexQueryOp(req, res, q, cfg) {
  const db = indexDb();
  const rawRoot = String(q.root || q.path || '').trim();
  const wantScan = q.scan === '1' || q.scan === 'true';
  const sub = q.sub !== '0' && q.sub !== 'false';
  const extList = normalizeExtFilterList(q.ext);
  const kw = String(q.q || '').trim().toLowerCase();
  const creatorFilter = String(q.creator || '').trim().toLowerCase();
  const sortKey = String(q.sort || 'mtime').toLowerCase();
  const sortAsc = q.asc === '1' || q.asc === 'true';
  const offset = Math.max(0, parseInt(q.offset, 10) || 0);
  const limit = Math.max(0, Math.min(50000, parseInt(q.limit, 10) || 0));

  let rootClean = '';
  if (rawRoot && rawRoot !== '*') {
    rootClean = resolveAllowedPath(rawRoot, cfg).replace(/[\\\/]+$/, '');
    const st = await fs.promises.stat(rootClean);
    if (!st.isDirectory()) {
      const e = new Error('root is not a directory');
      e.status = 400;
      throw e;
    }
    if (wantScan) {
      await scanSubtreeIntoIndex(rootClean, cfg, req);
    }
  } else if (wantScan) {
    const roots = expandScanRoots(cfg);
    for (const r of roots) {
      try {
        const resolved = resolveAllowedPath(r, cfg).replace(/[\\\/]+$/, '');
        const st = await fs.promises.stat(resolved);
        if (st.isDirectory()) await scanSubtreeIntoIndex(resolved, cfg, req);
      } catch {}
    }
  }

  let rawRows = [];
  if (db) {
    try {
      if (rootClean) {
        if (sub) {
          const pfx = rootClean + '\\';
          rawRows = db.query(
            "SELECT path, parent, name, type, size, mtime, ctime, ext FROM files WHERE type = 'file' AND (parent = ? OR (parent >= ? AND parent < ?))"
          ).all(rootClean, pfx, pfx.slice(0, -1) + ']');
        } else {
          rawRows = db.query(
            "SELECT path, parent, name, type, size, mtime, ctime, ext FROM files WHERE type = 'file' AND parent = ?"
          ).all(rootClean);
        }
      } else {
        rawRows = db.query("SELECT path, parent, name, type, size, mtime, ctime, ext FROM files WHERE type = 'file'").all();
      }
    } catch (e) {
      sysLog('file-index query err: ' + (e && e.message || e));
    }
  }

  // 安全复核：逐条校验 deniedPaths、roots、扩展名黑白名单
  const extSet = extList.length ? new Set(extList) : null;
  const rootLow = rootClean ? (rootClean.toLowerCase() + '\\') : '';
  const rows = [];
  for (const r of rawRows) {
    const rp = String(r.path || '');
    if (!rp || isDenied(rp, cfg)) continue;
    if (rootClean) {
      const pl = String(r.parent || '').replace(/[\\\/]+$/, '').toLowerCase();
      if (sub ? (pl !== rootClean.toLowerCase() && !pl.startsWith(rootLow)) : (pl !== rootClean.toLowerCase())) continue;
    }
    try { resolveAllowedPath(rp, cfg); } catch { continue; }
    const ext = String(r.ext || (path.win32.extname(r.name || '')).toLowerCase());
    if (!checkExtension(rp, cfg).ok) continue;
    if (extSet && !extSet.has(ext)) continue;
    if (kw && String(r.name || '').toLowerCase().indexOf(kw) < 0) continue;
    const parent = String(r.parent || '');
    const creator = path.win32.basename(parent) || '';
    if (creatorFilter && creator.toLowerCase().indexOf(creatorFilter) < 0) continue;
    rows.push({
      path: rp,
      parent,
      creator,
      name: String(r.name || ''),
      type: 'file',
      size: Number(r.size) || 0,
      mtime: Number(r.mtime) || 0,
      ctime: Number(r.ctime) || 0,
      ext
    });
  }

  const dirMul = sortAsc ? 1 : -1;
  rows.sort((a, b) => {
    let r = 0;
    if (sortKey === 'size') r = a.size - b.size;
    else if (sortKey === 'ctime') r = a.ctime - b.ctime;
    else if (sortKey === 'mtime') r = a.mtime - b.mtime;
    else if (sortKey === 'ext' || sortKey === 'type') r = (a.ext || '').localeCompare(b.ext || '');
    else r = cmpZhName(a.name, b.name);
    if (r === 0) r = cmpZhName(a.name, b.name);
    return r * dirMul;
  });

  const total = rows.length;
  const sliced = limit > 0 ? rows.slice(offset, offset + limit) : (offset > 0 ? rows.slice(offset) : rows);
  sendJson(res, 200, {
    ok: true,
    root: rootClean || '*',
    fromDb: !!db,
    total,
    count: sliced.length,
    offset,
    limit,
    rows: sliced
  });
}

// ============ 属性（大小/时间/文件哈希） ============
async function propsOp(res, data, cfg) {
  const target = resolveAllowedPath(data.path, cfg);
  const st = await fs.promises.stat(target);
  const out = {
    name: path.win32.basename(target), path: target,
    type: st.isDirectory() ? 'dir' : 'file',
    size: st.size,
    created: Math.floor((lookupDbCtime(target) || resolveInitialCtime(st.birthtimeMs, st.mtimeMs, Date.now()))),
    modified: Math.floor(st.mtimeMs)
  };
  if (st.isDirectory()) {
    try { out.count = (await fs.promises.readdir(target)).length; } catch (e) { out.count = -1; }
  } else {
    const md5 = crypto.createHash('md5'), sha = crypto.createHash('sha256');
    await new Promise((resolve, reject) => {
      const s = fs.createReadStream(target);
      s.on('data', c => { md5.update(c); sha.update(c); });
      s.on('end', resolve);
      s.on('error', reject);
    });
    out.md5 = md5.digest('hex');
    out.sha256 = sha.digest('hex');
  }
  sendJson(res, 200, { ok: true, props: out });
}

// ============ 打包下载（多选打成 zip 返回） ============
async function zipCreateOp(res, data, cfg) {
  const paths = Array.isArray(data.paths) ? data.paths : [];
  if (!paths.length || paths.length > 500) throw new Error('invalid paths');
  const zip = new JSZip();
  for (const p of paths) {
    const src = resolveAllowedPath(p, cfg);
    await addPathToZip(zip, src, path.win32.basename(src));
  }
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const fname = 'download-' + Date.now().toString(36) + '.zip';
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(fname),
    'Content-Length': buf.length
  });
  res.end(buf);
}
async function addPathToZip(zip, src, rel) {
  const st = await fs.promises.stat(src);
  if (st.isDirectory()) {
    for (const ent of await fs.promises.readdir(src, { withFileTypes: true })) {
      await addPathToZip(zip, path.win32.join(src, ent.name), rel + '/' + ent.name);
    }
  } else {
    zip.file(rel.replace(/\\/g, '/'), await fs.promises.readFile(src));
  }
}

// ============ 整包解压（解压到压缩包所在文件夹，已存在文件跳过，绝不覆盖） ============
async function extractAllOp(res, data, cfg) {
  // 解压规模难预估：默认 202，async:false 也强制转异步（note 提示）
  const mode = decideAsync({ heavy: true, data, defaultAsync: true });
  if (mode.useAsync) {
    // 2026-12-15：解压异步化——stub res 捕获内部 sendJson 出口，失败信息入 failList
    const job = createJob('extract', data.idempotencyKey);
    jobRun(job, async () => {
      const norm = normalizeAbs(String(data.path || ''));
      await jobSafePath(norm, cfg);
      let captured = null;
      const stubRes = { writeHead() {}, end(body) { captured = body; } };
      await extractAllImpl(stubRes, data, cfg);
      if (captured) {
        try { const r = JSON.parse(captured); if (!r.ok) job.failList.push(r); } catch {}
      }
    });
    return sendJob(res, job, mode.note);
  }
  return extractAllImpl(res, data, cfg);
}

// 解压实现（2026-12-15）：与分发壳分离——壳内 job 体不得回调 op 自身（内层 decideAsync 会再判
// 异步造成无限递归建 job 堵死事件循环），实现只认 res 出口，同步路径透传原 res。
async function extractAllImpl(res, data, cfg) {
  const src = resolveAllowedPath(data.path, cfg);
  const fmt = detectArchiveFormat(src);
  if (!fmt) throw new Error('not a supported archive');
  const dest = path.win32.resolve(path.win32.dirname(src));
  let written = 0, skipped = 0;
  async function writeEntry(relName, dataBuf) {
    // Zip Slip 防护：条目路径必须落在目标文件夹内
    // 修：dest 为盘符根时结尾本就带分隔符，再拼 sep 使前缀多一个分隔符，startsWith 永假，误杀一切条目；
    //     同时去掉条目名开头分隔符并拒绝 '..' 段与盘符前缀
    const name = String(relName).replace(/^[\\/]+/, '');
    if (!name || /^[a-zA-Z]:/.test(name) || /(^|[\\/])\.\.([\\/]|$)/.test(name)) throw new Error('unsafe entry path: ' + relName);
    // 保留设备名条目跳过（2026-11-19 安全审查 F6）：写入会被 Win32 映射到设备（NUL 吞数据等）
    if (isDosDeviceName(path.win32.basename(name))) { skipped++; return; }
    const target = path.win32.resolve(dest, name.replace(/[\\/]+/g, path.win32.sep));
    const base = dest.endsWith(path.win32.sep) ? dest : dest + path.win32.sep;
    if (!target.toLowerCase().startsWith(base.toLowerCase())) throw new Error('unsafe entry path: ' + relName);
    if (fs.existsSync(target)) { skipped++; return; }
    await fs.promises.mkdir(path.win32.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, dataBuf);
    written++;
  }
  async function ensureDir(relName) {
    const name = String(relName).replace(/^[\\/]+/, '');
    if (!name || /^[a-zA-Z]:/.test(name) || /(^|[\\/])\.\.([\\/]|$)/.test(name)) return;
    const target = path.win32.resolve(dest, name.replace(/[\\/]+/g, path.win32.sep));
    const base = dest.endsWith(path.win32.sep) ? dest : dest + path.win32.sep;
    if (!target.toLowerCase().startsWith(base.toLowerCase())) return;
    if (!fs.existsSync(target)) await fs.promises.mkdir(target, { recursive: true });
  }
  if (fmt === 'zip') {
    const zip = await JSZip.loadAsync(await fs.promises.readFile(src));
    for (const name of Object.keys(zip.files)) {
      const ent = zip.files[name];
      if (ent.dir) { await ensureDir(name); continue; }
      await writeEntry(name, await ent.async('nodebuffer'));
    }
  } else if (fmt === 'tar' || fmt === 'gz') {
    let data = await fs.promises.readFile(src);
    if (fmt === 'gz') {
      data = zlib.gunzipSync(data);
      // .tar.gz → 按 TAR 解；纯 .gz 单文件 → 解出单个文件
      const entries = parseTarEntries(data);
      const sane = entries.length > 0 && entries.every(e => !/[\x00-\x1f]/.test(e.name) && e.dataOffset + e.size <= data.length);
      if (!sane) {
        await writeEntry(path.win32.basename(src).replace(/\.gz$/i, ''), data);
        return sendJson(res, 200, { ok: true, written, skipped });
      }
      for (const e of entries) {
        if (e.type === 'dir') { await ensureDir(e.name); continue; }
        await writeEntry(e.name, data.slice(e.dataOffset, e.dataOffset + e.size));
      }
    } else {
      for (const e of parseTarEntries(data)) {
        if (e.type === 'dir') { await ensureDir(e.name); continue; }
        if (e.dataOffset + e.size > data.length) continue;   // 越界条目跳过（#9 同款防护）
        await writeEntry(e.name, data.slice(e.dataOffset, e.dataOffset + e.size));
      }
    }
  } else {
    // rar / 7z / bz2 / xz：走 7z.exe，先解到临时目录再合并（已存在跳过，绝不覆盖）
    const sevenZip = get7zExe();
    const tmp = path.join(os.tmpdir(), 'filenest-extract-' + Date.now().toString(36));
    await fs.promises.mkdir(tmp, { recursive: true });
    try {
      const r = spawnSync(sevenZip, ['x', '-y', '-o' + tmp, src], { windowsHide: true, timeout: 600000 });
      if (r.status !== 0) throw new Error('7z extract failed');
      async function merge(dir) {
        for (const ent of await fs.promises.readdir(dir, { withFileTypes: true })) {
          const s = path.win32.join(dir, ent.name);
          // 跳过符号链接（安全审查 F4，2026-11-19）：readFile 会跟随链接读到 tmp 之外，
          // 链接指向目录时还会 EISDIR 中断整个解压——7z 解出的链接一律不合并
          if (ent.isSymbolicLink()) continue;
          if (ent.isDirectory()) await merge(s);
          else await writeEntry(path.win32.relative(tmp, s), await fs.promises.readFile(s));
        }
      }
      await merge(tmp);
    } finally {
      await fs.promises.rm(tmp, { recursive: true, force: true });
    }
  }
  indexInvalidate(dest);   // 库同步：解压到压缩包所在文件夹，该目录子树失效兜底（下次进实时校准）
  sendJson(res, 200, { ok: true, written, skipped });
}

async function mvOp(res, data, cfg) {
  const src = resolveAllowedPath(data.from, cfg);
  let dst = resolveAllowedPath(data.to, cfg);
  // 目标是已存在目录时自动拼上源文件名（"移动到"传目录路径的常见用法）；
  // 否则 rename 对目录目标报 EPERM（2026-12-16 实测）。目标不存在=视为完整目标文件路径
  try {
    const dstSt = await fs.promises.stat(dst);
    if (dstSt.isDirectory()) dst = path.win32.join(dst, path.win32.basename(src));
  } catch {}
  const st = await fs.promises.stat(src);
  if (!st.isDirectory()) {
    const extCheck = checkExtension(dst, cfg);
    if (!extCheck.ok) return sendJson(res, 403, { ok: false, error: extCheck.reason });
  }
  // 分级：同盘 rename O(1) 同步快路径；跨盘（EXDEV 复制+删源）默认 202
  const mode = decideAsync({ heavy: isCrossVolume(src, dst), data, defaultAsync: false });
  if (mode.useAsync) {
    const job = createJob('mv', data.idempotencyKey);
    jobRun(job, async () => {
      await jobSafePath(src, cfg); await jobSafePath(dst, cfg);
      try {
        await fs.promises.rename(src, dst);
      } catch (e) {
        if (e && e.code === 'EXDEV') {
          await copyRecursive(src, dst, cfg, job.abortSig);
          await verifyCopyComplete(src, dst);
          await fs.promises.rm(src, { recursive: true, force: true });
        } else throw e;
      }
      indexMove(src, dst);
    });
    return sendJob(res, job, mode.note);
  }
  try {
    await fs.promises.rename(src, dst);
  } catch (e) {
    // 跨盘移动（EXDEV）rename 会失败，降级为 复制 + 删除
    if (e && e.code === 'EXDEV') {
      await copyRecursive(src, dst);
      await verifyCopyComplete(src, dst);   // 2026-12-15：校验一致才删源，防跨盘移动丢数据
      await fs.promises.rm(src, { recursive: true, force: true });
    } else {
      throw e;
    }
  }
  indexMove(src, dst);   // 库同步（含 EXDEV 复制+删除降级路径）
  sendJson(res, 200, { ok: true });
}

// 递归复制文件 / 目录（POST /api/cp {from, to}）
async function cpOp(res, data, cfg) {
  const src = resolveAllowedPath(data.from, cfg);
  let dst = resolveAllowedPath(data.to, cfg);
  // 目标是已存在目录时自动拼上源文件名（"复制到"传目录路径的常见用法）；
  // 否则 copyfile 对目录目标报 EPERM（2026-12-16 实测）。目标不存在=视为完整目标文件路径
  try {
    const dstSt = await fs.promises.stat(dst);
    if (dstSt.isDirectory()) dst = path.win32.join(dst, path.win32.basename(src));
  } catch {}
  if (path.win32.normalize(src).toLowerCase() === path.win32.normalize(dst).toLowerCase()) {
    throw new Error('source and destination are the same');
  }
  const st = await fs.promises.stat(src);
  if (!st.isDirectory()) {
    const extCheck = checkExtension(dst, cfg);
    if (!extCheck.ok) return sendJson(res, 403, { ok: false, error: extCheck.reason });
  }
  // 分级：大/递归复制（跨盘或 >50 文件）默认 202，小复制同步快路径
  const mode = decideAsync({ heavy: isCrossVolume(src, dst) || (st.isDirectory() && quickCount(src) > ASYNC_FILE_THRESHOLD), data, defaultAsync: false });
  if (mode.useAsync) {
    const job = createJob('cp', data.idempotencyKey);
    jobRun(job, async () => {
      await jobSafePath(src, cfg); await jobSafePath(dst, cfg);
      await copyRecursive(src, dst, cfg, job.abortSig);
      indexWrite(dst);
    });
    return sendJob(res, job, mode.note);
  }
  await copyRecursive(src, dst);
  indexWrite(dst);   // 库同步
  sendJson(res, 200, { ok: true });
}

// —— 有界并发池（2026-12-15 性能改造）：I/O 密集批量条目按上限并发，防 HDD 随机寻道退化
// 与句柄耗尽；返回 [{item, error}] 错误清单（部分失败语义，调用方决定整体成败）。
function withConcurrencyLimit(items, limit, fn) {
  const lim = Math.max(1, Math.min(Number(limit) || 4, 32));
  const errors = [];
  let idx = 0, active = 0, settled = 0;
  return new Promise((resolve) => {
    if (!items.length) return resolve(errors);
    const pump = () => {
      while (active < lim && idx < items.length) {
        const item = items[idx++];
        active++;
        Promise.resolve().then(() => fn(item))
          .catch((e) => errors.push({ item, error: e }))
          .finally(() => { active--; settled++; if (settled === items.length) resolve(errors); else pump(); });
      }
    };
    pump();
  });
}

// 执行前真实路径复核（2026-12-15）：后台/递归执行时入队路径可能已被替换为符号链接（TOCTOU），
// 执行前再解析真实路径并复核 roots/deniedPaths，防重解析点逃出安全作用域。
function assertRealpathAllowed(realPath, cfg) {
  const norm = normalizeAbs(realPath);
  if (isDenied(norm, cfg)) { const e = new Error('forbidden path: denied'); e.status = 403; throw e; }
  // roots 同做长名展开再比（2026-12-15）：Windows 8.3 短名/连接点形态的 root 若不展开，
  // realpath 后的长名与 root 字符串前缀失配会误拒合法路径（realpath recheck false-positive）
  const expandRoot = r => {
    const base = String(r).replace(/[*?]/g, '');
    // .native 才展开 8.3 短名/连接点（与 jobSafePath 同款），普通 realpathSync 不展开
    try { return normalizeAbs(fs.realpathSync.native(base)); } catch (e) { return normalizeAbs(base); }
  };
  for (const name of Object.keys(cfg.sources)) {
    const src = cfg.sources[name];
    if (!src || (src.type && src.type !== 'local')) continue;
    const rs = (src.roots || []).map(expandRoot);
    if (matchAnyRoot(norm, rs) || matchAnyRoot(norm, src.roots)) return;
  }
  const e = new Error('forbidden path (realpath recheck)');
  e.status = 403;
  throw e;
}

// 跨盘移动防丢数据（2026-12-15）：复制完成后校验（文件数+总字节一致）才删源；
// 不一致则保留源并抛错（fail-closed，绝不先删源），目标记录为待清理。
// 2026-12-16 改异步：旧同步双树 readdirSync/statSync 遍历会阻塞 event loop（大目录校验期间
// 所有 /api/ls 排队=前端"操作中无法进入其他目录"），现全 promises 让出主线程。
async function verifyCopyComplete(src, dst) {
  const count = async (p) => {
    let n = 0, bytes = 0;
    const walk = async (d) => {
      let ents;
      try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch (e) { return; }
      for (const ent of ents) {
        const f = path.win32.join(d, ent.name);
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) await walk(f);
        else { n++; try { bytes += (await fs.promises.stat(f)).size; } catch {} }
      }
    };
    await walk(p);
    return { n, bytes };
  };
  const a = await count(src), b = await count(dst);
  if (a.n !== b.n || a.bytes !== b.bytes) {
    throw new Error(`copy verification failed: src(${a.n} files/${a.bytes}B) != dst(${b.n} files/${b.bytes}B), source kept`);
  }
}

async function copyRecursive(src, dst, cfg, abortSig) {
  if (abortSig && abortSig.cancelled) { const e = new Error('cancelled'); e.status = 499; throw e; }
  cfg = cfg || loadConfig();
  const st = await fs.promises.lstat(src);
  if (st.isSymbolicLink()) {
    const real = await fs.promises.realpath(src).catch(() => '');
    if (!real) throw new Error('broken symlink: ' + src);
    assertRealpathAllowed(real, cfg);
    await copyRecursive(real, dst, cfg, abortSig);
    return;
  }
  if (st.isDirectory()) {
    // 防止把目录复制进自身内部形成死循环
    const srcPrefix = path.win32.normalize(src).toLowerCase() + path.sep;
    if (path.win32.normalize(dst).toLowerCase().startsWith(srcPrefix)) {
      throw new Error('cannot copy a directory into itself');
    }
    await fs.promises.mkdir(dst, { recursive: true });
    const ents = await fs.promises.readdir(src, { withFileTypes: true });
    const errs = await withConcurrencyLimit(ents, cfg.ioConcurrency, (ent) =>
      copyRecursive(path.win32.join(src, ent.name), path.win32.join(dst, ent.name), cfg, abortSig));
    if (errs.length) {
      const e = new Error('copy partial failure: ' + errs.length + '/' + ents.length + ' items failed');
      e.partial = true;
      e.failures = errs.map(x => ({ name: x.item && x.item.name, error: String(x.error && x.error.message || x.error) }));
      throw e;
    }
    try { await fs.promises.utimes(dst, st.atime, st.mtime); } catch {}
  } else if (st.isFile()) {
    await fs.promises.copyFile(src, dst);
    try {
      await fs.promises.utimes(dst, st.atime, st.mtime);
      await fs.promises.chmod(dst, st.mode & 0o777);
    } catch {}
  }
}

async function writeFileOp(res, data, cfg) {
  const file = resolveAllowedPath(data.path, cfg);
  const content = String(data.content || '');
  const extCheck = checkExtension(file, cfg);
  if (!extCheck.ok) return sendJson(res, 403, { ok: false, error: extCheck.reason });
  await fs.promises.writeFile(file, content, 'utf8');
  sendJson(res, 200, { ok: true, path: file });
}

// —— 用系统默认程序打开文件/文件夹 ——
// explorer.exe 参数数组传递，不经任何 shell 解释（防命令注入；勿改回 cmd /c start）
function openWithSystem(targetPath) {
  const child = spawn('explorer.exe', [targetPath], {
    windowsHide: true, detached: true, stdio: ['ignore', 'ignore', 'ignore']
  });
  child.on('error', () => {
    try {
      spawn('rundll32.exe', ['url.dll,FileProtocolHandler', targetPath], {
        windowsHide: true, detached: true, stdio: ['ignore', 'ignore', 'ignore']
      }).unref();
    } catch (_) {}
  });
  child.unref();
}

// Windows 非法文件名字符（含控制字符）：出现即异常，拒绝零误伤。
// 合法元字符（& % ^ !）无需拦截——explorer.exe 参数数组传递无 shell 解释路径。
function hasUnsafeName(p) {
  return /["<>|*?\u0000-\u001f]/.test(String(p || ''));
}

async function openOp(res, data, cfg) {
  const rawPath = String((data && data.path) || '');
  const baseCheck = rawPath.indexOf('::') > 0 ? rawPath.substring(0, rawPath.indexOf('::')) : rawPath;
  try {
    if (baseCheck && isRecycleChild(normalizeAbs(baseCheck))) {
      return sendJson(res, 403, { ok: false, error: 'recycle bin items cannot be opened with system apps' });
    }
  } catch {}
  // 扩展名黑名单统一前置（2026-11-18 定正）：.lnk 在黑名单 → 全面封禁；不在 → 走下方追溯
  const extCheck = checkExtension(data.path || '', cfg);
  if (!extCheck.ok) return sendJson(res, 403, { ok: false, error: extCheck.reason });
  if (hasUnsafeName(data.path || '')) return sendJson(res, 400, { ok: false, error: 'invalid characters in path' });
  // 快捷方式追溯：.lnk 不在黑名单时解析真实目标按目标类型/策略打开（目标照常过黑名单）
  if (isLnkPath(data.path) && String(data.path || '').indexOf('::') < 0) {
    let plan;
    try { plan = await shortcutOpenPlan(data.path, cfg); }
    catch (e) { return sendJson(res, 403, { ok: false, error: e.message }); }
    if (plan.kind === 'url') {
      openWithSystem(plan.target);
      return sendJson(res, 200, { ok: true, path: data.path, target: plan.target, shortcut: true });
    }
    data = Object.assign({}, data, { path: plan.target });
  }
  // 压缩包虚拟路径（path.ext::entry）→ 提取到临时文件后打开
  const zipSep = (data.path || '').indexOf('::');
  if (zipSep > 0) {
    const archivePath = data.path.substring(0, zipSep);
    const entry = data.path.substring(zipSep + 2);
    const entryExtCheck = checkExtension(entry, cfg);
    if (!entryExtCheck.ok) return sendJson(res, 403, { ok: false, error: entryExtCheck.reason });
    if (hasUnsafeName(entry)) return sendJson(res, 400, { ok: false, error: 'invalid characters in entry' });
    const archiveFull = resolveAllowedPath(archivePath, cfg);
    if (!fs.existsSync(archiveFull)) throw new Error('archive not found');
    const content = await extractEntryFromArchive(archiveFull, entry);
    const os = await import('os');
    const tmpDir = path.join(os.tmpdir(), 'html-FileNest-open');
    await fs.promises.mkdir(tmpDir, { recursive: true });
    const base = path.basename(entry);
    const tmpFile = path.join(tmpDir, Date.now() + '_' + base);
    await fs.promises.writeFile(tmpFile, content);
    // 压缩包内 .lnk 同样追溯（2026-11-18）：杜绝 zip 快捷方式绕过目标黑名单
    let openTmp = tmpFile;
    if (isLnkPath(entry)) {
      let plan;
      try { plan = await shortcutOpenPlan(tmpFile, cfg); }
      catch (e) { return sendJson(res, 403, { ok: false, error: e.message }); }
      if (plan.kind === 'url' || plan.kind === 'native') {
        openWithSystem(plan.target);
        return sendJson(res, 200, { ok: true, path: data.path, target: plan.target, shortcut: true, extracted: true });
      }
      openTmp = plan.target;
    }
    openWithSystem(openTmp);
    // 打开副本延迟清理（#12）：1h 后尝试删除，被查看器占用则退避重试，24h 清扫兜底
    const tryDelete = (attempt) => {
      setTimeout(() => {
        fs.promises.unlink(tmpFile).catch(() => { if (attempt < 3) tryDelete(attempt + 1); });
      }, 3600000);
    };
    tryDelete(0);
    return sendJson(res, 200, { ok: true, path: tmpFile, extracted: true });
  }
  const target = resolveAllowedPath(data.path, cfg);
  if (!fs.existsSync(target)) throw new Error('path not found');
  openWithSystem(target);
  sendJson(res, 200, { ok: true, path: target });
}

async function uploadOp(req, res, q, cfg) {
  const dir = resolveAllowedPath(q.path, cfg);
  const name = String(q.name || '').trim();
  if (!name || /[\\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name) || isDosDeviceName(name)) {
    throw new Error('invalid name');
  }
  const full = resolveAllowedPath(path.win32.join(dir, name), cfg);
  const extCheck = checkExtension(full, cfg);
  if (!extCheck.ok) return sendJson(res, 403, { ok: false, error: extCheck.reason });
  const overwrite = q.overwrite === '1';
  if (!overwrite && fs.existsSync(full)) throw new Error('file exists: ' + name);

  const tmp = full + '.upload.' + process.pid + '.' + Date.now();
  _activeUploadTmps.add(tmp);
  journalUploadDir(dir);
  await new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(tmp);
    let done = false;
    const finish = (err) => {
      if (done) return; done = true;
      try { ws.close(); } catch (_) {}
      if (err) { try { fs.unlinkSync(tmp); } catch (_) {} reject(err); }
      else resolve();
    };
    req.on('error', finish);
    ws.on('error', finish);
    ws.on('finish', () => finish());
    req.pipe(ws);
  });

  try { if (fs.existsSync(full)) fs.unlinkSync(full); } catch (_) {}
  fs.renameSync(tmp, full);
  indexWrite(full);   // 库同步
  _activeUploadTmps.delete(tmp);
  sendJson(res, 200, { ok: true, path: full, size: fs.statSync(full).size });
}

// ============ 文件打开 / 定位（保留原 /open 语义） ============
async function handleFileOp(op, q, res, cfg) {
  let target;
  try { target = await resolveTarget(q, cfg); }
  catch (e) { return sendJson(res, 403, { ok: false, error: e.message }); }
  if (!target) return sendJson(res, 403, { ok: false, error: 'path not allowed' });

  // 扩展名黑名单统一前置（2026-11-18 定正）：.lnk 在黑名单 → 全面封禁；不在 → /open 走追溯
  const extCheck = checkExtension(target.displayPath || target.localPath || '', cfg);
  if (!extCheck.ok) {
    return sendJson(res, 403, { ok: false, error: extCheck.reason });
  }

  let localPath;
  try { localPath = await obtainLocal(target, cfg); }
  catch (e) { return sendJson(res, 404, { ok: false, error: e.message }); }

  if (op === '/exists') return sendJson(res, 200, { ok: true, exists: true, path: target.displayPath });

  if (op === '/open') {
    if (isRecycleChild(localPath)) {
      return sendJson(res, 403, { ok: false, error: 'recycle bin items cannot be opened with system apps' });
    }
    // 快捷方式追溯：.lnk 不在黑名单时解析真实目标按目标策略处理（目标照常过黑名单）
    if (isLnkPath(localPath)) {
      let plan;
      try { plan = await shortcutOpenPlan(localPath, cfg); }
      catch (e) { return sendJson(res, 403, { ok: false, error: e.message }); }
      if (plan.kind === 'url') {
        openWithSystem(plan.target);
        return sendJson(res, 200, { ok: true, path: target.displayPath, target: plan.target, shortcut: true, method: 'explorer' });
      }
      localPath = plan.target;
    }
    let replied = false;
    const reply = (data) => {
      if (replied) return;
      replied = true;
      sendJson(res, data.ok ? 200 : 500, data);
    };

    try {
      const child = spawn('explorer.exe', [localPath], {
        windowsHide: true, detached: true, stdio: ['ignore', 'ignore', 'ignore']
      });
      child.on('error', (err) => {
        sysLog('explorer 失败，降级 rundll32: ' + err.message);
        try {
          const child2 = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', localPath], {
            windowsHide: true, detached: true, stdio: ['ignore', 'ignore', 'ignore']
          });
          child2.on('error', () => reply({ ok: false, error: '系统拒绝执行打开命令' }));
          child2.unref();
          reply({ ok: true, path: target.displayPath, local: localPath, method: 'rundll32-fallback' });
        } catch (e2) {
          reply({ ok: false, error: '系统拒绝执行' });
        }
      });
      child.unref();
      setTimeout(() => {
        reply({ ok: true, path: target.displayPath, local: localPath, method: 'explorer' });
      }, 100);
    } catch (e) {
      reply({ ok: false, error: 'open failed: ' + e.message });
    }
    return;
  }

  if (op === '/reveal') {
    try {
      // 路径含逗号时 explorer 的 /select, 切分会误解析 → 退化为打开所在文件夹（#20）
      const sel = localPath.includes(',')
        ? [path.win32.dirname(localPath)]
        : ['/select,', localPath];
      spawn('explorer.exe', sel,
        { windowsHide: false, detached: true, stdio: ['ignore', 'ignore', 'ignore'] }).unref();
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: 'reveal failed: ' + e.message });
    }
  }

  if (op === '/open-folder') {
    try {
      const folderPath = path.win32.dirname(localPath);
      spawn('explorer.exe', [folderPath],
        { windowsHide: false, detached: true, stdio: ['ignore', 'ignore', 'ignore'] }).unref();
      return sendJson(res, 200, { ok: true, folder: folderPath });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: 'open folder failed: ' + e.message });
    }
  }
}

function checkExtension(filePath, cfg) {
  // 去掉尾部点/空格再取扩展名，防 "evil.exe." / "evil.exe " 绕过（Windows 会忽略尾部点空格）
  const normalized = String(filePath).replace(/[. ]+$/, '');
  const ext = path.win32.extname(normalized).toLowerCase();
  if (cfg.blockExecutables && ext && cfg.blockedExtensions.indexOf(ext) >= 0) {
    return { ok: false, reason: 'executable blocked: ' + ext };
  }
  if (cfg.allowedExtensions.length > 0) {
    if (!ext) return { ok: false, reason: 'file has no extension' };
    if (cfg.allowedExtensions.indexOf(ext) < 0) {
      return { ok: false, reason: 'extension not in whitelist: ' + ext };
    }
  }
  return { ok: true };
}

// ============ Resolver（含根目录自身匹配修复） ============
function wildcardToRegex(pattern) {
  const esc = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp('^' + esc.replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
}

function matchAnyRoot(absPath, roots) {
  // normalizeAbs 而非 path.win32.normalize：后者会把 UNC 主机根 \\host 吞成 \host（2026-11-18 修）
  let norm;
  try { norm = normalizeAbs(absPath); } catch (e) { return false; }
  const nl = norm.toLowerCase();
  for (const r of roots) {
    if (!r) continue;
    const rl = r.toLowerCase();

    if (!/[?*]/.test(r)) {
      const rClean = rl.replace(/[\\\/]$/, '');
      const nClean = nl.replace(/[\\\/]$/, '');
      if (nClean === rClean) return true;
      if (nClean.startsWith(rClean + '\\')) return true;
      continue;
    }

    if (rl === '*' || rl === '**') return true;

    if (rl.endsWith('\\*') || rl.endsWith('/*')) {
      const prefix = rl.slice(0, -2);
      if (nl === prefix) return true;
      if (nl.startsWith(prefix + '\\') || nl.startsWith(prefix + '/')) return true;
    }

    const pat = rl.endsWith('*') ? rl : rl + '*';
    if (wildcardToRegex(pat).test(norm)) return true;
  }
  return false;
}

async function resolveTarget(q, cfg) {
  if (q.source) {
    const src = cfg.sources[q.source];
    if (!src) throw new Error('unknown source: ' + q.source);
    const rel = String(q.path || '').replace(/^[\\\/]+/, '');
    if (!rel) throw new Error('path required');
    if (/[\x00-\x1f]/.test(rel)) throw new Error('invalid characters');

    if (!src.type || src.type === 'local') {
      const candidates = [];
      for (const root of (src.roots || [])) {
        if (root === '*' || root === '**') {
          let abs;
          try { abs = path.win32.normalize(rel); } catch (e) { continue; }
          if (!abs.startsWith('\\\\') && !/^[A-Za-z]:\\/.test(abs)) continue;
          candidates.push(abs);
        } else {
          const base = root.replace(/[*?]/g, '');
          const abs = path.win32.join(base, rel);
          if (!matchAnyRoot(abs, [root])) continue;
          candidates.push(abs);
        }
      }
      if (!candidates.length) throw new Error('path escapes all roots');
      const chosen = src.tryAll === false
        ? candidates[0]
        : candidates.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } }) || candidates[0];
      return { type: 'local', displayPath: chosen, localPath: chosen, source: q.source };
    }
    if (src.type === 'http') {
      const base = src.base.endsWith('/') ? src.base : src.base + '/';
      const safeRel = rel.split(/[\\\/]/).map(encodeURIComponent).join('/');
      const url = base + safeRel;
      checkHost(url, cfg);
      return { type: 'http', displayPath: url, url, source: q.source, auth: src.auth };
    }
    throw new Error('unsupported source type');
  }

  const abs = String(q.path || '');
  if (!abs) throw new Error('path required');
  if (/[\x00-\x1f]/.test(abs)) throw new Error('invalid characters');
  let norm;
  try { norm = normalizeAbs(abs); } catch (e) { throw new Error('invalid path'); }
  if (!norm.startsWith('\\\\') && !/^[A-Za-z]:\\/.test(norm)) {
    throw new Error('must be absolute path');
  }

  for (const name of Object.keys(cfg.sources)) {
    const src = cfg.sources[name];
    if (!src || (src.type && src.type !== 'local')) continue;
    if (matchAnyRoot(norm, src.roots)) {
      return { type: 'local', displayPath: norm, localPath: norm, source: name };
    }
  }
  throw new Error('path not in any configured source');
}

function checkHost(urlStr, cfg) {
  if (!cfg.allowedHosts || !cfg.allowedHosts.length) return;
  const u = new URL(urlStr);
  if (cfg.allowedHosts.indexOf(u.hostname.toLowerCase()) < 0) {
    throw new Error('host not allowed: ' + u.hostname);
  }
}

// ============ Fetcher ============
async function obtainLocal(target, cfg) {
  if (target.type === 'local') {
    if (!fs.existsSync(target.localPath)) {
      throw new Error('file not found or no access: ' + target.displayPath);
    }
    return target.localPath;
  }
  if (target.type === 'http') return await downloadToCache(target, cfg);
  throw new Error('unsupported target type');
}

async function downloadToCache(target, cfg) {
  const cacheDir = cfg.cacheDir;
  if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });

  const urlPath = new URL(target.url).pathname;
  const ext = path.win32.extname(urlPath) || '.dat';
  const hash = crypto.createHash('sha1')
    .update(target.url + (target.auth ? target.auth.user : ''))
    .digest('hex').slice(0, 16);
  const fpath = path.join(cacheDir, hash + ext);

  if (fs.existsSync(fpath)) {
    const st = fs.statSync(fpath);
    if ((Date.now() - st.mtimeMs) / 3600000 < cfg.cacheMaxAgeHours) {
      try { fs.utimesSync(fpath, new Date(), new Date()); } catch {}
      return fpath;
    }
  }

  const tmp = fpath + '.part.' + process.pid;
  try {
    await httpDownload(target.url, tmp, {
      timeoutMs: cfg.downloadTimeoutMs,
      auth: target.auth
    });
    if (fs.existsSync(fpath)) fs.unlinkSync(fpath);
    fs.renameSync(tmp, fpath);
    return fpath;
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw new Error('download failed: ' + e.message);
  }
}

function httpDownload(urlStr, destPath, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const headers = {};
    if (opts.auth && opts.auth.user) {
      headers['Authorization'] = 'Basic ' +
        Buffer.from(opts.auth.user + ':' + (opts.auth.pass || '')).toString('base64');
    }
    const req = lib.get(u, { headers, timeout: opts.timeoutMs }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const next = new URL(res.headers.location, u).toString();
        res.resume();
        return httpDownload(next, destPath, opts).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      pipeAsync(res, fs.createWriteStream(destPath)).then(resolve, reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// —— 缩略图缓存清单（cacheDir/thumbs-manifest.json）：
// 记录每个缩略图文件名对应的源文件路径与元数据，供自动清理时保护收藏夹目录文件的缩略图
// （只要源文件仍存在就保留，仅清理源文件已不存在的缩略图）。
const _thumbManifestMem = new Map();

function thumbManifestPath(cacheDir) {
  return path.join(cacheDir, 'thumbs-manifest.json');
}

function loadThumbManifest(cacheDir) {
  const k = path.resolve(cacheDir).toLowerCase();
  if (_thumbManifestMem.has(k)) return _thumbManifestMem.get(k);
  let m = {};
  try {
    const raw = JSON.parse(fs.readFileSync(thumbManifestPath(cacheDir), 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) m = raw;
  } catch {}
  _thumbManifestMem.set(k, m);
  return m;
}

function saveThumbManifest(cacheDir, manifest) {
  const k = path.resolve(cacheDir).toLowerCase();
  _thumbManifestMem.set(k, manifest);
  const mp = thumbManifestPath(cacheDir);
  try {
    if (!Object.keys(manifest).length) {
      if (fs.existsSync(mp)) fs.unlinkSync(mp);
      return;
    }
    const tmp = mp + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(manifest));
    fs.renameSync(tmp, mp);
  } catch {}
}

function recordThumbCache(cfg, fileName, sourcePath, mtimeMs, size, edge, keepIfExists) {
  if (!cfg || !cfg.cacheDir || !fileName || !sourcePath) return;
  const m = loadThumbManifest(cfg.cacheDir);
  const prev = m[fileName];
  const nextEdge = edge || THUMB_EDGE;
  const nextKeep = !!keepIfExists;
  if (prev && prev.path === sourcePath && prev.mtime === (mtimeMs || 0) && prev.size === (size || 0) &&
      (prev.edge || THUMB_EDGE) === nextEdge && !!prev.keepIfExists === nextKeep) return;
  m[fileName] = { path: sourcePath, mtime: mtimeMs || 0, size: size || 0, edge: nextEdge, keepIfExists: nextKeep, ts: Date.now() };
  saveThumbManifest(cfg.cacheDir, m);
}

async function cleanupCache(force) {
  const cfg = loadConfig();
  if (!fs.existsSync(cfg.cacheDir)) return;
  const maxMs = (cfg.cacheMaxAgeHours || 24) * 3600000;
  const now = Date.now();
  const thumbsDir = path.join(cfg.cacheDir, 'thumbs');
  const thumbsDirKey = path.resolve(thumbsDir).toLowerCase();
  const manifestName = 'thumbs-manifest.json';

  // 强制清理（/cache/clear）：全量清空缓存与缩略图清单
  if (force) {
    const sweepAll = (dir, depth) => {
      let entries;
      try { entries = fs.readdirSync(dir); } catch { return; }
      for (const f of entries) {
        const full = path.join(dir, f);
        try {
          const st = fs.lstatSync(full);
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) {
            if (depth < 8) sweepAll(full, depth + 1);
            try { if (fs.readdirSync(full).length === 0) fs.rmdirSync(full); } catch {}
          } else if (st.isFile()) {
            fs.unlinkSync(full);
          }
        } catch {}
      }
    };
    sweepAll(cfg.cacheDir, 0);
    _thumbManifestMem.delete(path.resolve(cfg.cacheDir).toLowerCase());
    return;
  }

  // 自动清理：收藏夹目录文件的缩略图仅当源文件已不存在时才清理，源文件仍在则永久保留；
  // 非收藏夹目录文件与其余缓存维持按 cacheMaxAgeHours 过期清理。
  const favDirs = expandFavoriteDirs(cfg);
  const favDirKeys = favDirs.map(d => d.replace(/[\\\/]+$/, '').toLowerCase() + '\\');
  const manifest = loadThumbManifest(cfg.cacheDir);
  let manifestDirty = false;

  const sweep = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir); } catch { return; }
    const inThumbsDir = path.resolve(dir).toLowerCase() === thumbsDirKey;
    for (const f of entries) {
      if (depth === 0 && (f === manifestName || f.startsWith(manifestName + '.tmp.'))) continue;
      const full = path.join(dir, f);
      try {
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          if (depth < 8) sweep(full, depth + 1);
          try { if (fs.readdirSync(full).length === 0) fs.rmdirSync(full); } catch {}
        } else if (st.isFile()) {
          if (inThumbsDir) {
            const meta = manifest[f];
            if (meta && meta.path && (isPathInDirs(meta.path, favDirKeys) || meta.keepIfExists)) {
              let keepSrc = false;
              try {
                const sst = fs.statSync(meta.path);
                if (sst.isFile()) {
                  if (isPathInDirs(meta.path, favDirKeys)) keepSrc = true;
                  else if ((!meta.mtime || Math.abs(sst.mtimeMs - meta.mtime) < 2000) && (!meta.size || sst.size === meta.size)) keepSrc = true;
                }
              } catch { keepSrc = false; }
              if (keepSrc) continue;   // 源文件仍存在且未变：保留缩略图，不按时间清理
              fs.unlinkSync(full);
              delete manifest[f];
              manifestDirty = true;
              continue;
            }
            if (now - st.mtimeMs > maxMs) {
              fs.unlinkSync(full);
              if (meta) { delete manifest[f]; manifestDirty = true; }
            }
          } else if (now - st.mtimeMs > maxMs) {
            fs.unlinkSync(full);
          }
        }
      } catch {}
    }
  };
  sweep(cfg.cacheDir, 0);

  // 清理清单中已无对应缓存文件的残留条目
  const liveThumbs = new Set();
  try {
    if (fs.existsSync(thumbsDir)) {
      for (const f of fs.readdirSync(thumbsDir)) liveThumbs.add(f);
    }
  } catch {}
  for (const k of Object.keys(manifest)) {
    if (!liveThumbs.has(k)) {
      delete manifest[k];
      manifestDirty = true;
    }
  }
  if (manifestDirty) saveThumbManifest(cfg.cacheDir, manifest);
}

// —— 临时文件兜底回收（#11/#12）——
// 上传残留（.upload.<pid>.<ts>）：进程崩溃/断电后残留目标目录，靠目录日志 + 24h 阈值清扫；
// 压缩包"用系统程序打开"副本（%TEMP%\html-FileNest-open）：同样 24h 阈值清扫。
const _activeUploadTmps = new Set();
const UPLOAD_JOURNAL = path.join(INSTALL_DIR, 'upload-journal.json');
function journalUploadDir(dir) {
  try {
    let arr = [];
    try { arr = JSON.parse(fs.readFileSync(UPLOAD_JOURNAL, 'utf8')) || []; } catch (_) {}
    if (!Array.isArray(arr)) arr = [];
    if (arr.indexOf(dir) < 0) {
      arr.push(dir);
      if (arr.length > 50) arr = arr.slice(-50);
      fs.writeFileSync(UPLOAD_JOURNAL, JSON.stringify(arr));
    }
  } catch (_) {}
}
function sweepStaleTemp() {
  const now = Date.now();
  const maxMs = 24 * 3600000;
  const cleanDir = (dir, re) => {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (re && !re.test(f)) continue;
        const full = path.join(dir, f);
        try {
          const st = fs.statSync(full);
          if (st.isFile() && now - st.mtimeMs > maxMs) fs.unlinkSync(full);
        } catch (_) {}
      }
    } catch (_) {}
  };
  // 上传残留：只扫日志记录过的目录，避免全盘扫描
  try {
    let arr = [];
    try { arr = JSON.parse(fs.readFileSync(UPLOAD_JOURNAL, 'utf8')) || []; } catch (_) {}
    if (Array.isArray(arr)) for (const dir of arr) cleanDir(dir, /\.upload\.\d+\.\d+$/);
  } catch (_) {}
  // 压缩包打开副本
  cleanDir(path.join(os.tmpdir(), 'html-FileNest-open'), null);
}
// 进程退出时尽力清理进行中的上传临时文件（崩溃/断电路径由 journal 清扫兜底）
process.on('exit', () => {
  for (const t of _activeUploadTmps) { try { fs.unlinkSync(t); } catch (_) {} }
});

// ============ 工具 ============
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}
function isAdmin() {
  // 100% 免疫中英文/GBK/UTF-8 编码差异的真管理员（High IL）判定：
  // 1) 优先使用 .NET WindowsPrincipal.IsInRole(Administrator)，纯 ASCII 输出 True/False，
  //    普通用户与 UAC 未提权管理员（Medium IL）均返回 False，仅真正 High IL 管理员返回 True；
  // 2) 兜底使用写入 C:\Windows\System32 受保护系统目录探针（普通用户/未提权管理员必失败）。
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command', "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"],
      { encoding: 'utf8', windowsHide: true, creationFlags: PS_CREATION_FLAGS, timeout: 8000 });
    if (r && r.status === 0 && r.stdout != null) {
      const s = String(r.stdout).trim().toLowerCase();
      if (s === 'true') return true;
      if (s === 'false') return false;
    }
  } catch {}
  try {
    const probe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', '.fn_adm_' + process.pid + '.tmp');
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);
    return true;
  } catch { return false; }
}
function elevateSelf(args) {
  const isZh = UI_LANG !== 1;
  const exe = process.execPath.replace(/'/g, "''");
  let ps = "Start-Process -FilePath '" + exe + "'";
  if (args && args.length) {
    ps += ' -ArgumentList ' + args.map(a => "'" + a.replace(/'/g, "''") + "'").join(',');
  }
  ps += ' -Verb RunAs; Write-Output \'OK\'' + ' } catch { Write-Output \'FAIL\' }';
  ps = 'try { ' + ps;
  let ok = false;
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
      { encoding: 'utf8', windowsHide: true });
    ok = (r.stdout || '').includes('OK');
  } catch {}
  if (!ok) {
    // UAC 取消/静默失败：按 UI_LANG 纯单语反馈，不再无声退出、不再中英混杂
    const failMsg = isZh
      ? '需要管理员权限。请右键安装包，选择“以管理员身份运行”。'
      : 'Administrator privileges are required. Please right-click the installer and select "Run as administrator".';
    if (UI_STEP_FILE) { try { fs.appendFileSync(UI_STEP_FILE, 'FAIL: ' + failMsg + '\n'); } catch {} }
    try { showMsg(isZh ? (APP_NAME + ' 安装') : (APP_NAME + ' Setup'), failMsg, 'Warning'); } catch (e2) {}
  }
  process.exit(0);
}
function makeCert() {
  // 优先走原生 uihost.exe --make-cert（零 PowerShell、零黑框）；失败再退回 runPS
  const uh = getUiHost();
  if (uh) {
    try {
      const r = spawnSync(uh, ['--make-cert', CERT_CN, PFX_PATH, CER_PATH, PFX_PASS],
        { encoding: 'utf8', windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
      if (r && r.status === 0 && fs.existsSync(PFX_PATH) && fs.existsSync(CER_PATH)) return;
      sysLog('native cert failed (status=' + (r && r.status) + '), fallback to powershell');
    } catch (e) {
      sysLog('native cert error, fallback to powershell: ' + (e && e.message || e));
    }
  }
  const ps = `
$ErrorActionPreference = 'Stop'
try {
  $c = New-SelfSignedCertificate -Subject 'CN=${CERT_CN} Local' -DnsName 'localhost','127.0.0.1' ` +
    `-CertStoreLocation Cert:\\LocalMachine\\My -NotAfter (Get-Date).AddYears(10) ` +
    `-KeyExportPolicy Exportable -KeyLength 2048
  $p = ConvertTo-SecureString -String '${PFX_PASS}' -Force -AsPlainText
  Export-PfxCertificate -Cert $c -FilePath '${PFX_PATH}' -Password $p | Out-Null
  $c | Export-Certificate -FilePath '${CER_PATH}' -Type CERT | Out-Null
  Import-Certificate -FilePath '${CER_PATH}' -CertStoreLocation Cert:\\LocalMachine\\Root | Out-Null
  Write-Output 'OK'
} catch { Write-Output ('ERR:' + $_.Exception.Message) }
`;
  const r = runPS(ps);
  if (!/OK/.test(r.stdout || '')) sysLog('cert warning: ' + (r.stdout || r.stderr || ''));
}
const PS_CREATION_FLAGS = 0x08000000;   // Win32 CREATE_NO_WINDOW：彻底禁止控制台/Windows Terminal 闪窗
function runPS(script, timeoutMs) {
  return spawnSync('powershell',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand',
     Buffer.from(script, 'utf16le').toString('base64')],
    { encoding: 'utf8', windowsHide: true, creationFlags: PS_CREATION_FLAGS, timeout: timeoutMs || 60000 });
}
function showMsg(title, msg, icon) {
  // 原生 uihost 提示框优先（秒开，2026-12-17）；Error/Warning 图标与 powershell 兜底走原路。
  // 不带 windowsHide（bun 的 windowsHide=SW_HIDE 会藏掉 WinForms 窗口）
  const uh = getUiHost();
  if (uh && icon !== 'Error' && icon !== 'Warning') {
    try {
      const full = String(title) + (msg ? "\n\n" + String(msg) : '');
      const r = spawnSync(uh, ['--msg', full], { stdio: ['ignore', 'ignore', 'ignore'] });
      if (r && r.status === 0) return;
    } catch {}
  }
  const t = String(title).replace(/'/g, "''");
  const m = (t + "\n\n" + String(msg)).replace(/'/g, "''").replace(/\r?\n/g, "' + [char]10 + '");
  const ic = icon === 'Error' ? 'Error' : (icon === 'Warning' ? 'Warning' : 'Information');
  runPS("Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('" + m + "', '" + t + "', 'OK', '" + ic + "') | Out-Null");
}
function taskExists(name) {
  return spawnSync('schtasks', ['/query', '/tn', name],
    { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }).status === 0;
}
function portOpen(port) {
  return new Promise(resolve => {
    const s = net.connect({ host: HOST, port });
    let done = false;
    const fin = ok => { if (!done) { done = true; s.destroy(); resolve(ok); } };
    s.once('connect', () => fin(true));
    s.once('error', () => fin(false));
    s.setTimeout(800, () => fin(false));
  });
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
// 安装 UI 状态（2026-12-16 安装向导）：UI_LANG 0=中文 1=English；UI_STEP_FILE 非空时步骤行同步写文件供进度窗轮询
let UI_LANG = 0;
let UI_STEP_FILE = null;
// 纯后台/技术日志：只写控制台，绝不污染面向用户的安装/卸载向导进度界面
function sysLog(s) {
  try { console.log('[html-FileNest] ' + s); } catch {}
}
function clearUiStatFile() {
  if (!UI_STEP_FILE) return;
  try {
    const sf = UI_STEP_FILE + '.stat';
    if (fs.existsSync(sf)) fs.unlinkSync(sf);
  } catch {}
}
// 面向用户的安装/卸载向导步骤日志
function log(s, sEn) {
  const out = (UI_LANG === 1 && sEn) ? sEn : s;
  try { console.log('[html-FileNest] ' + out); } catch {}
  if (UI_STEP_FILE) {
    clearUiStatFile();
    try { fs.appendFileSync(UI_STEP_FILE, out + '\n'); } catch {}
  }
}
function logUpdate(s, sEn) {
  const out = (UI_LANG === 1 && sEn) ? sEn : s;
  try { console.log('[html-FileNest] ' + out); } catch {}
  if (UI_STEP_FILE) {
    clearUiStatFile();
    try { fs.appendFileSync(UI_STEP_FILE, 'UPD:' + out + '\n'); } catch {}
  }
}
function logSlot(slotId, s, sEn) {
  const out = (UI_LANG === 1 && sEn) ? sEn : s;
  try { console.log('[html-FileNest] ' + out); } catch {}
  if (UI_STEP_FILE) {
    clearUiStatFile();
    try { fs.appendFileSync(UI_STEP_FILE, 'SLOT:' + slotId + '|' + out + '\n'); } catch {}
  }
}
// 临时状态提示：写入独立旁路文件 UI_STEP_FILE + '.stat'，绝不向步骤列表文件写入任何协议前缀
function logStat(s, sEn) {
  const out = (UI_LANG === 1 && sEn) ? sEn : s;
  try { console.log('[html-FileNest] ' + out); } catch {}
  if (UI_STEP_FILE) {
    try { fs.writeFileSync(UI_STEP_FILE + '.stat', out, 'utf8'); } catch {}
  }
}
function logMaxSteps(n) {
  if (UI_STEP_FILE && n > 0) { try { fs.appendFileSync(UI_STEP_FILE, 'MAX:' + String(n) + '\n'); } catch {} }
}

// ============ UI 页面 ============
// UI 已抽离为独立文件 index.html（部署于 INSTALL_DIR 或与本文件同目录），
// 由 serveUI() 在运行时读取并对外提供，不再内嵌于本 JS 中。

// ============ 分享（2.5.0，单机专属，需求外零改动） ============
// 拍板（2026-12-02 用户）：不做应用区分/二级菜单——一级菜单点"分享"= 复制文件到剪贴板，
// 提示用户去社交应用（微信/QQ/钉钉等）自行粘贴发送；仅本机客户端可用（isLocalRequest 门禁）。
function sharePsQuote(s) { return String(s).replace(/'/g, "''"); }

// PowerShell 执行（EncodedCommand 免引号注入 + -STA 剪贴板要求 + 超时强杀，gdiFallback 同款纪律）
async function sharePsRun(script, timeoutMs) {
  try {
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, creationFlags: PS_CREATION_FLAGS, stdio: ['ignore', 'pipe', 'ignore'] });
    const killTimer = setTimeout(() => { try { proc.kill(); } catch {} }, timeoutMs || 15000);
    const { code, out } = await new Promise((resolve) => {
      const chunks = [];
      proc.stdout.on('data', (c) => chunks.push(c));
      proc.once('error', () => resolve({ code: -1, out: '' }));
      proc.once('close', (c) => resolve({ code: c, out: Buffer.concat(chunks).toString('utf8') }));
    });
    clearTimeout(killTimer);
    return { code, out: String(out || '').trim() };
  } catch (e) { return { code: -1, out: 'ERR:' + String(e && e.message || e) }; }
}

function shareClipboardPs(files) {
  const list = files.map(f => '  [void]$l.Add(\'' + sharePsQuote(f) + '\')').join('\n');
  return [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$l = New-Object System.Collections.Specialized.StringCollection',
    list,
    '[System.Windows.Forms.Clipboard]::SetFileDropList($l)',
    '[Console]::Out.Write("OK")'
  ].join('\n');
}

// 2026-12-02 用户拍板简化：砍掉应用探测/发送动词/Outlook 等通道，只留"复制到剪贴板"



async function shareCopyOp(req, res, data, cfg) {
  if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'local only' });
  const raw = Array.isArray(data.paths) ? data.paths : [];
  if (!raw.length || raw.length > 50) return sendJson(res, 400, { ok: false, error: 'bad paths' });
  // 路径安全：黑名单/越界/危险字符/压缩包虚拟路径全拒；目录拒（拍板 4：文件夹不参与分享）
  // 分享与下载不对受限后缀名做拦截（2026-12-20 拍板），仅做路径安全与类型校验
  const files = [];
  for (const p0 of raw) {
    const p = String(p0 || '');
    if (!p || p.indexOf('::') >= 0) return sendJson(res, 400, { ok: false, error: 'archive entries not shareable' });
    if (hasUnsafeName(p)) return sendJson(res, 400, { ok: false, error: 'invalid characters in path' });
    const full = resolveAllowedPath(p, cfg);
    const st = fs.statSync(full);
    if (!st.isFile()) return sendJson(res, 400, { ok: false, error: 'only files can be shared' });
    files.push(full);
  }
  const r = await sharePsRun(shareClipboardPs(files), 15000);
  if (r.out === 'OK') return sendJson(res, 200, { ok: true });
  return sendJson(res, 500, { ok: false, error: 'clipboard failed: ' + r.out.slice(0, 200) });
}


// ============ 自更新（v2.4.2.0 起，2026-12-06 拍板：不买签名、GitHub 直连、本版号 2.4.2.0 实测升到已发布 v2.5.0.0） ============
// 机制：服务端启动 30s 后静默查 GitHub Releases（此后每 4h；失败静默降级，不影响主功能），
// 发现新版→界面横幅提示；先下载+校验就绪，安装须用户在界面点"下载并安装"（绝不自动安装）。
// 安装=换手续：复制自身为 htmlfn-updater.exe 当执行人（改名避开 uninstallProduct 按名清场），
// 由它启动新版 exe 裸跑 doAuto 全新替换（keep 白名单保 config/证书/索引/回收站），随后
// /ping 健康检查 + exe 版本元数据双验证，失败回滚 prev 备份并拉回旧服务。
// 红线：不碰用户数据；更新失败不影响主功能；非本机客户端一律 403；进程只按 PID 精确定点杀。
const UPDATE_REPO = 'FatFatYoung/html-FileNest';
const UPDATE_ASSET_RE = /^html-FileNest-(\d+\.\d+\.\d+\.\d+)-x64\.exe$/i;

function updateStagingRoot() { return path.join(os.tmpdir(), 'htmlfn_update'); }
function updateStatePath() { return path.join(INSTALL_DIR, 'update_state.json'); }
function loadUpdateMeta() {
  try { return JSON.parse(fs.readFileSync(updateStatePath(), 'utf8')) || {}; } catch (e) { return {}; }
}
function saveUpdateMeta(obj) {
  try { fs.writeFileSync(updateStatePath(), JSON.stringify(obj, null, 2), 'utf8'); } catch {}
}
// 四段点分版本比较；tag 可带 v 前缀
function compareVer(a, b) {
  const pa = String(a).replace(/^[vV]/, '').split('.'), pb = String(b).replace(/^[vV]/, '').split('.');
  for (let i = 0; i < 4; i++) {
    const x = parseInt(pa[i] || '0', 10) || 0, y = parseInt(pb[i] || '0', 10) || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
let _upd = {
  state: 'idle',          // idle | available | downloading | ready | installing | failed
  latest: '', notes: '', assetName: '', assetSize: 0, assetUrl: '',
  sha256: '', sha256Url: '', dlPath: '', dlBytes: 0, dlSha256: '',
  error: '', checkedAt: 0
};
function updSnapshot() {
  const meta = loadUpdateMeta();
  return Object.assign({}, _upd, {
    current: SERVICE_VER,
    skipped: (meta.skipped || []).map(String),
    lastResult: meta.result || '', lastTo: meta.to || '', lastError: meta.error || ''
  });
}
async function checkForUpdate(manual) {
  const cfg = loadConfig();
  if (cfg.updateCheck === false) {
    if (manual) _upd.error = 'update check disabled in config';
    if (_upd.state !== 'available') _upd.state = 'idle';
    return;
  }
  if (_upd.state === 'downloading' || _upd.state === 'installing' || _upd.state === 'ready') return;
  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), 10000);
  try {
    _upd.checkedAt = Date.now();
    const r = await fetch('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', {
      signal: ac.signal,
      headers: { 'User-Agent': 'html-FileNest', Accept: 'application/vnd.github+json' }
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const ver = String(j.tag_name || '').replace(/^[vV]/, '');
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ver)) throw new Error('bad tag ' + j.tag_name);
    let asset = null, fallback = null;
    _upd.sha256Url = '';
    for (const a of (j.assets || [])) {
      const m = String(a.name || '').match(UPDATE_ASSET_RE);
      if (m && m[1] === ver && !asset) asset = a;
      if (!fallback && /\.exe$/i.test(a.name || '')) fallback = a;
      if (/\.sha256$/i.test(a.name || '')) _upd.sha256Url = a.browser_download_url;
    }
    asset = asset || fallback;
    _upd.latest = ver;
    _upd.notes = String(j.body || '').slice(0, 2000);
    // 校验值取 GitHub API 的 asset.digest（页面 sha256 标签同源，不可被正文篡改）> 正文哈希行 > .sha256 附件兜底
    const dg = String((asset && asset.digest) || '').match(/^sha256:([a-fA-F0-9]{64})$/);
    const bm = String(j.body || '').match(/sha256[:=]\s*([a-f0-9]{64})/i);
    _upd.sha256 = (dg ? dg[1].toLowerCase() : '') || (bm ? bm[1].toLowerCase() : '');
    const skipped = (loadUpdateMeta().skipped || []).map(String);
    if (compareVer(ver, SERVICE_VER) > 0 && skipped.indexOf(ver) < 0 && asset) {
      _upd.state = 'available';
      _upd.assetName = asset.name; _upd.assetSize = asset.size || 0;
      _upd.assetUrl = asset.browser_download_url;
      _upd.error = '';
      sysLog('update: ' + SERVICE_VER + ' -> ' + ver + ' available');
    } else {
      _upd.state = 'idle';
    }
  } catch (e) {
    // 静默降级：网络不通 / GitHub 限流不影响主功能；手动检查才透出错误
    _upd.error = manual ? String((e && e.message) || e) : '';
    if (_upd.state !== 'available') _upd.state = 'idle';
  } finally {
    clearTimeout(to);
  }
}
function sweepStaleUpdateDirs() {
  try {
    const root = updateStagingRoot();
    if (!fs.existsSync(root)) return;
    for (const d of fs.readdirSync(root)) {
      const full = path.join(root, d);
      try {
        if (Date.now() - fs.statSync(full).mtimeMs > 3600000) fs.rmSync(full, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}
function startUpdateCheckLoop() {
  if (loadConfig().updateCheck === false) return;
  setTimeout(() => {
    if (loadConfig().updateCheck === false) return;
    try { sweepStaleUpdateDirs(); } catch {}
    checkForUpdate(false).catch(() => {});
  }, 30000);
  setInterval(() => {
    if (loadConfig().updateCheck === false) return;
    checkForUpdate(false).catch(() => {});
  }, 4 * 3600000).unref();
}
function updFail(msg) {
  _upd.state = 'failed';
  _upd.error = String(msg || '');
  sysLog('update: ' + _upd.error);
}
async function verifyStaged(file) {
  const st = fs.statSync(file);
  if (_upd.assetSize && st.size !== _upd.assetSize) throw new Error('size mismatch: ' + st.size + ' != ' + _upd.assetSize);
  const head = Buffer.alloc(2);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, head, 0, 2, 0);
  fs.closeSync(fd);
  if (head[0] !== 0x4d || head[1] !== 0x5a) throw new Error('not a PE file');
  // exe 版本元数据双验证
  try {
    const r = runPS("(Get-Item -LiteralPath '" + String(file).replace(/'/g, "''") + "').VersionInfo.FileVersion");
    const fv = String(r.stdout || '').trim().split(/\s/)[0];
    if (fv && compareVer(fv, _upd.latest) !== 0) throw new Error('file version ' + fv + ' != ' + _upd.latest);
  } catch (e) {
    if (/file version/.test(String((e && e.message) || e))) throw e;
  }
  // SHA-256：正文/资产给到就严格校验；没给则 HTTPS+体积+PE+版本元数据兜底
  let want = _upd.sha256 || '';
  if (!want && _upd.sha256Url) {
    try {
      const rr = await fetch(_upd.sha256Url, { headers: { 'User-Agent': 'html-FileNest' } });
      const m = String(await rr.text()).match(/([a-f0-9]{64})/i);
      if (m) want = m[1].toLowerCase();
    } catch {}
  }
  if (want) {
    if (want !== _upd.dlSha256) throw new Error('sha256 mismatch');
  } else {
    sysLog('update: no published sha256, fallback verified (HTTPS + size + PE + FileVersion)');
  }
}
async function updateDownload() {
  if (_upd.state === 'ready') return updSnapshot();
  if (_upd.state === 'downloading') return updSnapshot();
  // failed 后允许重试（asset 信息还在就重下）
  if (_upd.state !== 'available' && !(_upd.state === 'failed' && _upd.assetUrl)) throw new Error('no update available');
  _upd.state = 'downloading';
  _upd.dlBytes = 0;
  _upd.error = '';
  const dir = path.join(updateStagingRoot(), 'dl_' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, _upd.assetName);
  try {
    const ac = new AbortController();
    const to = setTimeout(() => ac.abort(), 15 * 60 * 1000);
    const r = await fetch(_upd.assetUrl, { signal: ac.signal, headers: { 'User-Agent': 'html-FileNest' } });
    if (!r.ok) throw new Error('download HTTP ' + r.status);
    const fd = fs.openSync(file, 'w');
    const hash = crypto.createHash('sha256');
    const reader = r.body.getReader();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const buf = Buffer.from(chunk.value);
      fs.writeSync(fd, buf);
      hash.update(buf);
      _upd.dlBytes += buf.length;
    }
    fs.closeSync(fd);
    clearTimeout(to);
    _upd.dlPath = file;
    _upd.dlSha256 = hash.digest('hex');
    await verifyStaged(file);
    _upd.state = 'ready';
    sysLog('update: staged & verified ' + file);
  } catch (e) {
    updFail(e && e.message || e);
    try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (e2) {}
    throw e;
  }
  return updSnapshot();
}
function updateInstall() {
  if (_upd.state !== 'ready') throw new Error('update not ready');
  const dir = path.join(updateStagingRoot(), 'run_' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  const cfg = loadConfig();
  const spec = {
    staged: _upd.dlPath,
    target: EXE_PATH,
    ui: path.join(INSTALL_DIR, 'index.html'),
    vbs: VBS_PATH,
    pid: process.pid,
    health: 'http://127.0.0.1:' + cfg.ports.http + '/ping',
    ver: _upd.latest,
    dir: dir,
    // installDir 显式进 spec：换手续进程链的环境变量一断（如计划任务环境），
    // 新 exe 的 doAuto 会回落默认 C:\html-FileNest 装错目录（2026-12-06 沙箱 E2E 事故教训）。
    // sandbox 标记同进 spec：FIN_INSTALL_DIR 只在沙箱时传，真实部署传了会让新 exe
    // 误判 SANDBOX（任务名/证书后缀全跑偏）。
    installDir: INSTALL_DIR,
    sandbox: SANDBOX
  };
  // 执行人=自身副本改名 htmlfn-updater.exe：新 exe 的 uninstallProduct 按名清场
  // （html-FileNest.exe）摸不到它，换手续得以跑完
  const applier = path.join(dir, 'htmlfn-updater.exe');
  fs.copyFileSync(process.execPath, applier);
  const applierEnv = Object.assign({}, process.env, { FIN_SILENT: '1' });
  if (spec.sandbox) applierEnv.FIN_INSTALL_DIR = spec.installDir;
  spawn(applier, ['--apply-update', JSON.stringify(spec)],
    { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true, env: applierEnv }).unref();
  _upd.state = 'installing';
  saveUpdateMeta(Object.assign(loadUpdateMeta(), { result: 'installing', to: spec.ver, at: Date.now() }));
  sysLog('update: install handed to applier, service exiting');
  setTimeout(() => { try { process.exit(0); } catch {} }, 1500);
  return updSnapshot();
}

// ---------- 换手续执行人（--apply-update，跑在 htmlfn-updater.exe 进程里） ----------
function killDoAutoDialog(pid) {
  // 定点杀：只收 doAuto 进程和它的"部署成功"弹框 PowerShell 子进程。
  // 绝不递归杀整棵进程树——wscript Run",False" 先退出时服务会脱离父子链幸存，
  // 递归树杀会把刚起来的新服务连坐（2026-12-06 竞态教训）。
  const ps = `
$ErrorActionPreference='SilentlyContinue'
Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${Number(pid) | 0} -and $_.Name -eq 'powershell.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Stop-Process -Id ${Number(pid) | 0} -Force -ErrorAction SilentlyContinue
`;
  try { runPS(ps); } catch {}
}
function killByExePath(exe) {
  // 失败路径清场：只杀从 spec.target 路径启动的进程（半活新服务），不按名扫
  const ps = `
$ErrorActionPreference='SilentlyContinue'
Get-CimInstance Win32_Process -Filter "Name='html-FileNest.exe'" | Where-Object { $_.ExecutablePath -ieq '${String(exe).replace(/'/g, "''")}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
`;
  try { runPS(ps); } catch {}
}
function pingPort(port, timeoutMs) {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const fin = ok => { if (!done) { done = true; s.destroy(); resolve(ok); } };
    s.once('connect', () => fin(true));
    s.once('error', () => fin(false));
    s.setTimeout(timeoutMs || 800, () => fin(false));
  });
}
function fileVersionOf(f) {
  try {
    const r = runPS("(Get-Item -LiteralPath '" + String(f).replace(/'/g, "''") + "').VersionInfo.FileVersion");
    return String(r.stdout || '').trim().split(/\s/)[0] || '';
  } catch (e) { return ''; }
}
async function applyUpdateMain(spec) {
  sysLog('apply: begin ver=' + spec.ver + ' pid=' + spec.pid);
  const port = parseInt(String(spec.health).replace(/^.*:(\d+)\/.*$/, '$1'), 10) || 0;
  // 1) 等旧服务自退（updateInstall 1.5s 自 exit）；超时也继续（下面按命令行定点停）
  for (let i = 0; i < 40; i++) {
    let alive = true;
    try { process.kill(spec.pid, 0); } catch (e) { alive = false; }
    if (!alive) break;
    await sleep(500);
  }
  // 2) 精确停旧服务（只杀从 spec.target 启动的进程；绝不按命令行宽匹配——
  //    2026-12-06 第二轮 E2E 实证宽匹配把同机另一安装的真实服务一起杀了）
  killByExePath(spec.target);
  await sleep(800);
  // 3) 回滚锚点（放 %TEMP% 暂存区：INSTALL_DIR 会被新装的 uninstallProduct 清场）
  const bakDir = path.join(spec.dir, 'bak');
  fs.mkdirSync(bakDir, { recursive: true });
  const prevExe = path.join(bakDir, 'prev.exe'), prevUi = path.join(bakDir, 'prev_ui.html');
  let haveExe = false, haveUi = false;
  try { if (fs.existsSync(spec.target)) { fs.copyFileSync(spec.target, prevExe); haveExe = true; } } catch {}
  try { if (fs.existsSync(spec.ui)) { fs.copyFileSync(spec.ui, prevUi); haveUi = true; } } catch {}
  // 4) 换手续：新版 exe 裸跑 doAuto 全新替换（keep 白名单保用户数据/证书/索引）。
  //    FIN_SILENT=1 供未来版本跳过"部署成功"弹框；旧版（如 v2.5.0.0）不认它会弹一次框，
  //    健康检查通过后由 killTree 收掉，全程零手动。
  //    env/cwd 钉死：FIN_INSTALL_DIR 显式取自 spec（不信环境链），cwd 设 spec.dir
  //    （干净目录）防 findUIDirCandidates 抓错 index.html（2026-12-06 双事故教训）。
  const childEnv = Object.assign({}, process.env, { FIN_SILENT: '1' });
  if (spec.sandbox) childEnv.FIN_INSTALL_DIR = spec.installDir;
  else if ('FIN_INSTALL_DIR' in childEnv) delete childEnv.FIN_INSTALL_DIR;
  const child = spawn(spec.staged, [], {
    detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true, cwd: spec.dir,
    env: childEnv
  });
  // 5) 健康检查 + exe 版本元数据双验证
  let ok = false, why = '';
  for (let i = 0; i < 120; i++) {
    await sleep(1500);
    if (port && await pingPort(port, 800)) {
      const fv = fileVersionOf(spec.target);
      if (fv && compareVer(fv, spec.ver) !== 0) { why = 'exe version ' + fv + ' != ' + spec.ver; break; }
      ok = true;
      break;
    }
  }
  if (!ok && !why) why = 'health check timeout (' + spec.health + ')';
  const metaPath = path.join(path.dirname(spec.target), 'update_state.json');
  const writeMeta = obj => {
    try {
      let cur = {};
      try { cur = JSON.parse(fs.readFileSync(metaPath, 'utf8')) || {}; } catch {}
      fs.writeFileSync(metaPath, JSON.stringify(Object.assign(cur, obj, { at: Date.now() }), null, 2), 'utf8');
    } catch {}
  };
  if (ok) {
    sysLog('apply: OK ' + spec.ver);
    killDoAutoDialog(child.pid);   // 收掉旧版 doAuto 的"部署成功"弹框（新版 FIN_SILENT 自退时无影响）
    writeMeta({ result: 'ok', to: spec.ver, error: '' });
  } else {
    // 6) 失败回滚：旧 exe + 旧 UI 还原，拉回旧服务
    sysLog('apply: FAILED ' + why + ' -> rollback');
    killDoAutoDialog(child.pid);
    killByExePath(spec.target);
    try {
      if (haveExe) fs.copyFileSync(prevExe, spec.target);
      if (haveUi) fs.copyFileSync(prevUi, spec.ui);
      if (fs.existsSync(spec.vbs)) {
        spawn('wscript.exe', [spec.vbs], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }).unref();
      }
    } catch (e) { why += ' / rollback err: ' + ((e && e.message) || e); }
    writeMeta({ result: 'failed', to: spec.ver, error: why });
    await sleep(4000);
  }
  // 7) 暂存区自清（自身 exe 占用删除失败时留给下次 sweepStaleUpdateDirs 兜底）
  try {
    spawn('cmd.exe', ['/c', 'ping -n 6 127.0.0.1 >nul & rd /s /q "' + spec.dir + '"'],
      { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }).unref();
  } catch {}
  process.exit(ok ? 0 : 1);
}

// ---------- 自更新 API（全部 isLocalRequest 门禁） ----------
function updateCheckOp(req, res) {
  if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'local only' });
  if (loadConfig().updateCheck === false) {
    return sendJson(res, 200, {
      ok: true, disabled: true, state: 'idle', current: SERVICE_VER,
      skipped: [], lastResult: '', lastTo: '', lastError: ''
    });
  }
  if (!_upd.checkedAt && _upd.state === 'idle') checkForUpdate(false).catch(() => {});
  return sendJson(res, 200, Object.assign({ ok: true, disabled: false }, updSnapshot()));
}
async function updateDownloadOp(req, res) {
  if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'local only' });
  try {
    const snap = await updateDownload();
    return sendJson(res, 200, Object.assign({ ok: true }, snap));
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
}
function updateInstallOp(req, res) {
  if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'local only' });
  try {
    const snap = updateInstall();
    return sendJson(res, 200, Object.assign({ ok: true }, snap));
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
}
function updateSkipOp(req, res, data) {
  if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'local only' });
  const meta = loadUpdateMeta();
  meta.skipped = (meta.skipped || []).map(String);
  const v = String((data && data.version) || '');
  if (v && meta.skipped.indexOf(v) < 0) meta.skipped.push(v);
  saveUpdateMeta(meta);
  if (_upd.state === 'available') _upd.state = 'idle';
  return sendJson(res, 200, { ok: true, skipped: meta.skipped });
}

// ============ 入口分发（放文件末尾，确保所有 let 初始化完成后再执行） ============
const argv = process.argv.slice(2);
// 命令收尾显式 exit（2026-12-15）：部署/卸载/运维是一次性动作，跑完必须退出；
// 残余子进程/弹框 handle 会拴住 Bun 事件循环，导致"装完窗口不自动退出"（客户实测），显式 exit 兜死
if (argv.includes('--licenses'))       { console.log(THIRD_PARTY_NOTICES); process.exit(0); }
else if (argv.includes('--serve'))     runServer();
else if (argv.includes('--stop'))      { doStop(); process.exit(0); }
else if (argv.includes('--restart'))   { doRestart(); process.exit(0); }
else if (argv.includes('--uninstall')) { doUninstall(); process.exit(0); }
else if (argv.includes('--user-prescan-unc')) {
  const idxU = argv.indexOf('--user-prescan-unc');
  const outU = (idxU >= 0 && argv[idxU + 1]) ? argv[idxU + 1] : path.join(os.tmpdir(), 'fn_uncprescan_out.json');
  runUserPrescanUncCli(outU);
}
else if (argv.includes('--apply-update')) {
  let spec = null;
  try { spec = JSON.parse(argv[argv.indexOf('--apply-update') + 1]); } catch {}
  if (!spec || !spec.staged) { console.error('bad --apply-update'); process.exit(2); }
  applyUpdateMain(spec).then(() => process.exit(0)).catch(e => {
    try {
      saveUpdateMeta(Object.assign(loadUpdateMeta(),
        { result: 'failed', to: spec.ver || '', error: String((e && e.message) || e), at: Date.now() }));
    } catch (e2) {}
    process.exit(1);
  });
}
else                                   doAuto().then(() => process.exit(0)).catch(e => {
  // FIN_SILENT=1（自动更新换手续）时错误框也会卡死静默安装，只记日志
  if (process.env.FIN_SILENT) {
    sysLog('deploy failed: ' + String((e && e.message) || e));
  } else {
    const isZh = UI_LANG !== 1;
    const title = isZh ? (APP_NAME + ' 部署失败') : (APP_NAME + ' Installation Failed');
    const body = (isZh ? (e && e.zhMsg) : (e && e.enMsg)) || String((e && e.message) || e);
    showMsg(title, body, 'Error');
  }
  process.exit(1);
});
