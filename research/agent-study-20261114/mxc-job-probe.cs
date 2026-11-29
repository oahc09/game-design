using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

static class MxcJobProbe
{
    const uint ActiveProcessLimit = 0x00000008;
    const int BasicLimitInformation = 2;
    const int BasicAccountingInformation = 1;

    [StructLayout(LayoutKind.Sequential)]
    struct Limits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Accounting
    {
        public long TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int type, out Accounting accounting, int size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static int Unavailable(string operation)
    {
        Console.WriteLine("NOT_RUN " + operation + " " + Marshal.GetLastWin32Error());
        return 0;
    }

    static Process StartChild()
    {
        var start = new ProcessStartInfo(typeof(MxcJobProbe).Assembly.Location, "--hold");
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        return Process.Start(start);
    }

    static void StopChild(Process child)
    {
        if (child == null) return;
        using (child)
        {
            if (!child.HasExited) child.Kill();
            child.WaitForExit();
        }
    }

    static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--hold")
        {
            Thread.Sleep(5000);
            return 0;
        }
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return Unavailable("CreateJobObject");
        Process first = null, excess = null, retry = null;
        try
        {
            var limits = new Limits { Flags = ActiveProcessLimit, ActiveProcesses = 2 };
            if (!SetInformationJobObject(job, BasicLimitInformation, ref limits, Marshal.SizeOf(limits)))
                return Unavailable("SetInformationJobObject");
            if (!AssignProcessToJobObject(job, GetCurrentProcess()))
                return Unavailable("AssignProcessToJobObject");

            first = StartChild();
            Accounting accounting;
            if (!QueryInformationJobObject(job, BasicAccountingInformation, out accounting,
                Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero))
                return Unavailable("QueryInformationJobObject");
            bool within = !first.HasExited && accounting.ActiveProcesses == 2;
            int rejection = 0;
            try
            {
                excess = StartChild();
                if (excess.WaitForExit(750)) rejection = excess.ExitCode;
            }
            catch (Win32Exception error)
            {
                rejection = error.NativeErrorCode;
            }

            StopChild(first);
            first = null;
            retry = StartChild();
            bool slotReused = !retry.HasExited;
            Console.WriteLine("MEASURED " + (within ? 1 : 0) + " " + rejection + " " + (slotReused ? 1 : 0));
            return 0;
        }
        finally
        {
            StopChild(first);
            StopChild(excess);
            StopChild(retry);
            CloseHandle(job);
        }
    }
}
