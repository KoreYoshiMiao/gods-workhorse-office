using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace AgentHubShell
{
    internal static class Program
    {
        private const string SingleInstanceMutexName = "Local\\AgentHubShell_SingleInstance";
        private const string WakeMessageName = "AgentHubShell_WakeFromTray";

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint RegisterWindowMessage(string lpString);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        private static void WakeExistingInstance()
        {
            try
            {
                uint message = RegisterWindowMessage(WakeMessageName);
                if (message == 0)
                {
                    return;
                }
                // HWND_BROADCAST (0xFFFF) delivers the registered message to the
                // already running shell window, which restores itself from the tray.
                PostMessage(new IntPtr(0xFFFF), message, IntPtr.Zero, IntPtr.Zero);
            }
            catch
            {
            }
        }

        [STAThread]
        private static void Main()
        {
            bool createdNew;
            using (Mutex instanceMutex = new Mutex(
                true,
                SingleInstanceMutexName,
                out createdNew))
            {
                if (!createdNew)
                {
                    WakeExistingInstance();
                    return;
                }
                RunShell();
            }
        }

        private static void RunShell()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs args)
            {
                MessageBox.Show(
                    "AgentHubShell encountered an unexpected UI error.\r\n\r\n" + args.Exception.Message,
                    "上帝的牛马办公室 — AgentHub Mesh",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            };

            AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs args)
            {
                Exception exception = args.ExceptionObject as Exception;
                if (exception != null)
                {
                    try
                    {
                        System.IO.File.AppendAllText(
                            System.IO.Path.Combine(System.IO.Path.GetTempPath(), "AgentHubShell-crash.log"),
                            DateTime.Now.ToString("O") + " " + exception + Environment.NewLine);
                    }
                    catch
                    {
                    }
                }
            };

            using (MainForm form = new MainForm())
            {
                Application.Run(form);
            }
        }
    }
}
