# Draws the FillUp padlock icons with System.Drawing (Windows PowerShell 5.1+).
#   powershell -ExecutionPolicy Bypass -File scripts/make-icons.ps1
# The 128px icon follows the Chrome Web Store guideline: 96x96 artwork with 16px transparent padding.
param([string]$OutDir = (Join-Path $PSScriptRoot '..\icons'))
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $OutDir | Out-Null

function New-RoundedPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $p.AddArc($x, $y, $r * 2, $r * 2, 180, 90)
  $p.AddArc($x + $w - $r * 2, $y, $r * 2, $r * 2, 270, 90)
  $p.AddArc($x + $w - $r * 2, $y + $h - $r * 2, $r * 2, $r * 2, 0, 90)
  $p.AddArc($x, $y + $h - $r * 2, $r * 2, $r * 2, 90, 90)
  $p.CloseFigure()
  return $p
}

function Draw-Icon([int]$canvas, [int]$pad, [string]$file) {
  $bmp = New-Object System.Drawing.Bitmap $canvas, $canvas
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $size = [single]($canvas - 2 * $pad)
  $o = [single]$pad

  $bg = New-RoundedPath $o $o ($size - 1) ($size - 1) ([single]($size * 0.22))
  $rect = New-Object System.Drawing.RectangleF $o, $o, $size, $size
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(99, 102, 241)), ([System.Drawing.Color]::FromArgb(139, 92, 246)), 45
  $g.FillPath($grad, $bg)

  $white = [System.Drawing.Color]::White
  $pen = New-Object System.Drawing.Pen $white, ([single][Math]::Max(1.5, $size * 0.09))
  $sx = $o + $size * 0.32; $sw = $size * 0.36; $sy = $o + $size * 0.18; $sh = $size * 0.40
  $g.DrawArc($pen, [single]$sx, [single]$sy, [single]$sw, [single]$sh, 180, 180)
  $g.DrawLine($pen, [single]$sx, [single]($sy + $sh / 2), [single]$sx, [single]($o + $size * 0.46))
  $g.DrawLine($pen, [single]($sx + $sw), [single]($sy + $sh / 2), [single]($sx + $sw), [single]($o + $size * 0.46))

  $bx = $o + $size * 0.24; $by = $o + $size * 0.44; $bw = $size * 0.52; $bh = $size * 0.38
  $body = New-RoundedPath ([single]$bx) ([single]$by) ([single]$bw) ([single]$bh) ([single]($size * 0.07))
  $g.FillPath((New-Object System.Drawing.SolidBrush $white), $body)

  if ($size -ge 32) {
    $hole = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(99, 102, 241))
    $kr = $size * 0.06; $cx = $o + $size / 2
    $g.FillEllipse($hole, [single]($cx - $kr), [single]($by + $bh * 0.28), [single]($kr * 2), [single]($kr * 2))
    $g.FillRectangle($hole, [single]($cx - $kr * 0.45), [single]($by + $bh * 0.28 + $kr), [single]($kr * 0.9), [single]($bh * 0.32))
  }
  $g.Dispose()
  $bmp.Save((Join-Path $OutDir $file), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

Draw-Icon 16 0 'icon16.png'
Draw-Icon 32 0 'icon32.png'
Draw-Icon 48 0 'icon48.png'
Draw-Icon 128 16 'icon128.png'
Get-ChildItem $OutDir | Select-Object Name, Length
