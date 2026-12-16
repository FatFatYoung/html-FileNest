// html-FileNest 一键卸载入口 uninstall.exe
// 双击即调用同目录 html-FileNest.exe --uninstall（自身数 KB，真正的卸载逻辑在主程序里）
using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

static class UninstallStub
{
    [STAThread]
    static void Main()
    {
        try
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            string exe = Path.Combine(dir, "html-FileNest.exe");
            if (!File.Exists(exe))
            {
                MessageBox.Show("未找到 html-FileNest.exe：\n" + exe,
                    "html-FileNest 卸载", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            Process.Start(new ProcessStartInfo
            {
                FileName = exe,
                Arguments = "--uninstall",
                WorkingDirectory = dir,
                UseShellExecute = true
            });
        }
        catch (Exception e)
        {
            MessageBox.Show("卸载启动失败：" + e.Message,
                "html-FileNest 卸载", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
