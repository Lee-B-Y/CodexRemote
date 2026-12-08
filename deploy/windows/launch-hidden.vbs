Option Explicit

' A GUI host prevents an interactive scheduled task from creating a visible
' console before PowerShell can apply -WindowStyle Hidden. Wait for PowerShell
' so Task Scheduler still owns the complete lifetime and receives its exit code.
Dim role, shell, files, launcher, powershell, command, result
If WScript.Arguments.Count <> 1 Then WScript.Quit 64
role = LCase(WScript.Arguments(0))
If role <> "bridge" And role <> "tunnel" And role <> "appserver" And role <> "maintenance" Then WScript.Quit 64

Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
launcher = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "launch.ps1")
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
command = Quote(powershell) & " -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File " & Quote(launcher) & " -Role " & role
If role = "maintenance" Then
  launcher = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "maintenance-launch.ps1")
  command = Quote(powershell) & " -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File " & Quote(launcher)
End If
' A stopped Task Scheduler host can leave its retrying PowerShell alive.
' Check before creating a console process, even if that old host has disappeared.
On Error Resume Next
Dim running
running = LauncherRunning(command, powershell)
If Err.Number <> 0 Then WScript.Quit 70
On Error GoTo 0
If running Then WScript.Quit 0
On Error Resume Next
result = shell.Run(command, 0, True)
If Err.Number <> 0 Then WScript.Quit 1
On Error GoTo 0
WScript.Quit result

Function Quote(value)
  Quote = Chr(34) & value & Chr(34)
End Function

Function LauncherRunning(expected, executable)
  Dim service, processes, process
  LauncherRunning = False
  Set service = GetObject("winmgmts:\\.\root\cimv2")
  Set processes = service.ExecQuery("SELECT ExecutablePath, CommandLine FROM Win32_Process WHERE Name='powershell.exe'")
  For Each process In processes
    If Not IsNull(process.ExecutablePath) And Not IsNull(process.CommandLine) Then
      If LCase(process.ExecutablePath) = LCase(executable) Then
        If Normalize(process.CommandLine) = Normalize(expected) Then
          LauncherRunning = True
          Exit Function
        End If
      End If
    End If
  Next
End Function

Function Normalize(value)
  Dim expression
  Set expression = New RegExp
  expression.Pattern = "\s+"
  expression.Global = True
  Normalize = LCase(Trim(expression.Replace(value, " ")))
End Function
