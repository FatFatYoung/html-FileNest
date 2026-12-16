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
let unB64 = '';
try {
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
  const unOut = process.cwd() + '\\dist\\_uninstall_stub.exe';
  const csSrc = process.cwd() + '\\vendor\\uninstall_stub.cs';
  const rr = Bun.spawnSync([csc, '/nologo', '/target:winexe', '/out:' + unOut,
    '/r:System.Windows.Forms.dll', csSrc]);
  if (rr.exitCode !== 0) throw new Error(String(rr.stdout || '') + String(rr.stderr || ''));
  unB64 = readFileSync(unOut).toString('base64');
  unlinkSync(unOut);
  console.log('Uninstall stub: ' + unB64.length + 'B(base64)');
} catch (e) {
  console.log('Uninstall stub 编译失败（产物不带 uninstall.exe）:', String(e));
}
JS_BUNDLED = JS_BUNDLED.replace(
  '__EMBEDDED_UNINSTALL_EXE__',
  JSON.stringify(unB64)
);

// 写临时文件编译
const TMP = './src/_build_tmp.js';
writeFileSync(TMP, JS_BUNDLED, 'utf8');

await Bun.build({
  entrypoints: [TMP],
  compile: {
    outfile: "./dist/html-FileNest.exe",
    windows: {
      title: "html-FileNest",
      description: "html-FileNest - Local File Manager",
      publisher: "https://github.com/FatFatYoung",
      version: "2.7.0.0",
      copyright: "© 2026 FatFatYoung. All rights reserved.",
      hideConsole: true,
    },
  },
});

unlinkSync(TMP); // 清理临时文件

console.log("OK -> dist/html-FileNest.exe");
