// uihost：html-FileNest 安装/卸载原生 UI 辅助（构建期 csc 编译并嵌入主程序，运行时释放 %TEMP% 复用）
// 动机（2026-12-17）：powershell.exe + WPF 起窗在低内存机器上要 6~15s，是"双击 30 秒才见界面"的大头；
// 原生 WinForms 起窗亚秒级。控制台子系统 + 调用方 CREATE_NO_WINDOW 不闪窗。
// 用法：
//   uihost --lang                              语言窗，stdout 输出 zh/en/cancel
//   uihost --progress <stepFile> <steps> <title> <subtitle> <doneTxt>
//                                              进度窗（逐步播报，DONE/FAIL 后 2s 自关）
//   uihost --msg <text>                        收尾提示框（caption 固定 html-FileNest）
using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;

static class UiHost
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

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            // 注意：结果走文件不走 stdout——uihost 为 winexe 子系统（无控制台）；
            // 且调用方不许带 windowsHide（bun 的 windowsHide=STARTUPINFO SW_HIDE，会把 WinForms 窗口整个藏掉）
            if (args.Length >= 2 && args[0] == "--lang")
            {
                string r = LangDialog();
                try { File.WriteAllText(args[1], r, Encoding.UTF8); } catch { }
                return 0;
            }
            if (args.Length >= 5 && args[0] == "--progress")
            {
                int steps = 5;
                int.TryParse(args[2], out steps);
                ProgressForm(args[1], steps, args[3], args[4], args[5]);
                return 0;
            }
            if (args.Length >= 2 && args[0] == "--msg")
            {
                MessageBox.Show(args[1], "html-FileNest", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }
        }
        catch (Exception e) { Console.Write("error:" + e.Message); return 1; }
        return 2;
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

    // —— 语言窗：与既有 WPF 语言窗 1:1（灰底 + 系统控件 + OK/Cancel）——
    static string LangDialog()
    {
        Form f = new Form();
        f.Text = "html-FileNest Installer";
        f.FormBorderStyle = FormBorderStyle.FixedDialog;
        f.MaximizeBox = false;
        f.MinimizeBox = false;
        f.StartPosition = FormStartPosition.CenterScreen;
        f.ClientSize = new Size(450, 300);
        f.BackColor = Color.FromArgb(240, 240, 240);
        f.TopMost = true;
        Icon ico = LoadIcon();
        if (ico != null) f.Icon = ico;

        Label lbl = new Label();
        lbl.Text = "Please select language / \u8bf7\u9009\u62e9\u8bed\u8a00";
        lbl.Font = new Font("Microsoft YaHei", 18f, FontStyle.Bold);
        lbl.AutoSize = true;
        lbl.BackColor = Color.Transparent;
        f.Controls.Add(lbl);
        lbl.Left = (f.ClientSize.Width - lbl.PreferredWidth) / 2;
        lbl.Top = 35;

        RadioButton rEn = new RadioButton();
        rEn.Text = "English";
        rEn.Font = new Font("Microsoft YaHei", 14f);
        rEn.AutoSize = true;
        rEn.Checked = true;
        f.Controls.Add(rEn);
        rEn.Left = (f.ClientSize.Width - rEn.PreferredSize.Width) / 2;
        rEn.Top = 115;

        RadioButton rZh = new RadioButton();
        rZh.Text = "\u7b80\u4f53\u4e2d\u6587";
        rZh.Font = new Font("Microsoft YaHei", 14f);
        rZh.AutoSize = true;
        f.Controls.Add(rZh);
        rZh.Left = (f.ClientSize.Width - rZh.PreferredSize.Width) / 2;
        rZh.Top = 165;

        Button ok = new Button();
        ok.Text = "OK";
        ok.Size = new Size(125, 38);
        ok.Left = 87;
        ok.Top = 235;
        ok.Font = new Font("Microsoft YaHei", 11f);
        f.Controls.Add(ok);

        Button cancel = new Button();
        cancel.Text = "Cancel";
        cancel.Size = new Size(125, 38);
        cancel.Left = 237;
        cancel.Top = 235;
        cancel.Font = new Font("Microsoft YaHei", 11f);
        f.Controls.Add(cancel);

        f.AcceptButton = ok;
        f.CancelButton = cancel;
        ok.Click += delegate { f.Tag = rZh.Checked ? "zh" : "en"; f.Close(); };
        cancel.Click += delegate { f.Tag = "cancel"; f.Close(); };
        f.FormClosing += delegate { if (f.Tag == null) f.Tag = "cancel"; };

        f.ShowDialog();
        return (string)f.Tag ?? "cancel";
    }

    // —— 进度窗：与既有 WPF 进度窗 1:1（蓝头 + 进度条 + 步骤列表），2026-12-17 放大到步骤全可见 ——
    static void ProgressForm(string stepFile, int steps, string title, string subtitle, string doneTxt)
    {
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
        bar.Maximum = steps > 0 ? steps : 5;
        bar.ForeColor = Color.FromArgb(31, 90, 166);
        f.Controls.Add(bar);

        Label cur = new Label();
        cur.Bounds = new Rectangle(24, 112, 512, 20);
        cur.Font = new Font("Microsoft YaHei", 13f);
        cur.Text = "";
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
