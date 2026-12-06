# Draws the extension icons: powershell -File tools/make-icons.ps1
# A white speaker with an orange "+" on an indigo rounded square.
# 128 px follows the Chrome Web Store guideline: 96 px artwork inside 16 px of transparent padding.
param([string]$OutDir = (Join-Path $PSScriptRoot '..\icons'))
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $OutDir | Out-Null

# size -> transparent padding in px
$sizes = @{ 16 = 0; 32 = 1; 48 = 2; 128 = 16 }

function New-RoundedRect([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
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

  # background: indigo gradient
  $bg = New-RoundedRect $pad $pad $A $A ($A * 0.23)
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush `
    (New-Object System.Drawing.PointF $pad, $pad), (New-Object System.Drawing.PointF ($pad + $A), ($pad + $A)), `
    ([System.Drawing.Color]::FromArgb(255, 72, 92, 240)), ([System.Drawing.Color]::FromArgb(255, 38, 30, 110))
  $g.FillPath($brush, $bg)

  # artwork on a 24-unit grid
  $u = $A / 24.0
  $X = { param($v) [single]($pad + $v * $u) }

  # speaker
  $speaker = New-Object System.Drawing.Drawing2D.GraphicsPath
  $speaker.AddPolygon(@(
      (New-Object System.Drawing.PointF (& $X 3.2), (& $X 9.3)),
      (New-Object System.Drawing.PointF (& $X 6.6), (& $X 9.3)),
      (New-Object System.Drawing.PointF (& $X 11.4), (& $X 5.0)),
      (New-Object System.Drawing.PointF (& $X 11.4), (& $X 19.0)),
      (New-Object System.Drawing.PointF (& $X 6.6), (& $X 14.7)),
      (New-Object System.Drawing.PointF (& $X 3.2), (& $X 14.7))
    ))
  $g.FillPath([System.Drawing.Brushes]::White, $speaker)

  # plus
  $plus = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 255, 150, 60)), ([single](3.0 * $u))
  $plus.StartCap = 'Round'; $plus.EndCap = 'Round'
  $cx = 17.4; $cy = 12.0; $h = 4.2
  $g.DrawLine($plus, (& $X ($cx - $h)), (& $X $cy), (& $X ($cx + $h)), (& $X $cy))
  $g.DrawLine($plus, (& $X $cx), (& $X ($cy - $h)), (& $X $cx), (& $X ($cy + $h)))

  $out = New-Object System.Drawing.Bitmap $size, $size
  $g2 = [System.Drawing.Graphics]::FromImage($out)
  $g2.InterpolationMode = 'HighQualityBicubic'
  $g2.PixelOffsetMode = 'HighQuality'
  $g2.DrawImage($bmp, 0, 0, $size, $size)
  $out.Save((Join-Path $OutDir "icon-$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g2.Dispose(); $out.Dispose(); $g.Dispose(); $bmp.Dispose()
}
Get-ChildItem $OutDir -Filter 'icon-*.png' | Select-Object Name, Length
