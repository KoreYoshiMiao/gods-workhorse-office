using System;
using System.Threading;
using System.Windows.Forms;

namespace AgentHubShell
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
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
