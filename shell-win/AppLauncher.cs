using System;
using System.Diagnostics;
using System.IO;

namespace AgentHubShell
{
    public sealed class LaunchResult
    {
        public readonly bool Success;
        public readonly string Message;

        public LaunchResult(bool success, string message)
        {
            Success = success;
            Message = message;
        }
    }

    internal static class AppLauncher
    {
        public static LaunchResult Launch(string target, string repoRoot)
        {
            return Launch(target, repoRoot, false);
        }

        public static LaunchResult Launch(string target, string repoRoot, bool minimized)
        {
            if (string.Equals(target, "happy", StringComparison.OrdinalIgnoreCase))
            {
                return LaunchHappy(minimized);
            }
            if (string.Equals(target, "muse", StringComparison.OrdinalIgnoreCase))
            {
                return LaunchMuseDesktop();
            }
            if (string.Equals(target, "muse4ai", StringComparison.OrdinalIgnoreCase))
            {
                return LaunchMuse4Ai(minimized);
            }
            if (string.Equals(target, "gemini", StringComparison.OrdinalIgnoreCase))
            {
                return LaunchGemini(repoRoot, minimized);
            }
            return new LaunchResult(false, "Unknown launch target: " + target);
        }

        private static LaunchResult LaunchHappy(bool minimized)
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string executable = Path.Combine(localAppData, "Programs", "happy-desktop", "Happy.exe");
            if (!File.Exists(executable))
            {
                return new LaunchResult(false, "Happy.exe was not found in the per-user Programs folder.");
            }
            return StartProcess(executable, string.Empty, Path.GetDirectoryName(executable), "Launching Happy.", minimized);
        }

        private static LaunchResult LaunchMuseDesktop()
        {
            const string appUri = @"shell:AppsFolder\Facebook.Muse_8xx8rvfyw5nnt!App";
            try
            {
                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = "explorer.exe";
                startInfo.Arguments = appUri;
                startInfo.UseShellExecute = false;
                startInfo.CreateNoWindow = true;
                startInfo.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(startInfo);
                return new LaunchResult(true, "Launching Meta Muse Desktop.");
            }
            catch (Exception exception)
            {
                return new LaunchResult(false, "Launch failed: " + exception.Message);
            }
        }

        private static LaunchResult LaunchMuse4Ai(bool minimized)
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string museRoot = Path.Combine(localAppData, "Programs", "Muse4AI");
            string bestExecutable = null;
            DateTime bestTimestamp = DateTime.MinValue;

            if (Directory.Exists(museRoot))
            {
                string[] applicationDirectories = Directory.GetDirectories(museRoot, "app-*");
                foreach (string applicationDirectory in applicationDirectories)
                {
                    string candidate = Path.Combine(applicationDirectory, "Muse4AI.exe");
                    if (!File.Exists(candidate))
                    {
                        continue;
                    }
                    DateTime timestamp = Directory.GetLastWriteTimeUtc(applicationDirectory);
                    if (bestExecutable == null || timestamp > bestTimestamp)
                    {
                        bestExecutable = candidate;
                        bestTimestamp = timestamp;
                    }
                }
            }

            if (bestExecutable == null)
            {
                string directExecutable = Path.Combine(museRoot, "Muse4AI.exe");
                if (File.Exists(directExecutable))
                {
                    bestExecutable = directExecutable;
                }
            }

            if (bestExecutable == null)
            {
                return new LaunchResult(false, "Muse4AI.exe was not found in the per-user Programs folder.");
            }
            return StartProcess(bestExecutable, string.Empty, Path.GetDirectoryName(bestExecutable), "Launching Muse4AI.", minimized);
        }

        internal static bool IsGeminiChromeMode()
        {
            string mode = Environment.GetEnvironmentVariable("AGENTHUB_GEMINI_MODE");
            return string.Equals(mode, "chrome", StringComparison.OrdinalIgnoreCase);
        }

        private static string FindGeminiDesktopExecutable()
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string geminiRoot = Path.Combine(localAppData, "Google", "Gemini");
            string bestExecutable = null;
            DateTime bestTimestamp = DateTime.MinValue;

            if (Directory.Exists(geminiRoot))
            {
                string[] applicationDirectories = Directory.GetDirectories(geminiRoot, "app-*");
                foreach (string applicationDirectory in applicationDirectories)
                {
                    string candidate = Path.Combine(applicationDirectory, "Gemini.exe");
                    if (!File.Exists(candidate))
                    {
                        continue;
                    }
                    DateTime timestamp = Directory.GetLastWriteTimeUtc(applicationDirectory);
                    if (bestExecutable == null || timestamp > bestTimestamp)
                    {
                        bestExecutable = candidate;
                        bestTimestamp = timestamp;
                    }
                }
            }

            if (bestExecutable == null)
            {
                string directExecutable = Path.Combine(geminiRoot, "Gemini.exe");
                if (File.Exists(directExecutable))
                {
                    bestExecutable = directExecutable;
                }
            }

            return bestExecutable;
        }

        private static LaunchResult LaunchGeminiDesktop(string executable, bool minimized)
        {
            // Do NOT pass --hide during prewarm: Gemini Desktop leaves its main
            // window hidden (IsWindowVisible=false) and never activates the UIA
            // renderer tree, breaking @哈基米 dispatch. WindowDocker handles parking.
            string arguments = "--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows";
            return StartProcess(
                executable,
                arguments,
                Path.GetDirectoryName(executable),
                "Launching the Gemini desktop app.",
                minimized);
        }

        private static LaunchResult LaunchGemini(string repoRoot, bool minimized)
        {
            if (!IsGeminiChromeMode())
            {
                string desktopExecutable = FindGeminiDesktopExecutable();
                if (desktopExecutable != null)
                {
                    return LaunchGeminiDesktop(desktopExecutable, minimized);
                }
            }

            string chromeExecutable = FindChromeExecutable();
            if (chromeExecutable == null)
            {
                return new LaunchResult(false, "chrome.exe was not found in the standard install locations.");
            }

            string isolated = Environment.GetEnvironmentVariable("AGENTHUB_GEMINI_ISOLATED");
            if (string.Equals(isolated, "1", StringComparison.OrdinalIgnoreCase)
                || string.Equals(isolated, "true", StringComparison.OrdinalIgnoreCase))
            {
                string profileDirectory = Path.Combine(repoRoot, "profiles", "chrome-gemini");
                try
                {
                    Directory.CreateDirectory(profileDirectory);
                }
                catch (Exception exception)
                {
                    return new LaunchResult(false, "Could not create the Gemini Chrome profile: " + exception.Message);
                }

                string isolatedArgs = "--user-data-dir=" + QuoteArgument(profileDirectory)
                    + " --app=https://gemini.google.com/app"
                    + " --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding"
                    + " --no-first-run --no-default-browser-check";
                return StartProcess(
                    chromeExecutable,
                    isolatedArgs,
                    Path.GetDirectoryName(chromeExecutable),
                    "Launching isolated Gemini window.",
                    minimized);
            }

            string profileArg = string.Empty;
            string customProfile = Environment.GetEnvironmentVariable("AGENTHUB_CHROME_PROFILE");
            if (!string.IsNullOrWhiteSpace(customProfile))
            {
                profileArg = "--profile-directory=" + QuoteArgument(customProfile.Trim()) + " ";
            }

            string arguments = profileArg
                + "--app=https://gemini.google.com/app --new-window "
                + "--disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding";
            return StartProcess(
                chromeExecutable,
                arguments,
                Path.GetDirectoryName(chromeExecutable),
                "Launching Gemini window in your active Chrome profile.",
                minimized);
        }

        private static string FindChromeExecutable()
        {
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates = new string[]
            {
                Path.Combine(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(localAppData, "Google", "Chrome", "Application", "chrome.exe")
            };

            foreach (string candidate in candidates)
            {
                if (File.Exists(candidate))
                {
                    return candidate;
                }
            }
            return null;
        }

        private static LaunchResult StartProcess(
            string executable,
            string arguments,
            string workingDirectory,
            string successMessage,
            bool minimized)
        {
            try
            {
                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = executable;
                startInfo.Arguments = arguments;
                startInfo.WorkingDirectory = workingDirectory;
                startInfo.UseShellExecute = true;
                if (minimized)
                {
                    startInfo.WindowStyle = ProcessWindowStyle.Minimized;
                }
                Process.Start(startInfo);
                return new LaunchResult(true, successMessage);
            }
            catch (Exception exception)
            {
                return new LaunchResult(false, "Launch failed: " + exception.Message);
            }
        }

        private static string QuoteArgument(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }
    }
}
