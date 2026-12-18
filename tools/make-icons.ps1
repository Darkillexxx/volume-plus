# Draws the extension icons into icons/:
#   npm run icons
# or, without npm:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/make-icons.ps1 [-OutDir <folder>]
# -ExecutionPolicy Bypass applies to this one run only. Without it, Windows client machines refuse
# the script under their default execution policy ("running scripts is disabled on this system").
#
# Windows only: it draws with System.Drawing (GDI+), which PowerShell on macOS and Linux does not have.
# The generated PNGs are committed, so this only needs to run when the icon design changes.
# The store images in store/ are rendered separately by tools/store-images/render.mjs
# (see CONTRIBUTING.md#store-images).
#
# Five rising volume bars, green to red, on a dark navy rounded square.
# 128 px follows the Chrome Web Store guideline: 96 px artwork inside 16 px of transparent padding.
# 16 px has its own pixel-aligned layout (four bars) so the bars stay sharp in the toolbar.
param([string]$OutDir = (Join-Path $PSScriptRoot '..\icons'))
$ErrorActionPreference = 'Stop'

# $IsWindows exists only in PowerShell 6+; Windows PowerShell 5.1 (Desktop edition) is always Windows.
if ($PSVersionTable.PSEdition -eq 'Core' -and -not $IsWindows) {
  [Console]::Error.WriteLine('tools/make-icons.ps1 runs on Windows only (it needs System.Drawing). The icons in icons/ are committed; edit them on Windows or in any image editor.')
  exit 1
}
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $OutDir | Out-Null

# size -> transparent padding in px
$sizes = @{ 16 = 0; 32 = 1; 48 = 2; 128 = 16 }

$colors = @('#4cc38a', '#a3d64a', '#f5c542', '#f76b15', '#ef3e4a') | ForEach-Object { [System.Drawing.ColorTranslator]::FromHtml($_) }

# Bars on a 96-unit grid: x, top; all are 10 wide and end at 78.
$bars96 = @(@(15, 62), @(29, 52), @(43, 41), @(57, 29), @(71, 16))
# Bars on the 16 px grid: x, top, color index; 2 px wide, end at 13.
$bars16 = @(@(3, 10, 0), @(6, 8, 2), @(9, 5, 3), @(12, 2, 4))

function New-RoundedRect([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  if ($r -le 0) { $p.AddRectangle((New-Object System.Drawing.RectangleF $x, $y, $w, $h)); return $p }
  $d = 2 * $r
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

foreach ($size in ($sizes.Keys | Sort-Object)) {
  $ss = 8 # supersampling
  $S = $size * $ss
  $pad = $sizes[$size] * $ss
  $A = $S - 2 * $pad # artwork size
  $bmp = New-Object System.Drawing.Bitmap $S, $S
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)

  # background: dark navy gradient
  $bg = New-RoundedRect $pad $pad $A $A ($A * 0.23)
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush `
    (New-Object System.Drawing.PointF $pad, $pad), (New-Object System.Drawing.PointF ($pad + $A), ($pad + $A)), `
    ([System.Drawing.ColorTranslator]::FromHtml('#2a2e5c')), ([System.Drawing.ColorTranslator]::FromHtml('#0e0f22'))
  $g.FillPath($brush, $bg)

  if ($size -eq 16) {
    $u = $S / 16.0
    foreach ($b in $bars16) {
      $bar = New-RoundedRect ($b[0] * $u) ($b[1] * $u) (2 * $u) ((13 - $b[1]) * $u) (0.5 * $u)
      $g.FillPath((New-Object System.Drawing.SolidBrush $colors[$b[2]]), $bar)
    }
  } else {
    $u = $A / 96.0
    for ($i = 0; $i -lt $bars96.Count; $i++) {
      $x = $bars96[$i][0]; $top = $bars96[$i][1]
      $bar = New-RoundedRect ($pad + $x * $u) ($pad + $top * $u) (10 * $u) ((78 - $top) * $u) (3 * $u)
      $g.FillPath((New-Object System.Drawing.SolidBrush $colors[$i]), $bar)
    }
  }

  $out = New-Object System.Drawing.Bitmap $size, $size
  $g2 = [System.Drawing.Graphics]::FromImage($out)
  $g2.InterpolationMode = 'HighQualityBicubic'
  $g2.PixelOffsetMode = 'HighQuality'
  $g2.DrawImage($bmp, 0, 0, $size, $size)
  $out.Save((Join-Path $OutDir "icon-$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g2.Dispose(); $out.Dispose(); $g.Dispose(); $bmp.Dispose()
}
Get-ChildItem $OutDir -Filter 'icon-*.png' | Select-Object Name, Length
