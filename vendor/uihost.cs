// uihost：html-FileNest 安装/卸载原生 UI 辅助（构建期 csc 编译并嵌入主程序，运行时释放 %TEMP% 复用）
// 动机（2026-12-17）：powershell.exe + WPF 起窗在低内存机器上要 6~15s，是"双击 30 秒才见界面"的大头；
// 原生 WinForms 起窗亚秒级。控制台子系统 + 调用方 CREATE_NO_WINDOW 不闪窗。
// 用法：
//   uihost --lang                              语言窗，stdout 输出 zh/en/cancel
//   uihost --progress <stepFile> <steps> <title> <subtitle> <doneTxt>
//                                              进度窗（逐步播报，DONE/FAIL 后 2s 自关）
//   uihost --msg <text>                        收尾提示框（caption 固定 html-FileNest）
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Windows.Forms;

[ComImport, Guid("728AB362-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinX509PrivateKey {
    bool MachineContext { set; }
    int Length { set; }
    int ExportPolicy { set; }
    int KeyUsage { set; }
    int KeyProtection { set; }
    bool Silent { set; }
    void Create();
}

[ComImport, Guid("728AB35A-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinX509CertReq {
    void InitializeFromPrivateKey(int Context, object pPrivateKey, [MarshalAs(UnmanagedType.BStr)] string strTemplateName);
    object Subject { set; }
    DateTime NotBefore { set; }
    DateTime NotAfter { set; }
    object HashAlgorithm { set; }
    object X509Extensions { get; }
    void Encode();
}

[ComImport, Guid("728AB303-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinX500Dn {
    void Encode([MarshalAs(UnmanagedType.BStr)] string strName, int NameStrType);
}

[ComImport, Guid("728AB350-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinX509Enroll {
    void InitializeFromRequest(object pRequest);
    string CreateRequest(int EncodingType);
    void InstallResponse(int Restrictions, [MarshalAs(UnmanagedType.BStr)] string strResponse, int Encoding, [MarshalAs(UnmanagedType.BStr)] string strPassword);
    string CreatePFX([MarshalAs(UnmanagedType.BStr)] string strPassword, int ExportOption, int Encoding);
}

[ComImport, Guid("728AB300-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinObjectId {
    void InitializeFromValue([MarshalAs(UnmanagedType.BStr)] string strValue);
}

[ComImport, Guid("728AB301-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinObjectIds {
    void Add(object pObjectId);
}

[ComImport, Guid("728AB313-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinAltName {
    void InitializeFromString(int NameType, [MarshalAs(UnmanagedType.BStr)] string strValue);
}

[ComImport, Guid("728AB314-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinAltNames {
    void Add(object pAlternativeName);
}

[ComImport, Guid("728AB315-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinExtSan {
    void InitializeEncode(object pValue);
}

[ComImport, Guid("728AB310-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinExtEku {
    void InitializeEncode(object pValue);
}

[ComImport, Guid("728AB30F-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinExtKu {
    void InitializeEncode(int UsageFlags);
}

[ComImport, Guid("728AB316-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinExtBc {
    void InitializeEncode(bool IsCA, bool IsCritical);
}

[ComImport, Guid("728AB30E-217D-11DA-B2A4-000E7BBB2B09"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
interface IFinX509Exts {
    void Add(object pExtension);
}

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
            if (args.Length >= 5 && args[0] == "--make-cert")
            {
                return MakeSelfSignedCert(args[1], args[2], args[3], args[4]);
            }
            if (args.Length >= 2 && args[0] == "--remove-root-cert")
            {
                return RemoveRootCerts(args[1]);
            }
        }
        catch (Exception e) { Console.Write("error:" + e.Message); return 1; }
        return 2;
    }

    static object CreateEnrollCom(string progId)
    {
        Type t = Type.GetTypeFromProgID(progId);
        if (t == null) throw new Exception("COM ProgID not found: " + progId);
        return Activator.CreateInstance(t);
    }

    static int MakeSelfSignedCert(string cn, string pfxPath, string cerPath, string pass)
    {
        object pkObj = CreateEnrollCom("X509Enrollment.CX509PrivateKey");
        IFinX509PrivateKey pk = (IFinX509PrivateKey)pkObj;
        pk.MachineContext = true;
        pk.Length = 2048;
        pk.ExportPolicy = 1;      // AllowExport
        pk.KeyUsage = 0xffffff;  // AllowAllUsages
        pk.KeyProtection = 0;    // NoProtection
        pk.Silent = true;
        pk.Create();

        object reqObj = CreateEnrollCom("X509Enrollment.CX509CertificateRequestCertificate");
        IFinX509CertReq req = (IFinX509CertReq)reqObj;
        req.InitializeFromPrivateKey(2, pkObj, ""); // ContextMachine

        object dnObj = CreateEnrollCom("X509Enrollment.CX500DistinguishedName");
        ((IFinX500Dn)dnObj).Encode("CN=" + cn + " Local", 0);
        req.Subject = dnObj;
        req.NotBefore = DateTime.UtcNow.AddDays(-1);
        req.NotAfter = DateTime.UtcNow.AddYears(10);

        object sha256Obj = CreateEnrollCom("X509Enrollment.CObjectId");
        ((IFinObjectId)sha256Obj).InitializeFromValue("2.16.840.1.101.3.4.2.1");
        req.HashAlgorithm = sha256Obj;

        object sansObj = CreateEnrollCom("X509Enrollment.CAlternativeNames");
        object dnsObj = CreateEnrollCom("X509Enrollment.CAlternativeName");
        ((IFinAltName)dnsObj).InitializeFromString(3, "localhost");
        ((IFinAltNames)sansObj).Add(dnsObj);
        object sanExt = CreateEnrollCom("X509Enrollment.CX509ExtensionAlternativeNames");
        ((IFinExtSan)sanExt).InitializeEncode(sansObj);
        ((IFinX509Exts)req.X509Extensions).Add(sanExt);

        object ekuObj = CreateEnrollCom("X509Enrollment.CObjectId");
        ((IFinObjectId)ekuObj).InitializeFromValue("1.3.6.1.5.5.7.3.1"); // Server Authentication
        object ekusObj = CreateEnrollCom("X509Enrollment.CObjectIds");
        ((IFinObjectIds)ekusObj).Add(ekuObj);
        object ekuExt = CreateEnrollCom("X509Enrollment.CX509ExtensionEnhancedKeyUsage");
        ((IFinExtEku)ekuExt).InitializeEncode(ekusObj);
        ((IFinX509Exts)req.X509Extensions).Add(ekuExt);

        object kuExt = CreateEnrollCom("X509Enrollment.CX509ExtensionKeyUsage");
        ((IFinExtKu)kuExt).InitializeEncode((int)(X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.KeyEncipherment));
        ((IFinX509Exts)req.X509Extensions).Add(kuExt);

        object bcExt = CreateEnrollCom("X509Enrollment.CX509ExtensionBasicConstraints");
        ((IFinExtBc)bcExt).InitializeEncode(false, false);
        ((IFinX509Exts)req.X509Extensions).Add(bcExt);

        req.Encode();

        IFinX509Enroll enroll = (IFinX509Enroll)CreateEnrollCom("X509Enrollment.CX509Enrollment");
        enroll.InitializeFromRequest(reqObj);
        string csr = enroll.CreateRequest(1);
        enroll.InstallResponse(4, csr, 1, "");

        string pfxB64 = enroll.CreatePFX(pass, 0, 1);
        File.WriteAllBytes(pfxPath, Convert.FromBase64String(pfxB64.Trim()));

        X509Certificate2 cert = new X509Certificate2(File.ReadAllBytes(pfxPath), pass, X509KeyStorageFlags.Exportable);
        File.WriteAllBytes(cerPath, cert.Export(X509ContentType.Cert));
        cert.FriendlyName = cn;

        X509Store rootStore = new X509Store(StoreName.Root, StoreLocation.LocalMachine);
        rootStore.Open(OpenFlags.ReadWrite);
        try
        {
            X509Certificate2Collection toRemove = new X509Certificate2Collection();
            foreach (X509Certificate2 old in rootStore.Certificates)
            {
                if (old.Subject != null && old.Subject.IndexOf(cn, StringComparison.OrdinalIgnoreCase) >= 0) toRemove.Add(old);
            }
            rootStore.RemoveRange(toRemove);
            rootStore.Add(cert);
        }
        finally { rootStore.Close(); }
        return 0;
    }

    static int RemoveRootCerts(string cn)
    {
        X509Store rootStore = new X509Store(StoreName.Root, StoreLocation.LocalMachine);
        rootStore.Open(OpenFlags.ReadWrite);
        try
        {
            X509Certificate2Collection toRemove = new X509Certificate2Collection();
            foreach (X509Certificate2 old in rootStore.Certificates)
            {
                if (old.Subject != null && old.Subject.IndexOf(cn, StringComparison.OrdinalIgnoreCase) >= 0) toRemove.Add(old);
            }
            rootStore.RemoveRange(toRemove);
        }
        finally { rootStore.Close(); }
        return 0;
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

    // —— 语言窗：灰底 + 系统控件 + 按系统 UI 语言默认勾选（中文系统默认简体中文，英文系统默认 English）——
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

        bool sysIsZh = false;
        try
        {
            string cul = System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
            sysIsZh = string.Equals(cul, "zh", StringComparison.OrdinalIgnoreCase);
        }
        catch { }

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
        rEn.Checked = !sysIsZh;
        f.Controls.Add(rEn);
        rEn.Left = (f.ClientSize.Width - rEn.PreferredSize.Width) / 2;
        rEn.Top = 115;

        RadioButton rZh = new RadioButton();
        rZh.Text = "\u7b80\u4f53\u4e2d\u6587";
        rZh.Font = new Font("Microsoft YaHei", 14f);
        rZh.AutoSize = true;
        rZh.Checked = sysIsZh;
        f.Controls.Add(rZh);
        rZh.Left = (f.ClientSize.Width - rZh.PreferredSize.Width) / 2;
        rZh.Top = 165;

        Button ok = new Button();
        ok.Text = sysIsZh ? "\u786e\u5b9a" : "OK";
        ok.Size = new Size(125, 38);
        ok.Left = 87;
        ok.Top = 235;
        ok.Font = new Font("Microsoft YaHei", 11f);
        f.Controls.Add(ok);

        Button cancel = new Button();
        cancel.Text = sysIsZh ? "\u53d6\u6d88" : "Cancel";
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

    // —— 进度窗：清晰蓝头 + 平滑进度条 + 槽位原地刷新 + 独立状态文件 + 防截断宽屏布局 ——
    static void ProgressForm(string stepFile, int steps, string title, string subtitle, string doneTxt)
    {
        int W = 720, H = 520;
        Form f = new Form();
        f.Text = title;
        f.FormBorderStyle = FormBorderStyle.FixedDialog;
        f.MaximizeBox = false;
        f.MinimizeBox = false;
        f.StartPosition = FormStartPosition.CenterScreen;
        f.ClientSize = new Size(W, H);
        f.BackColor = Color.White;
        f.TopMost = true;
        Icon ico = LoadIcon();
        if (ico != null) f.Icon = ico;

        Panel header = new Panel();
        header.Bounds = new Rectangle(0, 0, W, 58);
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
        sub.Left = 64 + brand.PreferredWidth + 12;
        sub.Top = 19;

        BlueBar bar = new BlueBar();
        bar.Bounds = new Rectangle(24, 78, W - 48, 22);
        bar.Maximum = steps > 0 ? steps : 8;
        bar.ForeColor = Color.FromArgb(31, 90, 166);
        f.Controls.Add(bar);

        Label cur = new Label();
        cur.Bounds = new Rectangle(24, 108, W - 48, 24);
        cur.Font = new Font("Microsoft YaHei", 11.5f);
        cur.AutoEllipsis = true;
        cur.Text = "";
        f.Controls.Add(cur);

        ListBox lb = new ListBox();
        lb.Bounds = new Rectangle(24, 138, W - 48, H - 154);
        lb.Font = new Font("Microsoft YaHei", 10.5f);
        lb.BorderStyle = BorderStyle.FixedSingle;
        lb.IntegralHeight = false;
        lb.HorizontalScrollbar = true;
        f.Controls.Add(lb);

        bool isZh = doneTxt != null && doneTxt.IndexOf("完成", StringComparison.Ordinal) >= 0;
        string statFile = stepFile + ".stat";
        int shown = 0;
        int visibleSteps = 0;
        int closeCountdown = -1;
        int ticks = 0;
        Dictionary<string, int> slotMap = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        Timer t = new Timer();
        t.Interval = 200;
        t.Tick += delegate
        {
            ticks++;
            if (ticks > 5000) { t.Stop(); f.Close(); return; }   // 约 16min 硬超时兜底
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
            // 若文件被外部清空/截断，自动重置游标重新同步，绝不丢行或错位
            if (lines.Length < shown)
            {
                shown = 0;
                visibleSteps = 0;
                slotMap.Clear();
                lb.Items.Clear();
                bar.Value = 0;
            }
            if (lines.Length > 0)
            {
                string lastRaw = lines[lines.Length - 1].TrimEnd('\r');
                while (shown < lines.Length)
                {
                    string ln = lines[shown].TrimEnd('\r');
                    shown++;
                    if (ln == "DONE")
                    {
                        cur.Text = doneTxt;
                        continue;
                    }
                    if (ln.StartsWith("FAIL:"))
                    {
                        string reason = ln.Substring(5).Trim();
                        string failMsg = isZh ? ("操作失败：" + reason) : ("Failed: " + reason);
                        lb.Items.Add(failMsg);
                        visibleSteps++;
                        cur.Text = failMsg;
                        continue;
                    }
                    if (ln.StartsWith("MAX:"))
                    {
                        int mVal = 0;
                        if (int.TryParse(ln.Substring(4).Trim(), out mVal) && mVal > 0)
                        {
                            bar.Maximum = Math.Max(mVal, visibleSteps + 1);
                        }
                        continue;
                    }
                    if (ln.StartsWith("STAT:"))
                    {
                        cur.Text = ln.Substring(5);
                        continue;
                    }
                    if (ln.StartsWith("SLOT:"))
                    {
                        int sep = ln.IndexOf('|');
                        if (sep > 5)
                        {
                            string key = ln.Substring(5, sep - 5).Trim();
                            string txt = ln.Substring(sep + 1);
                            int idx;
                            if (slotMap.TryGetValue(key, out idx) && idx >= 0 && idx < lb.Items.Count)
                            {
                                lb.Items[idx] = txt;
                            }
                            else
                            {
                                idx = lb.Items.Add(txt);
                                slotMap[key] = idx;
                                visibleSteps++;
                            }
                            cur.Text = txt;
                            continue;
                        }
                    }
                    if (ln.StartsWith("UPD:"))
                    {
                        string upd = ln.Substring(4);
                        if (lb.Items.Count > 0) lb.Items[lb.Items.Count - 1] = upd;
                        else { lb.Items.Add(upd); visibleSteps++; }
                        cur.Text = upd;
                        continue;
                    }
                    lb.Items.Add(ln);
                    visibleSteps++;
                    cur.Text = ln;
                }
                if (lb.Items.Count > 0) lb.TopIndex = lb.Items.Count - 1;
                if (lastRaw == "DONE")
                {
                    cur.Text = doneTxt;
                    bar.Value = bar.Maximum;
                    if (closeCountdown < 0) closeCountdown = 15; // 200ms * 15 = 3 秒
                }
                else if (lastRaw.StartsWith("FAIL:"))
                {
                    if (closeCountdown < 0) closeCountdown = 35; // 7 秒
                }
                else
                {
                    bar.Value = Math.Min(visibleSteps, bar.Maximum);
                    // 读取独立旁路状态文件 .stat 更新顶部提示（不污染列表）
                    try
                    {
                        if (File.Exists(statFile))
                        {
                            string stTxt = File.ReadAllText(statFile, Encoding.UTF8).Trim();
                            if (stTxt.Length > 0) cur.Text = stTxt;
                        }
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
