# The real helper only sees this hidden test window and its synthetic icon.
# No Explorer window, real mouse or installed client is involved.
$ErrorActionPreference = 'Stop'
$executable = (Resolve-Path (Join-Path $PSScriptRoot '..\..\dist\desktop\AppYa.exe')).Path
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class AppYaInputFixture {
    delegate IntPtr Proc(IntPtr w,uint m,IntPtr a,IntPtr b);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Class {
        public uint style;
        public Proc procedure;
        public int extra1, extra2;
        public IntPtr instance, icon, cursor, brush;
        public string menu, name;
    }
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr window,uint msg,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern ushort RegisterClassW(ref Class cls);
    [DllImport("comctl32.dll")] static extern void InitCommonControls();
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Item {
        public uint mask;
        public int index,sub;
        public uint state,maskState;
        public string title;
        public int length,image;
        public IntPtr data;
        public int indent,group,columns;
        public IntPtr cols,formats;
        public int groupIndex;
    }
    [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr window,uint msg,IntPtr w, ref Item item);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(
        uint ex, string cls, string name, uint style, int x, int y, int w, int h,
        IntPtr parent, IntPtr menu, IntPtr instance, IntPtr lp);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p,IntPtr prev,string cls,string name);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window,uint msg,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr window, int index);
    [DllImport("user32.dll")] static extern int GetWindowRgn(IntPtr window, IntPtr region);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int l,int t,int r,int b);
    [DllImport("gdi32.dll")] static extern bool PtInRegion(IntPtr region,int x,int y);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    static readonly Proc procedure = DefWindowProcW;
    static readonly IntPtr zero = IntPtr.Zero;
    static void Check(bool success,string what) { if (!success) throw new InvalidOperationException(what); }
    static IntPtr Child(IntPtr parent, string name, string text) {
        var w = CreateWindowEx(0,name,text,0x50000000,0,0,600,360,parent,zero,zero,zero);
        Check(w != zero,"Missing child " + name);
        return w;
    }
    static void Action(Process p, IntPtr surface, int x, int y, int wheel, int revision) {
        var pt = new IntPtr(x + (y << 16));
        if (wheel != 0) PostMessageW(surface,0x20a,new IntPtr(wheel << 16),pt);
        else {
            PostMessageW(surface,0x201,new IntPtr(1),pt);
            PostMessageW(surface,0x202,zero,pt);
        }
        var bytes = new byte[12];
        var read = p.StandardOutput.BaseStream.ReadAsync(bytes,0,12);
        Check(read.Wait(1500) && read.Result == 12,"Gesture timeout");
        Check(BitConverter.ToInt32(bytes,0)==revision && BitConverter.ToInt32(bytes,4)==wheel &&
              BitConverter.ToInt32(bytes,8)==y, "Incorrect gesture");
    }
    public static void Verify(string exe) {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        var cls = new Class { procedure=procedure, name="SHELLDLL_DefView" };
        Check(RegisterClassW(ref cls)!=0,"Cannot register fixture");
        var parent = CreateWindowEx(0,"STATIC","Hidden input test",0x80000000,0,0,600,360,zero,zero,zero,zero);
        Check(parent!=zero,"Missing parent");
        try {
            var live = Child(parent,"STATIC","AppYa Wallpaper");
            var icons = Child(parent,cls.name,"Fake icon host");
            InitCommonControls();
            var list = Child(icons,"SysListView32","Test");
            var entry = new Item {mask=1,title="Example"};
            Check(SendMessageW(list,0x104d,zero,ref entry)==zero,"Unable to create the test icon");
            var start = new ProcessStartInfo(exe,"/wallpaper-lyrics") {
                CreateNoWindow=true, WindowStyle=ProcessWindowStyle.Hidden, UseShellExecute=false,
                RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true
            };
            using (var p=Process.Start(start)) {
                try {
                    var probe=System.Threading.Tasks.Task.Run(() => {
                        var input=new BinaryWriter(p.StandardInput.BaseStream);
                        input.Write(Process.GetCurrentProcess().Id);
                        input.Write(live.ToInt64());
                        foreach(int value in new int[]{0,0,460,200,12}) input.Write(value);
                        input.Flush();
                        IntPtr surface=zero;
                        for (int i=0;i<350 && !p.HasExited;i++) {
                            surface=FindWindowEx(parent,zero,"AppYaLyrics",null);
                            if (surface!=zero && (GetWindowLongW(surface,-16)&0x10000000)!=0) break;
                            Thread.Sleep(10);
                        }
                        Check(surface!=zero && !p.HasExited,"No surface, status " + (p.HasExited ? p.ExitCode : -1));
                        Check((GetWindowLongW(surface,-20)&0x08000000)!=0,"Surface must not activate");
                        var region=CreateRectRgn(0,0,0,0);
                        try {
                            Check(GetWindowRgn(surface,region)!=0 && PtInRegion(region,350,60) &&
                                  !PtInRegion(region,470,60), "Incorrect region");
                            Check(!PtInRegion(region,36,10), "Desktop icon is covered");
                        } finally { DeleteObject(region); }
                        // Even an in-flight message over a newly excluded icon
                        // must not be forwarded to the lyrics renderer.
                        var icon = new IntPtr(36 + (10 << 16));
                        PostMessageW(surface,0x201,new IntPtr(1),icon);
                        PostMessageW(surface,0x202,zero,icon);
                        Action(p,surface,350,62,0,12);
                        Action(p,surface,355,131,-120,12);
                        Action(p,surface,373,120,120,12);
                        foreach(int value in new int[]{0,0,530,220,13}) input.Write(value);
                        input.Flush();
                        var moved = CreateRectRgn(0,0,0,0);
                        try {
                            for (int i=0;i<120;i++) {
                                if (GetWindowRgn(surface,moved)!=0 && PtInRegion(moved,510,203)) break;
                                Thread.Sleep(10);
                            }
                            Check(PtInRegion(moved,510,203) && !PtInRegion(moved,36,10),"Resize lost icon exclusion");
                        } finally { DeleteObject(moved); }
                        Action(p,surface,510,203,0,13);
                        input.Close();
                        Check(p.WaitForExit(3000) && p.ExitCode==0 && !IsWindow(surface),"Surface did not close");
                    });
                    var timer=Stopwatch.StartNew();
                    while(!probe.IsCompleted) {
                        Application.DoEvents();
                        Check(timer.ElapsedMilliseconds<12000,"Input timeout");
                        Thread.Sleep(3);
                    }
                    probe.GetAwaiter().GetResult();
                } finally {
                    if (!p.HasExited) { p.Kill(); p.WaitForExit(3000); }
                }
            }
        } finally {
            DestroyWindow(parent);
            SetThreadDpiAwarenessContext(previous);
        }
    }
}
'@
[AppYaInputFixture]::Verify($executable)
Write-Output "OK: hidden wallpaper input host, lyric bounds, click, both wheel directions, no activation, release"
