// 构建脚本：bun build.ts
// 构建时自动把 src/index.html 注入到 JS 的 __EMBEDDED_UI_HTML__ 占位符，
// 确保 exe 单独运行时也能加载 UI（磁盘有 index.html 则优先用磁盘版）。
import { readFileSync, writeFileSync, unlinkSync } from 'fs';

const HTML = readFileSync('./src/index.html', 'utf8');
const JS_SRC = readFileSync('./src/html-FileNest.js', 'utf8');
const NOTICES = readFileSync('./THIRD-PARTY-NOTICES.txt', 'utf8');

// 转义模板字符串中的特殊字符
const escaped = HTML
  .replace(/\\/g, '\\\\')
  .replace(/`/g, '\\`')
  .replace(/\$\{/g, '\\${');

let JS_BUNDLED = JS_SRC.replace(
  '__EMBEDDED_UI_HTML__',
  '`' + escaped + '`'
);

// 注入第三方许可全文（JSON 字符串安全转义）
JS_BUNDLED = JS_BUNDLED.replace(
  '__EMBEDDED_NOTICES__',
  JSON.stringify(NOTICES)
);

// 注入 Ghostscript 最小集 ZIP（base64；vendor/gs-min.zip 缺失时给空串，gs 渲染退化为本机探测）
// vendor/gs-min.zip 不入库（.git/info/exclude），内容=gs/bin/{gswin64c.exe,gsdll64.dll}+gs/Resource/**
let gsB64 = '';
try {
  gsB64 = readFileSync('./vendor/gs-min.zip').toString('base64');
  console.log('GS payload: vendor/gs-min.zip ' + Math.round(gsB64.length / 1048576) + 'MB(base64)');
} catch (e) {
  console.log('GS payload: vendor/gs-min.zip 缺失，构建产物不带 Ghostscript');
}
JS_BUNDLED = JS_BUNDLED.replace(
  '__EMBEDDED_GS_ZIP_B64__',
  JSON.stringify(gsB64)
);

// 注入卸载器 uninstall.exe（csc 编译 C# stub）：install() 落盘 INSTALL_DIR\uninstall.exe，
// 用户双击一键卸载（内部调 html-FileNest.exe --uninstall）。编译失败给空串，install 跳过落盘。
// C# 资产注入：logo/图标 base64 写进 cs 源占位符（uihost 与卸载存根共用同一套 UI 样式）。
const ASSET_LOGO64 = readFileSync('./vendor/logo34.png').toString('base64');
const ASSET_ICON64 = readFileSync('./icon.ico').toString('base64');
function compileCs(kind: string, srcPath: string): string {
  const tmpSrc = process.cwd() + '\\vendor\\_cs_tmp_' + kind + '.cs';
  const raw = readFileSync(srcPath, 'utf8')
    .replace('__UIHOST_LOGO64__', ASSET_LOGO64)
    .replace('__UIHOST_ICON64__', ASSET_ICON64);
  writeFileSync(tmpSrc, raw, 'utf8');
  try {
    const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
    const out = process.cwd() + '\\dist\\_cs_' + kind + '.exe';
    const rr = Bun.spawnSync([csc, '/nologo', '/target:winexe', '/out:' + out,
      '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', tmpSrc]);
    if (rr.exitCode !== 0) throw new Error(String(rr.stdout || '') + String(rr.stderr || ''));
    const b64 = readFileSync(out).toString('base64');
    unlinkSync(out);
    return b64;
  } finally {
    try { unlinkSync(tmpSrc); } catch (e) {}
  }
}

let unB64 = '';
try {
  unB64 = compileCs('stub', process.cwd() + '\\vendor\\uninstall_stub.cs');
  console.log('Uninstall stub: ' + unB64.length + 'B(base64)');
} catch (e) {
  console.log('Uninstall stub 编译失败（产物不带 uninstall.exe）:', String(e));
}
JS_BUNDLED = JS_BUNDLED.replace(
  '__EMBEDDED_UNINSTALL_EXE__',
  JSON.stringify(unB64)
);

// 注入原生 UI 辅助 uihost.exe（语言窗/进度窗/收尾框）：powershell+WPF 在低内存机器起窗要 6~15s，
// 是"双击 30 秒才见界面"的大头；原生 WinForms 亚秒级。编译失败给空串，UI 走 powershell 兜底。
let uhB64 = '';
try {
  uhB64 = compileCs('uihost', process.cwd() + '\\vendor\\uihost.cs');
  console.log('UI host: ' + uhB64.length + 'B(base64)');
} catch (e) {
  console.log('uihost 编译失败（UI 走 powershell 兜底）:', String(e));
}
JS_BUNDLED = JS_BUNDLED.replace(
  '__EMBEDDED_UIHOST__',
  JSON.stringify(uhB64)
);

// 编译产物标记：阻止 Bun 将开发机绝对路径烘焙进 __dirname
JS_BUNDLED = JS_BUNDLED.replace(
  '__IS_COMPILED_EXE__',
  'true'
);

// 写临时文件编译
const TMP = './src/_build_tmp.js';
writeFileSync(TMP, JS_BUNDLED, 'utf8');

await Bun.build({
  entrypoints: [TMP],
  define: {
    __dirname: '""',
    __filename: '""',
  },
  compile: {
    outfile: "./dist/html-FileNest.exe",
    windows: {
      title: "html-FileNest",
      description: "html-FileNest - Local File Manager",
      publisher: "https://github.com/FatFatYoung",
      version: "2.8.0.0",
      copyright: "© 2026 FatFatYoung. All rights reserved.",
      hideConsole: true,
    },
  },
});

unlinkSync(TMP); // 清理临时文件

// 公开面预检门禁：扫描产物二进制，确保零构建机/本机用户绝对路径残留
{
  const exeBuf = readFileSync('./dist/html-FileNest.exe');
  const badPaths = [process.cwd(), process.env.USERPROFILE || ''].filter(Boolean);
  for (const bp of badPaths) {
    if (exeBuf.includes(Buffer.from(bp, 'utf8')) || exeBuf.includes(Buffer.from(bp, 'utf16le'))) {
      throw new Error('Build aborted: local build path leaked into dist/html-FileNest.exe: ' + bp);
    }
  }
}

console.log("OK -> dist/html-FileNest.exe");
