# Windows-only. Exercise the packaged still-frame host inside a hidden mock
# desktop. No attachment to Explorer, no screen capture, no user settings.
$ErrorActionPreference = 'Stop'
$executable = (Resolve-Path (Join-Path $PSScriptRoot '..\..\dist\desktop\AppYa.exe')).Path
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

public static class AppYaStillFixture {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(
        uint ex, string cls, string name, uint style, int x, int y, int w, int h,
        IntPtr parent, IntPtr menu, IntPtr instance, IntPtr lp);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint cmd);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr window, int index);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);

    static void Check(bool success, string what) {
        if (!success) throw new InvalidOperationException(what);
    }
    static void Send(Process p, BinaryWriter input, int w, int h, bool first) {
        int dw = first ? w : 2, dh = first ? h : 2;
        foreach (int i in new int[]{ w,h,0,0,dw,dh,0,0 }) input.Write(i);
        input.Write(new byte[dw * dh * 4]);
        input.Flush();
        var output = new byte[1];
        var read = p.StandardOutput.BaseStream.ReadAsync(output, 0, 1);
        Check(read.Wait(5000) && read.Result == 1 && output[0] == 49, "No acknowledgment from wallpaper host");
    }
    public static string Verify(string exe, int scale) {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        int w = GetSystemMetrics(0), h = GetSystemMetrics(1);
        var zero = IntPtr.Zero;
        var parent = CreateWindowEx(0, "STATIC", "Hidden test", 0x80000000, 0,0,w,h,zero,zero,zero,zero);
        Check(parent != zero, "Missing hidden parent");
        try {
            var live = CreateWindowEx(0, "STATIC", "AppYa Wallpaper", 0x50000000, 0,0,w,h,parent,zero,zero,zero);
            Check(live != zero, "Missing mock live surface");
            var start = new ProcessStartInfo(exe, "/wallpaper-still") {
                CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden, UseShellExecute = false,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            using (var p = Process.Start(start)) {
                try {
                    // SetWindowPos sends messages to the parent thread. Like
                    // Electron, service them while the pipe carries the image.
                    var probe = System.Threading.Tasks.Task.Run(() => {
                        var input = new BinaryWriter(p.StandardInput.BaseStream);
                        input.Write(Process.GetCurrentProcess().Id);
                        input.Write(live.ToInt64());
                        Send(p, input, w / scale, h / scale, true);
                        var still = GetWindow(live, 2);
                        Check(still != zero && GetParent(still) == parent, "Still is not immediately below live window");
                        Rect bounds;
                        Check(GetWindowRect(still, out bounds) && bounds.Right-bounds.Left == w && bounds.Bottom-bounds.Top == h,
                            "Still does not cover the monitor");
                        Check((GetWindowLongW(still, -16) & 0x10000000) != 0, "Still is not presented");
                        Check((GetWindowLongW(still, -20) & 0x08000020) == 0x08000020, "Still must not activate or intercept clicks");
                        Send(p, input, w / scale, h / scale, false);
                        Check(GetWindow(live, 2) == still, "Surface was replaced");
                        input.Close();
                        Check(p.WaitForExit(3000) && p.ExitCode == 0 && !IsWindow(still), "Host did not release its surface");
                    });
                    var timer = Stopwatch.StartNew();
                    while (!probe.IsCompleted) {
                        System.Windows.Forms.Application.DoEvents();
                        Check(timer.ElapsedMilliseconds < 10000, "Still host timeout");
                        System.Threading.Thread.Sleep(3);
                    }
                    probe.GetAwaiter().GetResult();
                    return String.Format("OK: {0}x{1} display at {2}x, still below live surface, click-through, reuse, release", w,h,scale);
                } finally {
                    if (!p.HasExited) { p.Kill(); p.WaitForExit(3000); }
                    if (p.HasExited && p.ExitCode != 0) Console.Error.WriteLine(p.StandardError.ReadToEnd());
                }
            }
        } finally {
            DestroyWindow(parent);
            SetThreadDpiAwarenessContext(previous);
        }
    }
}
'@
[AppYaStillFixture]::Verify($executable, 1)
[AppYaStillFixture]::Verify($executable, 2)
