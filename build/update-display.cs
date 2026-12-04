using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

// Display only. The Windows installer retains sole ownership of the update.
internal sealed class UpdateDisplay : Form {
    private readonly Process installer;
    private readonly System.Threading.EventWaitHandle done;
    private readonly string version;
    private readonly Timer timer = new Timer();
    private readonly Stopwatch animation = Stopwatch.StartNew();
    private bool animate = SystemInformation.IsMenuAnimationEnabled;

    private UpdateDisplay(Process process, string target) {
        installer = process;
        try { done = System.Threading.EventWaitHandle.OpenExisting("Local\\QingdaoUpdateDisplay-" + process.Id); }
        catch (System.Threading.WaitHandleCannotBeOpenedException) { }
        version = target;
        Text = "轻岛更新";
        AccessibleName = "轻岛正在安装更新 " + version;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        BackColor = Color.FromArgb(237, 244, 235);
        StartPosition = FormStartPosition.Manual;
        ClientSize = new Size(270, 64);
        Rectangle area = Screen.FromPoint(Cursor.Position).WorkingArea;
        Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + 12);
        using (GraphicsPath outline = new GraphicsPath()) {
            outline.AddArc(0, 0, 64, 64, 90, 180);
            outline.AddArc(Width - 64, 0, 64, 64, 270, 180);
            outline.CloseFigure();
            Region = new Region(outline);
        }
        timer.Interval = animate ? 60 : 400;
        timer.Tick += delegate {
            if (installer.HasExited || (done != null && done.WaitOne(0))) Close();
            else if (animate) Invalidate();
        };
        timer.Start();
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var track = new Pen(Color.FromArgb(203,220,203),3))
        using (var fill = new Pen(Color.FromArgb(56,118,80),3))
        using (var title = new Font("Microsoft YaHei UI", 11, FontStyle.Bold))
        using (var label = new Font("Microsoft YaHei UI", 9))
        using (var ink = new SolidBrush(Color.FromArgb(36,73,56))) {
            fill.StartCap = fill.EndCap = LineCap.Round;
            g.DrawEllipse(track,16,14,36,36);
            g.DrawArc(fill,16,14,36,36,animate ? (int)(animation.ElapsedMilliseconds % 1200 * 360 / 1200) - 90 : -90, 100);
            g.DrawString("正在安装更新", title, ink, 65, 10);
            g.DrawString("轻岛 " + version, label, ink, 65, 35);
        }
    }
    protected override void Dispose(bool disposing) { if (disposing) { timer.Dispose(); if (done != null) done.Dispose(); } base.Dispose(disposing); }
    [STAThread] private static void Main(string[] args) {
        int id;
        if (args.Length != 2 || !int.TryParse(args[0], out id) || args[1].Length > 40) return;
        try {
            using (var process = Process.GetProcessById(id)) {
                if (process.HasExited) return;
                Application.EnableVisualStyles();
                using (var form = new UpdateDisplay(process,args[1])) Application.Run(form);
            }
        } catch (ArgumentException) { } catch (InvalidOperationException) { }
    }
}
