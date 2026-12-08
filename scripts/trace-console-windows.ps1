param([ValidateRange(1,60)][int]$Seconds=55)
$ErrorActionPreference='Stop'
Add-Type @'
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public class ConsoleWindowEvent {
 public DateTime At; public uint Pid; public string Event; public string Class; public string Title; public string Process; public bool Visible;
}
public static class ConsoleWindowTrace {
 delegate void Callback(IntPtr hook,uint evt,IntPtr hwnd,int obj,int child,uint thread,uint time);
 delegate bool EnumCallback(IntPtr hwnd,IntPtr param);
 static Callback callback=OnEvent;
 static IntPtr showHook, nameHook, foregroundHook;
 static ConcurrentQueue<ConsoleWindowEvent> queue=new ConcurrentQueue<ConsoleWindowEvent>();
 [StructLayout(LayoutKind.Sequential)] struct POINT {public int x,y;}
 [StructLayout(LayoutKind.Sequential)] struct MSG {public IntPtr hwnd;public uint message;public UIntPtr wParam;public IntPtr lParam;public uint time;public POINT pt;public uint extra;}
 [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min,uint max,IntPtr module,Callback proc,uint pid,uint tid,uint flags);
 [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
 [DllImport("user32.dll")] static extern bool PeekMessage(out MSG msg,IntPtr hwnd,uint min,uint max,uint remove);
 [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
 [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG msg);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback proc,IntPtr param);
 [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int size);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd,StringBuilder text,int size);
 static void OnEvent(IntPtr hook,uint evt,IntPtr hwnd,int obj,int child,uint thread,uint time) {
  if(hwnd==IntPtr.Zero||obj!=0||child!=0||GetAncestor(hwnd,2)!=hwnd)return;
  Capture(hwnd,evt==3?"foreground":evt==0x8002?"show":evt==0x8003?"hide":"name");
 }
 static void Capture(IntPtr hwnd,string evt) {
  uint pid;GetWindowThreadProcessId(hwnd,out pid);
  if(pid==(uint)Process.GetCurrentProcess().Id)return;
  var cls=new StringBuilder(256);var title=new StringBuilder(2048);
  GetClassName(hwnd,cls,cls.Capacity);GetWindowText(hwnd,title,title.Capacity);
  string name="";try{name=Process.GetProcessById((int)pid).ProcessName;}catch{}
  if(!name.Equals("conhost",StringComparison.OrdinalIgnoreCase)&&!name.Equals("OpenConsole",StringComparison.OrdinalIgnoreCase)&&!name.Equals("WindowsTerminal",StringComparison.OrdinalIgnoreCase)&&!cls.ToString().Contains("ConsoleWindow")&&!title.ToString().Contains("PowerShell"))return;
  queue.Enqueue(new ConsoleWindowEvent{At=DateTime.UtcNow,Pid=pid,Event=evt,Class=cls.ToString(),Title=title.ToString(),Process=name,Visible=IsWindowVisible(hwnd)});
 }
 public static void Start() {
  showHook=SetWinEventHook(0x8002,0x8003,IntPtr.Zero,callback,0,0,2);
  nameHook=SetWinEventHook(0x800C,0x800C,IntPtr.Zero,callback,0,0,2);
  foregroundHook=SetWinEventHook(3,3,IntPtr.Zero,callback,0,0,2);
  if(showHook==IntPtr.Zero||nameHook==IntPtr.Zero||foregroundHook==IntPtr.Zero)throw new Exception("Window event hook unavailable");
  EnumWindows((hwnd,param)=>{if(IsWindowVisible(hwnd))Capture(hwnd,"baseline");return true;},IntPtr.Zero);
 }
 public static ConsoleWindowEvent[] Drain() {MSG msg;while(PeekMessage(out msg,IntPtr.Zero,0,0,1)){TranslateMessage(ref msg);DispatchMessage(ref msg);}var result=new System.Collections.Generic.List<ConsoleWindowEvent>();ConsoleWindowEvent item;while(queue.TryDequeue(out item))result.Add(item);return result.ToArray();}
 public static void Stop(){if(showHook!=IntPtr.Zero)UnhookWinEvent(showHook);if(nameHook!=IntPtr.Zero)UnhookWinEvent(nameHook);if(foregroundHook!=IntPtr.Zero)UnhookWinEvent(foregroundHook);}
}
'@
$root=Split-Path $PSScriptRoot
$output=Join-Path $root ('evidence\console-window-trace-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.json')
$baseline=@(Get-CimInstance Win32_Process|Select-Object ProcessId,ParentProcessId,Name,CreationDate,CommandLine)
$events=@();$newProcesses=@();$known=@{};foreach($p in $baseline){$known[[string]$p.ProcessId]=$true}
$timer=[Diagnostics.Stopwatch]::StartNew();$nextSnapshot=0
try{
 [ConsoleWindowTrace]::Start()
 while($timer.Elapsed.TotalSeconds -lt $Seconds){
  foreach($evt in [ConsoleWindowTrace]::Drain()){
   $proc=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$evt.Pid) -ErrorAction SilentlyContinue
   $parent=if($proc){Get-CimInstance Win32_Process -Filter ('ProcessId = '+$proc.ParentProcessId) -ErrorAction SilentlyContinue}
   $row=[pscustomobject]@{At=$evt.At;Pid=$evt.Pid;Event=$evt.Event;Class=$evt.Class;Title=$evt.Title;Process=$evt.Process;Visible=$evt.Visible;Command=$proc.CommandLine;Parent=$proc.ParentProcessId;ParentCommand=$parent.CommandLine}
   $events+=$row;$row|ConvertTo-Json -Compress
  }
  if($timer.ElapsedMilliseconds -ge $nextSnapshot){
   $current=Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe' OR Name='conhost.exe' OR Name='OpenConsole.exe' OR Name='WindowsTerminal.exe' OR Name='wscript.exe'"
   foreach($p in $current){if(-not $known.ContainsKey([string]$p.ProcessId)){$known[[string]$p.ProcessId]=$true;$newProcesses+=$p|Select-Object ProcessId,ParentProcessId,Name,CreationDate,CommandLine}}
   $nextSnapshot=$timer.ElapsedMilliseconds+150
  }
  Start-Sleep -Milliseconds 15
 }
}finally{[ConsoleWindowTrace]::Stop();[ordered]@{At=[datetime]::UtcNow.ToString('o');Seconds=$Seconds;Events=$events;NewProcesses=$newProcesses;Baseline=$baseline}|ConvertTo-Json -Depth 4|Set-Content -LiteralPath $output -Encoding utf8}
[pscustomobject]@{Evidence=$output;WindowEvents=$events.Count;NewProcesses=$newProcesses}|ConvertTo-Json -Depth 3
