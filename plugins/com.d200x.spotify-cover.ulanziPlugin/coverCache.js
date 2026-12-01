const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const CACHE_DIR = path.join(__dirname, 'cache');
const MAX_CACHED_FILES = 10;

class CoverCache {
  constructor() {
    this.ps = null;
    this.queue = [];
    this.currentJob = null;
    this.stdoutBuffer = '';
    this.timerToggle = 0;
    this.deviceToggle = 0;

    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
  }

  /**
   * Starts a persistent PowerShell process with System.Drawing loaded
   * to convert album covers into 196x196 PNGs (normal and paused overlay).
   */
  _ensureWorker() {
    if (this.ps && !this.ps.killed) return;

    const psScript = `
Add-Type -AssemblyName System.Drawing
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $p1 = $line.IndexOf('|')
    $p2 = if ($p1 -ge 0) { $line.IndexOf('|', $p1 + 1) } else { -1 }
    if ($p1 -lt 1 -or $p2 -le $p1) {
        [Console]::Out.WriteLine("ERR|invalid_args")
        continue
    }
    $outRel = $line.Substring(0, $p1)
    $mode = $line.Substring($p1 + 1, $p2 - $p1 - 1)
    $b64 = $line.Substring($p2 + 1)
    try {
        if ($mode -eq "timer") {
            $json = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
            $payload = $json | ConvertFrom-Json
            $bmp = New-Object System.Drawing.Bitmap 196, 196
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
            $g.Clear([System.Drawing.Color]::FromArgb(255, 18, 18, 18))

            $sf = New-Object System.Drawing.StringFormat
            $sf.Alignment = [System.Drawing.StringAlignment]::Center
            $sf.LineAlignment = [System.Drawing.StringAlignment]::Center

            $titleFont = New-Object System.Drawing.Font("Segoe UI", 16, [System.Drawing.FontStyle]::Bold)
            $elapsedFont = New-Object System.Drawing.Font("Segoe UI", 26, [System.Drawing.FontStyle]::Bold)
            $totalFont = New-Object System.Drawing.Font("Segoe UI", 20, [System.Drawing.FontStyle]::Regular)

            $greenBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 29, 185, 84))
            $whiteBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
            $grayBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 165, 170, 180))
            $divPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(170, 29, 185, 84)), 3

            $rectTitle = New-Object System.Drawing.RectangleF(8, 14, 180, 44)
            $g.DrawString([string]$payload.title, $titleFont, $greenBrush, $rectTitle, $sf)
            $g.DrawLine($divPen, 24, 66, 172, 66)

            $rectElapsed = New-Object System.Drawing.RectangleF(8, 76, 180, 52)
            $g.DrawString([string]$payload.elapsed, $elapsedFont, $whiteBrush, $rectElapsed, $sf)

            $rectTotal = New-Object System.Drawing.RectangleF(8, 130, 180, 44)
            $g.DrawString([string]$payload.total, $totalFont, $grayBrush, $rectTotal, $sf)

            $outFull = Join-Path (Get-Location).Path $outRel
            $bmp.Save($outFull, [System.Drawing.Imaging.ImageFormat]::Png)

            $titleFont.Dispose(); $elapsedFont.Dispose(); $totalFont.Dispose()
            $greenBrush.Dispose(); $whiteBrush.Dispose(); $grayBrush.Dispose(); $divPen.Dispose(); $sf.Dispose()
            $g.Dispose(); $bmp.Dispose()
            [Console]::Out.WriteLine("OK")
            continue
        }

        if ($mode -eq "device") {
            $json = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
            $payload = $json | ConvertFrom-Json
            $bmp = New-Object System.Drawing.Bitmap 196, 196
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
            $g.Clear([System.Drawing.Color]::FromArgb(255, 18, 18, 18))

            $hasDev = [bool]$payload.active
            $accentCol = if ($hasDev) { [System.Drawing.Color]::FromArgb(255, 29, 185, 84) } else { [System.Drawing.Color]::FromArgb(255, 130, 135, 145) }
            $pen = New-Object System.Drawing.Pen $accentCol, 7
            $brush = New-Object System.Drawing.SolidBrush $accentCol
            $dtype = ([string]$payload.type).ToLower()

            if ($dtype -eq "smartphone" -or $dtype -eq "tablet") {
                $g.DrawRectangle($pen, 72, 22, 52, 82)
                $g.FillEllipse($brush, 94, 92, 8, 8)
            } elseif ($dtype -eq "speaker" -or $dtype -eq "castaudio" -or $dtype -eq "avr") {
                $g.DrawEllipse($pen, 62, 24, 72, 72)
                $g.FillEllipse($brush, 86, 48, 24, 24)
            } elseif ($dtype -eq "tv" -or $dtype -eq "castvideo" -or $dtype -eq "gameconsole") {
                $g.DrawRectangle($pen, 42, 28, 112, 62)
                $g.DrawLine($pen, 72, 102, 124, 102)
            } else {
                # Computer / default
                $g.DrawRectangle($pen, 48, 24, 100, 62)
                $g.DrawLine($pen, 82, 86, 76, 102)
                $g.DrawLine($pen, 114, 86, 120, 102)
                $g.DrawLine($pen, 66, 102, 130, 102)
            }

            $sf = New-Object System.Drawing.StringFormat
            $sf.Alignment = [System.Drawing.StringAlignment]::Center
            $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
            $sf.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter

            $nameFont = New-Object System.Drawing.Font("Segoe UI", 16, [System.Drawing.FontStyle]::Bold)
            $subFont = New-Object System.Drawing.Font("Segoe UI", 12, [System.Drawing.FontStyle]::Regular)
            $whiteBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
            $grayBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 165, 170, 180))

            $g.DrawString([string]$payload.name, $nameFont, $whiteBrush, (New-Object System.Drawing.RectangleF(10, 114, 176, 38)), $sf)
            $g.DrawString([string]$payload.sub, $subFont, $grayBrush, (New-Object System.Drawing.RectangleF(10, 152, 176, 28)), $sf)

            $outFull = Join-Path (Get-Location).Path $outRel
            $bmp.Save($outFull, [System.Drawing.Imaging.ImageFormat]::Png)

            $pen.Dispose(); $brush.Dispose(); $sf.Dispose()
            $nameFont.Dispose(); $subFont.Dispose(); $whiteBrush.Dispose(); $grayBrush.Dispose()
            $g.Dispose(); $bmp.Dispose()
            [Console]::Out.WriteLine("OK")
            continue
        }

        $bytes = [Convert]::FromBase64String($b64)
        $ms = New-Object System.IO.MemoryStream(,$bytes)
        $src = [System.Drawing.Image]::FromStream($ms)
        $bmp = New-Object System.Drawing.Bitmap 196, 196
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.DrawImage($src, 0, 0, 196, 196)

        if ($mode -eq "paused") {
            $dimBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(135, 0, 0, 0))
            $g.FillRectangle($dimBrush, 0, 0, 196, 196)
            $dimBrush.Dispose()

            $barBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(245, 255, 255, 255))
            $g.FillRectangle($barBrush, 68, 60, 20, 76)
            $g.FillRectangle($barBrush, 108, 60, 20, 76)
            $barBrush.Dispose()
        } elseif ($mode -eq "next") {
            $badgeBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(210, 14, 14, 14))
            $g.FillRectangle($badgeBrush, 114, 10, 72, 28)
            $badgeBrush.Dispose()

            $sf = New-Object System.Drawing.StringFormat
            $sf.Alignment = [System.Drawing.StringAlignment]::Center
            $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
            $nextFont = New-Object System.Drawing.Font("Segoe UI", 12, [System.Drawing.FontStyle]::Bold)
            $greenBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 29, 185, 84))
            $g.DrawString("NEXT", $nextFont, $greenBrush, (New-Object System.Drawing.RectangleF(114, 10, 72, 28)), $sf)
            $nextFont.Dispose(); $greenBrush.Dispose(); $sf.Dispose()
        }

        $outFull = Join-Path (Get-Location).Path $outRel
        $bmp.Save($outFull, [System.Drawing.Imaging.ImageFormat]::Png)
        $g.Dispose()
        $bmp.Dispose()
        $src.Dispose()
        $ms.Dispose()
        [Console]::Out.WriteLine("OK")
    } catch {
        [Console]::Out.WriteLine("ERR|" + $_.Exception.Message)
    }
}
`;

    this.ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { cwd: __dirname, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );

    this.ps.stdout.on('data', (chunk) => {
      this.stdoutBuffer += chunk.toString('utf8');
      let nlIndex;
      while ((nlIndex = this.stdoutBuffer.indexOf('\n')) !== -1) {
        const line = this.stdoutBuffer.slice(0, nlIndex).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(nlIndex + 1);
        if (this.currentJob) {
          const job = this.currentJob;
          this.currentJob = null;
          if (job.timer) clearTimeout(job.timer);
          if (line === 'OK') {
            job.resolve();
          } else {
            job.reject(new Error(line || 'PNG conversion failed'));
          }
          this._processNext();
        }
      }
    });

    this.ps.on('exit', () => {
      this.ps = null;
      if (this.currentJob) {
        if (this.currentJob.timer) clearTimeout(this.currentJob.timer);
        this.currentJob.reject(new Error('PowerShell worker exited'));
        this.currentJob = null;
      }
      this._processNext();
    });
  }

  _convertToPng(outRel, mode, base64Data) {
    return new Promise((resolve, reject) => {
      this.queue.push({ outRel, mode, base64Data, resolve, reject });
      this._processNext();
    });
  }

  _processNext() {
    if (this.currentJob || this.queue.length === 0) return;
    this._ensureWorker();
    const job = this.queue.shift();
    job.timer = setTimeout(() => {
      if (this.currentJob === job) {
        this.currentJob = null;
        if (this.ps && !this.ps.killed) {
          try {
            this.ps.kill();
          } catch {}
          this.ps = null;
        }
        job.reject(new Error('PowerShell worker timeout'));
        this._processNext();
      }
    }, 5000);
    this.currentJob = job;
    this.ps.stdin.write(
      `${job.outRel}|${job.mode}|${job.base64Data}\n`
    );
  }

  _cleanupOldFiles(keepFileName) {
    try {
      const files = fs
        .readdirSync(CACHE_DIR)
        .filter((f) => f.startsWith('cover_') && f.endsWith('.png') && f !== keepFileName)
        .map((f) => ({
          name: f,
          mtime: fs.statSync(path.join(CACHE_DIR, f)).mtimeMs
        }))
        .sort((a, b) => b.mtime - a.mtime);

      for (const old of files.slice(MAX_CACHED_FILES - 1)) {
        fs.unlinkSync(path.join(CACHE_DIR, old.name));
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  /**
   * Downloads coverUrl and returns a relative path (e.g. "cache/cover_<hash>.png"
   * or "cache/cover_<hash>_paused.png") ready for Ulanzi Studio's cmd: "state" (type: 2).
   */
  async getCoverPngPath(coverUrl, modeOrPaused = false) {
    if (!coverUrl) return null;

    const mode =
      typeof modeOrPaused === 'string'
        ? modeOrPaused
        : modeOrPaused
          ? 'paused'
          : 'normal';

    const hash = crypto.createHash('md5').update(coverUrl).digest('hex').slice(0, 12);
    const suffix = mode === 'normal' ? '' : `_${mode}`;
    const fileName = `cover_${hash}${suffix}.png`;
    const outFile = path.join(CACHE_DIR, fileName);
    const relPath = `cache/${fileName}`;

    if (fs.existsSync(outFile)) {
      return relPath;
    }

    const res = await fetch(coverUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) {
      throw new Error(`Failed to download cover (${res.status})`);
    }

    const buf = Buffer.from(await res.arrayBuffer());
    await this._convertToPng(
      `cache\\${fileName}`,
      mode,
      buf.toString('base64')
    );
    this._cleanupOldFiles(fileName);
    return relPath;
  }

  async renderTimerPng(title, elapsed, total) {
    this.timerToggle = this.timerToggle ? 0 : 1;
    const fileName = `timer_${this.timerToggle}.png`;
    const b64 = Buffer.from(JSON.stringify({ title, elapsed, total }), 'utf8').toString('base64');
    await this._convertToPng(`cache\\${fileName}`, 'timer', b64);
    return `cache/${fileName}`;
  }

  async renderDevicePng(name, type, sub, active = true) {
    this.deviceToggle = this.deviceToggle ? 0 : 1;
    const fileName = `device_${this.deviceToggle}.png`;
    const b64 = Buffer.from(JSON.stringify({ name, type, sub, active }), 'utf8').toString('base64');
    await this._convertToPng(`cache\\${fileName}`, 'device', b64);
    return `cache/${fileName}`;
  }

  dispose() {
    if (this.ps && !this.ps.killed) {
      this.ps.kill();
      this.ps = null;
    }
  }
}

if (require.main === module && process.argv.includes('--test')) {
  const SpotifyClient = require('./spotifyClient');
  const spotify = new SpotifyClient();
  const cache = new CoverCache();

  spotify
    .getPlaybackState()
    .then(async (info) => {
      console.log('Track:', info.trackName, '| Playing:', info.isPlaying);
      if (info.coverUrl) {
        const normalPath = await cache.getCoverPngPath(info.coverUrl, false);
        const pausedPath = await cache.getCoverPngPath(info.coverUrl, true);
        console.log('Normal PNG:', normalPath);
        console.log('Paused PNG:', pausedPath);
      }
      cache.dispose();
      process.exit(0);
    })
    .catch((err) => {
      console.error('Error:', err);
      cache.dispose();
      process.exit(1);
    });
}

module.exports = CoverCache;
