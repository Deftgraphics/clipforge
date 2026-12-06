using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Windows.Forms;

// ClipForge launcher â€” finds Node, starts server.js, opens the browser.
// Build: powershell -ExecutionPolicy Bypass -File launcher\build-launcher.ps1
public class ClipForgeLauncher
{
    const int Port = 4311;

    [STAThread]
    public static void Main()
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        string server = Path.Combine(dir, "server.js");
        if (!File.Exists(server))
        {
            MessageBox.Show("server.js was not found next to ClipForge.exe.\n\nKeep the launcher inside the ClipForge folder.",
                "ClipForge", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        if (PortOpen())
        {
            OpenBrowser();
            return;
        }

        string node = FindNode();
        if (node == null)
        {
            var answer = MessageBox.Show(
                "Node.js was not found.\n\n" +
                "ClipForge needs Node.js to run. Install the LTS build from nodejs.org " +
                "(one time), then double-click ClipForge again.\n\n" +
                "Open the download page now?",
                "ClipForge", MessageBoxButtons.YesNo, MessageBoxIcon.Error);
            if (answer == DialogResult.Yes)
            {
                try { Process.Start(new ProcessStartInfo("https://nodejs.org/en/download") { UseShellExecute = true }); }
                catch { }
            }
            return;
        }

        var psi = new ProcessStartInfo();
        psi.FileName = node;
        psi.Arguments = "\"" + server + "\" --open";
        psi.WorkingDirectory = dir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WindowStyle = ProcessWindowStyle.Hidden;

        try
        {
            Process.Start(psi);
        }
        catch (Exception ex)
        {
            MessageBox.Show("Could not start ClipForge:\n\n" + ex.Message, "ClipForge",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        // Wait for the server, then open the browser as a fallback.
        for (int i = 0; i < 40; i++)
        {
            System.Threading.Thread.Sleep(250);
            if (PortOpen()) { OpenBrowser(); return; }
        }

        MessageBox.Show("ClipForge is starting but the local port did not answer in 10 seconds.\n\n" +
            "Open http://localhost:" + Port + " manually, or run Start ClipForge.bat to see the console log.",
            "ClipForge", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    static bool PortOpen()
    {
        try
        {
            using (var c = new TcpClient())
            {
                var ar = c.BeginConnect("127.0.0.1", Port, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(300)) return false;
                c.EndConnect(ar);
                return true;
            }
        }
        catch { return false; }
    }

    static void OpenBrowser()
    {
        try { Process.Start(new ProcessStartInfo("http://localhost:" + Port) { UseShellExecute = true }); }
        catch { }
    }

    static string FindNode()
    {
        // 0. Node bundled next to the app (portable SSD)
        try
        {
            string localNode = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tools", "node", "node.exe");
            if (File.Exists(localNode)) return localNode;
        }
        catch { }

        // 1. Anything on the user's PATH
        string path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string p in path.Split(';'))
        {
            if (string.IsNullOrWhiteSpace(p)) continue;
            try
            {
                string exe = Path.Combine(p.Trim().Trim('"'), "node.exe");
                if (File.Exists(exe)) return exe;
            }
            catch { }
        }

        // 2. Standard install locations, then bundled runtimes
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        string user = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

        var candidates = new List<string>();
        candidates.Add(Path.Combine(pf, "nodejs", "node.exe"));
        candidates.Add(Path.Combine(pf86, "nodejs", "node.exe"));
        candidates.Add(Path.Combine(local, "Programs", "nodejs", "node.exe"));
        candidates.Add(Path.Combine(roaming, "nvm", "nodejs", "node.exe"));
        candidates.Add(Path.Combine(pf, "AutoClaw", "resources", "node", "node.exe"));
        candidates.Add(Path.Combine(local, "Programs", "AutoClaw", "resources", "node", "node.exe"));
        candidates.Add(Path.Combine(user, "AppData", "Local", "Programs", "AutoClaw", "resources", "node", "node.exe"));
        candidates.Add(Path.Combine(pf86, "AutoClaw", "resources", "node", "node.exe"));

        foreach (string c in candidates)
        {
            try { if (File.Exists(c)) return c; }
            catch { }
        }

        return null;
    }
}

