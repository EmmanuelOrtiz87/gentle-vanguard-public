// Windows UI Automation binding for the TS lab. No input, clipboard, screenshots or files.
using System;
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.IO;

internal static class MiniMaxReader {
    static int Main() {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        var prompt = Console.ReadLine();
        if (String.IsNullOrEmpty(prompt) || !prompt.StartsWith("Prueba aislada GV-LAB-8.")) return 2;
        var expected = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs", "MiniMax Code", "MiniMax Code.exe");
        AutomationElement window = null;
        foreach (var process in Process.GetProcessesByName("MiniMax Code")) {
            using (process) {
                if (process.MainWindowHandle == IntPtr.Zero || process.MainWindowTitle != "MiniMax Code") continue;
                if (!String.Equals(process.MainModule.FileName, expected, StringComparison.OrdinalIgnoreCase)) continue;
                if (window != null) return 3;
                window = AutomationElement.FromHandle(process.MainWindowHandle);
            }
        }
        if (window == null) return 4;
        var doc = window.FindFirst(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
        if (doc == null) return 5;
        var target = doc.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.NameProperty, prompt));
        if (target.Count != 1) return 6;
        var selected = new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
        bool active = false;
        foreach (AutomationElement el in doc.FindAll(TreeScope.Descendants, selected)) {
            var name = el.Current.Name;
            if (String.IsNullOrEmpty(name)) continue;
            if (name.StartsWith("Prueba aislada GV-LAB-8.")) {
                if (active || name != prompt) return 7;
                active = true;
                Console.WriteLine(prompt);
            }
            if (!active || name.Length > 120) continue;
            if (Regex.IsMatch(name, @"^(Processed \d+s|Used plugin tools 1 times, Read 1 skills, Thought \d+ time\(s\)|Read skill engram-memory|Used Engram / Mem get observation|Nexus [a-f0-9]{16})$"))
                Console.WriteLine(name);
            var model = Regex.Match(name, @"^Select model · ([a-zA-Z0-9._-]{1,64}) · ");
            if (model.Success) Console.WriteLine("model=" + model.Groups[1].Value);
        }
        return active ? 0 : 8;
    }
}
