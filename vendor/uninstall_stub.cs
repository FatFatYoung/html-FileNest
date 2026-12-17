// html-FileNest 一键卸载入口 uninstall.exe
// 双击即秒开原生进度窗（2026-12-17：进程自身就画窗，不等主程序 150MB 冷启动），
// 并调用同目录 html-FileNest.exe --uninstall --fin-ui-spawned；步骤文件 %TEMP%\fn_inst_ui.txt
// 由主程序追加、本窗播报；DONE/FAIL 后 2s 自关。语言跟随系统显示语言。
using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;

static class UninstallStub
{
    const string LOGO64 = "__UIHOST_LOGO64__";
    const string ICON64 = "__UIHOST_ICON64__";

    // 进度条自绘：WinForms 视觉样式会把 ForeColor 忽略画成绿色，这里按既定样式 #1F5AA6 手绘
    class BlueBar : ProgressBar
    {
        public BlueBar() { SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true); }
        protected override void OnPaint(PaintEventArgs e)
        {
            Rectangle r = new Rectangle(0, 0, this.Width, this.Height);
            using (SolidBrush bg = new SolidBrush(Color.FromArgb(238, 238, 238))) e.Graphics.FillRectangle(bg, r);
            if (this.Maximum > 0 && this.Value > 0)
            {
                int w = (int)((double)this.Value / this.Maximum * this.Width);
                if (w > 0) { using (SolidBrush fg = new SolidBrush(this.ForeColor)) e.Graphics.FillRectangle(fg, new Rectangle(0, 0, w, this.Height)); }
            }
        }
    }

    static Icon LoadIcon()
    {
        try { return new Icon(new MemoryStream(Convert.FromBase64String(ICON64))); }
        catch { return null; }
    }
    static Image LoadLogo()
    {
        try { return Image.FromStream(new MemoryStream(Convert.FromBase64String(LOGO64))); }
        catch { return null; }
    }

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool zh = true;
        try { zh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.StartsWith("zh"); }
        catch { }
        string title = zh ? "html-FileNest \u5378\u8f7d\u5411\u5bfc" : "html-FileNest Uninstall";
        string subtitle = zh ? "\u5378\u8f7d" : "Uninstall";
        string doneTxt = zh ? "\u5378\u8f7d\u5b8c\u6210" : "Uninstall completed";

        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string exe = Path.Combine(dir, "html-FileNest.exe");
        if (!File.Exists(exe))
        {
            MessageBox.Show(zh
                ? "\u672a\u627e\u5230 html-FileNest.exe\uff1a\n" + exe
                : "html-FileNest.exe not found:\n" + exe,
                "html-FileNest \u5378\u8f7d", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        string stepFile = Path.Combine(Path.GetTempPath(), "fn_inst_ui.txt");
        try { File.WriteAllText(stepFile, "", Encoding.UTF8); } catch { }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = exe,
                Arguments = "--uninstall --fin-ui-spawned --fin-lang " + (zh ? "zh" : "en"),
                WorkingDirectory = dir,
                UseShellExecute = true
            });
        }
        catch (Exception e)
        {
            MessageBox.Show((zh ? "\u5378\u8f7d\u542f\u52a8\u5931\u8d25\uff1a" : "Failed to start uninstall: ") + e.Message,
                "html-FileNest \u5378\u8f7d", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        // —— 进度窗（与主程序 uihost 进度窗同款样式）——
        Form f = new Form();
        f.Text = title;
        f.FormBorderStyle = FormBorderStyle.FixedDialog;
        f.MaximizeBox = false;
        f.MinimizeBox = false;
        f.StartPosition = FormStartPosition.CenterScreen;
        f.ClientSize = new Size(560, 500);
        f.BackColor = Color.White;
        f.TopMost = true;
        Icon ico = LoadIcon();
        if (ico != null) f.Icon = ico;

        Panel header = new Panel();
        header.Bounds = new Rectangle(0, 0, 560, 58);
        header.BackColor = Color.FromArgb(31, 90, 166);
        f.Controls.Add(header);

        PictureBox logo = new PictureBox();
        logo.Bounds = new Rectangle(16, 11, 36, 36);
        logo.SizeMode = PictureBoxSizeMode.StretchImage;
        Image lg = LoadLogo();
        if (lg != null) logo.Image = lg;
        header.Controls.Add(logo);

        Label brand = new Label();
        brand.Text = "html-FileNest";
        brand.Font = new Font("Microsoft YaHei", 18f, FontStyle.Bold);
        brand.ForeColor = Color.White;
        brand.BackColor = Color.Transparent;
        brand.AutoSize = true;
        header.Controls.Add(brand);
        brand.Left = 64;
        brand.Top = 12;

        Label sub = new Label();
        sub.Text = subtitle;
        sub.Font = new Font("Microsoft YaHei", 12f);
        sub.ForeColor = Color.FromArgb(191, 212, 240);
        sub.BackColor = Color.Transparent;
        sub.AutoSize = true;
        header.Controls.Add(sub);
        sub.Left = 64 + brand.PreferredWidth + 10;
        sub.Top = 19;

        BlueBar bar = new BlueBar();
        bar.Bounds = new Rectangle(24, 80, 512, 22);
        bar.Maximum = 5;
        bar.ForeColor = Color.FromArgb(31, 90, 166);
        f.Controls.Add(bar);

        Label cur = new Label();
        cur.Bounds = new Rectangle(24, 112, 512, 20);
        cur.Font = new Font("Microsoft YaHei", 13f);
        f.Controls.Add(cur);

        ListBox lb = new ListBox();
        lb.Bounds = new Rectangle(24, 140, 512, 340);
        lb.Font = new Font("Microsoft YaHei", 11f);
        lb.BorderStyle = BorderStyle.FixedSingle;
        lb.IntegralHeight = false;
        f.Controls.Add(lb);

        int shown = 0;
        int closeCountdown = -1;
        int ticks = 0;
        int quiet = 0;
        Timer t = new Timer();
        t.Interval = 700;
        t.Tick += delegate
        {
            ticks++;
            if (ticks > 1285) { t.Stop(); f.Close(); return; }   // 15min 硬超时兜底
            string[] lines = new string[0];
            try
            {
                using (FileStream fs = new FileStream(stepFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                using (StreamReader sr = new StreamReader(fs, Encoding.UTF8))
                {
                    lines = sr.ReadToEnd().Split(new char[] { '\n' }, StringSplitOptions.RemoveEmptyEntries);
                }
            }
            catch { }
            if (lines.Length > 0)
            {
                quiet = 0;
                bar.Value = Math.Min(lines.Length, bar.Maximum);
                string last = lines[lines.Length - 1].TrimEnd('\r');
                cur.Text = last.StartsWith("DONE") ? doneTxt : last;
                while (shown < lines.Length) { lb.Items.Add(lines[shown].TrimEnd('\r')); shown++; }
                if (lb.Items.Count > 0) lb.TopIndex = lb.Items.Count - 1;
                if (last.StartsWith("DONE") || last.StartsWith("FAIL"))
                {
                    if (last.StartsWith("DONE")) bar.Value = bar.Maximum;
                    if (closeCountdown < 0) closeCountdown = 3;
                }
            }
            else
            {
                // 兜底：主程序没写过步骤且已无进程（如新旧版本混用），90s 后自关不空挂
                quiet++;
                if (quiet > 128)
                {
                    try
                    {
                        if (Process.GetProcessesByName("html-FileNest").Length == 0)
                        { t.Stop(); f.Close(); return; }
                    }
                    catch { }
                }
            }
            if (closeCountdown > 0)
            {
                closeCountdown--;
                if (closeCountdown == 0) { t.Stop(); f.Close(); }
            }
        };
        t.Start();
        f.ShowDialog();
    }
}
