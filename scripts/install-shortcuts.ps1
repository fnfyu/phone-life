[CmdletBinding()]
param(
  [switch]$Desktop,
  [switch]$StartMenu,
  [switch]$Remove,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'

if ($Help) {
  Write-Output 'install-shortcuts.ps1 [-Desktop] [-StartMenu] [-Remove]'
  exit 0
}

if (-not $Desktop -and -not $StartMenu) {
  $Desktop = $true
  $StartMenu = $true
}

$root = Split-Path $PSScriptRoot -Parent
$electronExe = Join-Path $root 'node_modules\electron\dist\electron.exe'
$mainScript = Join-Path $root 'electron\main.mjs'
$iconPath = Join-Path $root 'assets\phone-life.ico'
$appUserModelId = 'com.dsh.phone-life'

$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Phone Life.lnk'
$startMenuDir = Join-Path ([Environment]::GetFolderPath('Programs')) 'Phone Life'
$startMenuLink = Join-Path $startMenuDir 'Phone Life.lnk'

if ($Remove) {
  $removed = @()
  if ($Desktop -and (Test-Path -LiteralPath $desktopLink)) {
    Remove-Item -LiteralPath $desktopLink -Force
    $removed += $desktopLink
  }
  if ($StartMenu) {
    if (Test-Path -LiteralPath $startMenuLink) {
      Remove-Item -LiteralPath $startMenuLink -Force
      $removed += $startMenuLink
    }
    if ((Test-Path -LiteralPath $startMenuDir) -and -not (Get-ChildItem -LiteralPath $startMenuDir -Force)) {
      Remove-Item -LiteralPath $startMenuDir -Force
    }
  }
  if ($removed.Count -eq 0) {
    Write-Output '未找到可移除的 Phone Life 快捷方式。'
  } else {
    Write-Output ("已移除快捷方式：`n" + ($removed -join "`n"))
  }
  exit 0
}

if (-not (Test-Path -LiteralPath $electronExe -PathType Leaf)) {
  throw '未找到 Electron 可执行文件，请先在项目目录执行 pnpm install。'
}

$hasAppIdHelper = $false
try {
  if (-not ('PhoneLifeShortcutHelper' -as [type])) {
    Add-Type -IgnoreWarnings -Language CSharp -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class PhoneLifeShortcutHelper
{
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PropertyKey
    {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropVariant
    {
        public ushort vt;
        public ushort wReserved1;
        public ushort wReserved2;
        public ushort wReserved3;
        public IntPtr pwszVal;
    }

    [ComImport]
    [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        uint GetCount(out uint cProps);
        uint GetAt(uint iProp, out PropertyKey pkey);
        uint GetValue(ref PropertyKey key, out PropVariant pv);
        uint SetValue(ref PropertyKey key, ref PropVariant pv);
        uint Commit();
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHGetPropertyStoreFromParsingName(
        string pszPath,
        IntPtr pbc,
        int flags,
        ref Guid riid,
        out IPropertyStore ppv
    );

    public static void SetAppUserModelId(string shortcutPath, string appId)
    {
        Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
        IPropertyStore store;
        SHGetPropertyStoreFromParsingName(shortcutPath, IntPtr.Zero, 2, ref iid, out store);
        try
        {
            PropertyKey key = new PropertyKey
            {
                fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),
                pid = 5
            };
            PropVariant pv = new PropVariant
            {
                vt = 31, // VT_LPWSTR
                pwszVal = Marshal.StringToCoTaskMemUni(appId)
            };
            try
            {
                store.SetValue(ref key, ref pv);
                store.Commit();
            }
            finally
            {
                if (pv.pwszVal != IntPtr.Zero) Marshal.FreeCoTaskMem(pv.pwszVal);
            }
        }
        finally
        {
            Marshal.ReleaseComObject(store);
        }
    }
}
"@
  }
  $hasAppIdHelper = $true
} catch {
  $hasAppIdHelper = $false
}

function New-PhoneLifeShortcut([string]$LinkPath) {
  $parent = Split-Path $LinkPath -Parent
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  $shell = New-Object -ComObject WScript.Shell
  try {
    $shortcut = $shell.CreateShortcut($LinkPath)
    $shortcut.TargetPath = $electronExe
    $shortcut.Arguments = "`"$mainScript`""
    $shortcut.WorkingDirectory = $root
    $shortcut.Description = 'Phone Life · 私人 AI 手机伙伴'
    if (Test-Path -LiteralPath $iconPath -PathType Leaf) {
      $shortcut.IconLocation = "$iconPath,0"
    }
    $shortcut.Save()
  } finally {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
  }
  if ($hasAppIdHelper) {
    try {
      [PhoneLifeShortcutHelper]::SetAppUserModelId($LinkPath, $appUserModelId)
    } catch {
      # AppUserModelId 写入失败不影响快捷方式本身正常启动
    }
  }
}

$created = @()
if ($Desktop) {
  New-PhoneLifeShortcut -LinkPath $desktopLink
  $created += $desktopLink
}
if ($StartMenu) {
  New-PhoneLifeShortcut -LinkPath $startMenuLink
  $created += $startMenuLink
}

Write-Output ("已创建 Phone Life 快捷方式：`n" + ($created -join "`n"))
