# Renders the "Prisheta's Closet" monogram-P app icons at every size.
# Run:  powershell -ExecutionPolicy Bypass -File scripts\make-icons.ps1
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$fontPath = Join-Path $PSScriptRoot "tmp\PlayfairDisplay.ttf"
$outDir = Join-Path $root "icons"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# --- palette ----------------------------------------------------------------
$bgTop    = [System.Drawing.Color]::FromArgb(255, 27, 27, 33)
$bgBot    = [System.Drawing.Color]::FromArgb(255, 9, 9, 12)
$goldHi   = [System.Drawing.Color]::FromArgb(255, 246, 232, 186)
$goldMid  = [System.Drawing.Color]::FromArgb(255, 216, 182, 90)
$goldLo   = [System.Drawing.Color]::FromArgb(255, 176, 137, 47)

$pfc = New-Object System.Drawing.Text.PrivateFontCollection
$pfc.AddFontFile($fontPath)
$family = $pfc.Families[0]

function New-RoundRectPath([double]$x, [double]$y, [double]$w, [double]$h, [double]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

function New-DiamondPath([double]$cx, [double]$cy, [double]$s) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $p.AddLine($cx, $cy - $s, $cx + $s, $cy)
    $p.AddLine($cx + $s, $cy, $cx, $cy + $s)
    $p.AddLine($cx, $cy + $s, $cx - $s, $cy)
    $p.CloseFigure()
    return $p
}

# Renders one icon. $rounded -> iOS/Android squircle, $safe -> maskable (bleeds to edge)
function New-Icon([int]$size, [bool]$rounded, [double]$contentScale, [string]$file) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

    $u = $size / 512.0

    # background
    if ($rounded) {
        $pad = 4 * $u
        $r = New-RoundRectPath $pad $pad ($size - 2 * $pad) ($size - 2 * $pad) (112 * $u)
        $g.FillPath((New-Object System.Drawing.Drawing2D.LinearGradientBrush(
            (New-Object System.Drawing.Rectangle(0, 0, $size, $size)), $bgTop, $bgBot, 90)), $r)
        $g.Clip = New-Object System.Drawing.Region($r)
    }
    else {
        $g.FillRectangle((New-Object System.Drawing.Drawing2D.LinearGradientBrush(
            (New-Object System.Drawing.Rectangle(0, 0, $size, $size)), $bgTop, $bgBot, 90)),
            0, 0, $size, $size)
    }

    # gold double ring (only on rounded badge style)
    if ($rounded) {
        $goldPen = New-Object System.Drawing.Pen(
            [System.Drawing.Color]::FromArgb(255, 216, 182, 90), [float](5 * $u))
        $g.DrawPath($goldPen, (New-RoundRectPath (16 * $u) (16 * $u) ($size - 32 * $u) ($size - 32 * $u) (98 * $u)))
        $hair = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(140, 216, 182, 90), [float](1.4 * $u))
        $g.DrawPath($hair, (New-RoundRectPath (30 * $u) (30 * $u) ($size - 60 * $u) ($size - 60 * $u) (86 * $u)))
    }

    # monogram P
    $fontSize = 300 * $u * $contentScale
    $style = [System.Drawing.FontStyle]::Regular
    if ($family.IsStyleAvailable([System.Drawing.FontStyle]::Bold)) {
        $style = [System.Drawing.FontStyle]::Bold
    }
    $font = New-Object System.Drawing.Font($family, $fontSize, $style,
        [System.Drawing.GraphicsUnit]::Pixel)
    $fmt = New-Object System.Drawing.StringFormat
    $fmt.Alignment = [System.Drawing.StringAlignment]::Center
    $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
    $cx = $size / 2.0
    $cy = $size * 0.465
    $textRect = New-Object System.Drawing.RectangleF(0, ($cy - $fontSize * 0.62), $size, $fontSize * 1.24)
    $textBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($textRect, $goldHi, $goldLo, 48)
    $g.DrawString("P", $font, $textBrush, (New-Object System.Drawing.RectangleF(0, 0, $size, $size)), $fmt)

    # diamond ornament below the monogram
    $dSize = 15 * $u * $contentScale
    $dBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.Rectangle(0, 0, $size, $size)), $goldHi, $goldMid, 45)
    $g.FillPath($dBrush, (New-DiamondPath $cx ($size * 0.775) $dSize))
    $hairPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(200, 216, 182, 90), [float](1.6 * $u))
    $lineY = $size * 0.775
    $g.DrawLine($hairPen, ($cx - 62 * $u * $contentScale), $lineY, ($cx - 24 * $u * $contentScale), $lineY)
    $g.DrawLine($hairPen, ($cx + 24 * $u * $contentScale), $lineY, ($cx + 62 * $u * $contentScale), $lineY)

    $g.Clip = (New-Object System.Drawing.Region((New-Object System.Drawing.Rectangle(0, 0, $size, $size))))
    $g.Dispose()

    $path = Join-Path $outDir $file
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Host "icons/$file ($size px)"
}

New-Icon 512 $true  1.0  "icon-512.png"
New-Icon 192 $true  1.0  "icon-192.png"
New-Icon 512 $false 0.62 "icon-maskable-512.png"
New-Icon 180 $false 0.68 "apple-touch-icon.png"
New-Icon 48  $true  1.0  "icon-48.png"
New-Icon 32  $true  0.95 "favicon-32.png"
Write-Host "done."
