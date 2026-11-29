using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text.RegularExpressions;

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

    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public Limits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", EntryPoint = "SetInformationJobObject", SetLastError = true)]
    static extern bool SetExtendedLimits(IntPtr job, int type, ref ExtendedLimits limits, int size);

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

    // ProcessStartInfo on .NET Framework accepts one Windows argument string.
    static string Quote(string value)
    {
        return "\"" + Regex.Replace(value, @"(\\*)(""|$)", match =>
            match.Groups[1].Value + match.Groups[1].Value +
            (match.Groups[2].Value == "\"" ? "\\\"" : "")) + "\"";
    }

    [DllImport("kernel32.dll", EntryPoint = "QueryInformationJobObject", SetLastError = true)]
    static extern bool QueryProcessIds(IntPtr job, int type, IntPtr buffer, int size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    static int CountLiveMembers(IntPtr job, out int unqueryable)
    {
        const int BasicProcessIdList = 3;
        const uint Synchronize = 0x00100000;
        const uint WaitTimeout = 258;
        const int size = 4096;
        IntPtr buffer = Marshal.AllocHGlobal(size);
        unqueryable = 0;
        try
        {
            if (!QueryProcessIds(job, BasicProcessIdList, buffer, size, IntPtr.Zero))
                return -1;
            int entries = Marshal.ReadInt32(buffer, 4);
            var ids = new System.Collections.Generic.HashSet<int>();
            for (int i = 0; i < entries; i++)
                ids.Add(checked((int)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64()));
            int live = 0;
            foreach (int pid in ids)
            {
                IntPtr process = OpenProcess(Synchronize, false, pid);
                if (process == IntPtr.Zero)
                {
                    // ERROR_INVALID_PARAMETER is expected if the PID exited between queries.
                    if (Marshal.GetLastWin32Error() != 87) unqueryable++;
                    continue;
                }
                if (WaitForSingleObject(process, 0) == WaitTimeout) live++;
                CloseHandle(process);
            }
            return live;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    static int RunLauncher(string[] args)
    {
        const uint KillOnJobClose = 0x00002000;
        const int ExtendedLimitInformation = 9;
        uint ceiling = uint.Parse(args[1]);
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return Unavailable("CreateOuterJob");
        var limits = new ExtendedLimits
        {
            Basic = new Limits {Flags = ActiveProcessLimit | KillOnJobClose, ActiveProcesses = ceiling},
        };
        if (!SetExtendedLimits(job, ExtendedLimitInformation, ref limits, Marshal.SizeOf(limits)))
        {
            int result = Unavailable("SetOuterJobLimits");
            CloseHandle(job);
            return result;
        }
        if (!AssignProcessToJobObject(job, GetCurrentProcess()))
        {
            int result = Unavailable("AssignOuterSupervisor");
            CloseHandle(job);
            return result;
        }
        // Keep the non-inheritable job handle until this supervisor exits.
        string[] commandArgs = Array.ConvertAll(args, Quote);
        var start = new ProcessStartInfo(args[2], string.Join(" ", commandArgs, 3, args.Length - 3));
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;
        using (var launcher = Process.Start(start))
        {
            launcher.OutputDataReceived += (sender, data) => { if (data.Data != null) Console.WriteLine(data.Data); };
            launcher.ErrorDataReceived += (sender, data) => { if (data.Data != null) Console.Error.WriteLine(data.Data); };
            launcher.BeginOutputReadLine();
            launcher.BeginErrorReadLine();
            uint peak = 0;
            int peakLive = 0, maxUnqueryable = 0;
            Accounting accounting;
            do
            {
                if (!QueryInformationJobObject(job, BasicAccountingInformation, out accounting,
                    Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero))
                    return Unavailable("QueryOuterJob");
                peak = Math.Max(peak, accounting.ActiveProcesses);
                int unqueryable;
                int live = CountLiveMembers(job, out unqueryable);
                if (live < 0) return Unavailable("QueryOuterJobProcessIds");
                peakLive = Math.Max(peakLive, live);
                maxUnqueryable = Math.Max(maxUnqueryable, unqueryable);
            } while (!launcher.WaitForExit(10));

            for (int i = 0; accounting.ActiveProcesses > 1 && i < 50; i++)
            {
                Thread.Sleep(10);
                if (!QueryInformationJobObject(job, BasicAccountingInformation, out accounting,
                    Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero))
                    return Unavailable("QueryOuterJobAfterExit");
            }
            launcher.WaitForExit();
            int afterUnqueryable;
            int afterLive = CountLiveMembers(job, out afterUnqueryable);
            if (afterLive < 0) return Unavailable("QueryOuterJobProcessIdsAfterExit");
            Console.WriteLine("TREE " + peak + " " + peakLive + " " + afterLive + " "
                + Math.Max(maxUnqueryable, afterUnqueryable) + " " + launcher.ExitCode);
        }
        return 0;
    }

    // This worker runs under the outer limit; it does not configure another Job.
    static int ExerciseOuterLimit(int limit)
    {
        var active = new System.Collections.Generic.List<Process>();
        int rejection = 0;
        for (int i = 0; i < limit; i++)
        {
            try
            {
                var child = StartChild();
                if (child.WaitForExit(50))
                {
                    rejection = child.ExitCode;
                    child.Dispose();
                    break;
                }
                active.Add(child);
            }
            catch (Win32Exception error)
            {
                rejection = error.NativeErrorCode;
                break;
            }
        }
        int started = active.Count;
        bool reused = false;
        if (started > 0 && rejection != 0)
        {
            Thread.Sleep(160);
            StopChild(active[0]);
            active.RemoveAt(0);
            var retry = StartChild();
            reused = !retry.WaitForExit(50);
            active.Add(retry);
        }
        var pids = active.ConvertAll(child => child.Id.ToString());
        Console.WriteLine("LOAD " + started + " " + rejection + " " + (reused ? 1 : 0) + " " + string.Join(",", pids));
        foreach (Process child in active) child.Dispose();
        // Intentionally leave these bounded children to the MXC lifecycle.
        return 0;
    }

    static int Main(string[] args)
    {
        if (args.Length >= 4 && args[0] == "--launch") return RunLauncher(args);
        if (args.Length == 2 && args[0] == "--load") return ExerciseOuterLimit(int.Parse(args[1]));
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
