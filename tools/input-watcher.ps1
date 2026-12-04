# cladis keyboard / mouse activity watcher
#
# Why this file exists: the main process uses it to tell "the user is typing"
# apart from "the user is clicking". Electron only exposes how many seconds
# the system has been idle (powerMonitor.getSystemIdleTime, the Win32
# GetLastInputInfo equivalent) - it cannot say what kind of input happened,
# so that distinction is made here.
#
# How: two low level hooks (WH_KEYBOARD_LL / WH_MOUSE_LL). Only a real press
# fires the callback.
#   (An earlier version polled GetAsyncKeyState instead. In practice Chinese
#    IMEs and background apps made it report keys like Backspace as "just
#    pressed" over and over, which pinned the pet in the running animation.
#    Hooks do not have that problem.)
#
# The hook callbacks only bump a volatile flag - low level hooks are killed by
# the system if they take longer than LowLevelHooksTimeout (300ms), so no I/O
# is allowed in there. The actual printing happens in the message pump's idle
# tick.
#
# Output (stdout, one per line, plain ASCII so encoding can never bite):
#   ready   - hooks installed, watching
#   key     - a keyboard key was pressed
#   mouse   - a mouse button was pressed (left / right / middle / side)
#   failed  - hooks could not be installed, the main process falls back to
#             idle detection only
#
# Run it by hand:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/input-watcher.ps1
#
# IMPORTANT: every character in this file, especially inside $source, must stay
# ASCII. PowerShell 5.1 writes the -TypeDefinition source to a temp .cs file
# using the system ANSI codepage while csc reads it as UTF-8, so a Chinese
# comment in there is enough to break the compile. The same applies to the
# script itself when it is saved as UTF-8 without a BOM. The Chinese notes for
# this component live in README.md instead.

$ErrorActionPreference = 'Stop'

$source = @'
using System;
using System.Runtime.InteropServices;

public static class CladisInputWatcher
{
    private const int WH_KEYBOARD_LL = 13;
    private const int WH_MOUSE_LL = 14;

    private const int WM_KEYDOWN = 0x0100;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_LBUTTONDOWN = 0x0201;
    private const int WM_RBUTTONDOWN = 0x0204;
    private const int WM_MBUTTONDOWN = 0x0207;
    private const int WM_XBUTTONDOWN = 0x020B;

    private const uint PM_REMOVE = 0x0001;

    private delegate IntPtr LowLevelProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    private static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

    // Keep references alive: if the delegate gets collected the hook callback
    // becomes a dangling pointer and the process dies.
    private static LowLevelProc keyboardProc;
    private static LowLevelProc mouseProc;
    private static IntPtr keyboardHook = IntPtr.Zero;
    private static IntPtr mouseHook = IntPtr.Zero;

    // The hook callbacks only touch these two flags - never do I/O there.
    private static volatile bool pendingKey;
    private static volatile bool pendingMouse;

    public static bool KeyboardHooked { get { return keyboardHook != IntPtr.Zero; } }
    public static bool MouseHooked { get { return mouseHook != IntPtr.Zero; } }

    public static void Install()
    {
        IntPtr module = GetModuleHandle(null);
        if (module == IntPtr.Zero) module = GetModuleHandle("user32.dll");

        keyboardProc = KeyboardCallback;
        mouseProc = MouseCallback;
        keyboardHook = SetWindowsHookEx(WH_KEYBOARD_LL, keyboardProc, module, 0);
        mouseHook = SetWindowsHookEx(WH_MOUSE_LL, mouseProc, module, 0);
    }

    public static void Remove()
    {
        if (keyboardHook != IntPtr.Zero) { UnhookWindowsHookEx(keyboardHook); keyboardHook = IntPtr.Zero; }
        if (mouseHook != IntPtr.Zero) { UnhookWindowsHookEx(mouseHook); mouseHook = IntPtr.Zero; }
    }

    // Low level hooks only fire while the thread that installed them keeps
    // pumping messages, so this loop is mandatory. It also flushes the flags on
    // every idle tick: at most 40ms of latency, negligible next to the 2.5s the
    // caller holds a phase for.
    public static void Loop()
    {
        MSG msg;
        while (true)
        {
            while (PeekMessage(out msg, IntPtr.Zero, 0, 0, PM_REMOVE))
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }
            Flush();
            System.Threading.Thread.Sleep(40);
        }
    }

    private static void Flush()
    {
        bool key = pendingKey;
        bool mouse = pendingMouse;
        if (!key && !mouse) return;
        pendingKey = false;
        pendingMouse = false;
        if (key)
        {
            Console.Out.WriteLine("key");
        }
        if (mouse)
        {
            Console.Out.WriteLine("mouse");
        }
        Console.Out.Flush();
    }

    private static IntPtr KeyboardCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            int message = wParam.ToInt32();
            if (message == WM_KEYDOWN || message == WM_SYSKEYDOWN)
            {
                pendingKey = true;
            }
        }
        return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
    }

    private static IntPtr MouseCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            int message = wParam.ToInt32();
            if (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN || message == WM_MBUTTONDOWN || message == WM_XBUTTONDOWN)
            {
                pendingMouse = true;
            }
        }
        return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
    }
}
'@

Add-Type -TypeDefinition $source -Language CSharp | Out-Null

[CladisInputWatcher]::Install()

if (-not [CladisInputWatcher]::KeyboardHooked -and -not [CladisInputWatcher]::MouseHooked) {
    [Console]::Out.WriteLine('failed')
    [Console]::Out.Flush()
    exit 1
}

[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()

try {
    [CladisInputWatcher]::Loop()
} finally {
    [CladisInputWatcher]::Remove()
}
