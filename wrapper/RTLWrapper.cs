// RTL Smart Wrapper
// Installed in place of a WebView2/Pake application executable.
// The original executable is kept next to it as "<name>.rtl-orig.exe".
// This stub starts the hidden RTL host (node.exe host.mjs --exe <original>),
// which launches the original app with a private DevTools port and injects the
// RTL engine. If node or the host is unavailable the app still starts normally.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;

[assembly: AssemblyTitle("RTL Smart Wrapper")]
[assembly: AssemblyProduct("RTL Smart")]
[assembly: AssemblyCompany("RTL Smart")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

static class Program
{
    static string Quote(string s)
    {
        if (string.IsNullOrEmpty(s)) return "\"\"";
        bool need = false;
        foreach (char c in s) { if (c == ' ' || c == '\t' || c == '"') { need = true; break; } }
        if (!need) return s;
        StringBuilder sb = new StringBuilder();
        sb.Append('"');
        int bs = 0;
        foreach (char c in s)
        {
            if (c == '\\') { bs++; sb.Append(c); }
            else if (c == '"') { sb.Append('\\', bs * 2 + 1); sb.Append('"'); bs = 0; }
            else { if (bs > 0) bs = 0; sb.Append(c); }
        }
        if (bs > 0) sb.Append('\\', bs * 2);
        sb.Append('"');
        return sb.ToString();
    }

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            string self = Assembly.GetExecutingAssembly().Location;
            string dir = Path.GetDirectoryName(self);
            string baseName = Path.GetFileNameWithoutExtension(self);
            string real = Path.Combine(dir, baseName + ".rtl-orig.exe");

            string home = Environment.GetEnvironmentVariable("RTL_SMART_HOME");
            if (string.IsNullOrEmpty(home))
            {
                home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RTL-Smart");
            }
            string host = Path.Combine(Path.Combine(home, "host"), "host.mjs");

            string node = null;
            try
            {
                string np = Path.Combine(home, "node-path.txt");
                if (File.Exists(np)) node = File.ReadAllText(np).Trim();
            }
            catch { }
            if (string.IsNullOrEmpty(node) || !File.Exists(node))
            {
                node = Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs"), "node.exe");
            }

            bool launched = false;
            if (File.Exists(real) && File.Exists(host) && File.Exists(node))
            {
                try
                {
                    StringBuilder sb = new StringBuilder();
                    sb.Append(Quote(host));
                    sb.Append(" --exe ").Append(Quote(real));
                    foreach (string a in args)
                    {
                        sb.Append(" --arg ").Append(Quote(a));
                    }
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = node;
                    psi.Arguments = sb.ToString();
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.WindowStyle = ProcessWindowStyle.Hidden;
                    psi.WorkingDirectory = dir;
                    Process.Start(psi);
                    launched = true;
                }
                catch { launched = false; }
            }

            if (!launched && File.Exists(real))
            {
                StringBuilder sb = new StringBuilder();
                foreach (string a in args)
                {
                    if (sb.Length > 0) sb.Append(' ');
                    sb.Append(Quote(a));
                }
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = real;
                psi.Arguments = sb.ToString();
                psi.UseShellExecute = false;
                psi.WorkingDirectory = dir;
                Process.Start(psi);
            }
            return 0;
        }
        catch
        {
            return 0;
        }
    }
}
