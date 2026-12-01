const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const logFile = path.join(__dirname, 'debug.log');
function log(msg) {
  fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`);
}

class BrightnessController {
  constructor() {
    this.ps = null;
    this.monitors = [];
    this.throttleTimer = null;
    this.targetValue = null;
    this.pendingResolvers = [];
    this.buffer = '';
  }

  async init() {
    log('Iniciando BrightnessController...');
    this.ps = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-Command', '-'
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    this.ps.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (this.pendingResolvers.length > 0) {
          const resolve = this.pendingResolvers.shift();
          resolve(trimmed);
        }
      }
    });

    this.ps.stderr.on('data', (data) => {
      const err = data.toString('utf8').trim();
      if (err) log(`PS STDERR: ${err}`);
    });

    await this.refreshMonitors();
  }

  _sendRaw(cmd) {
    return new Promise((resolve) => {
      this.pendingResolvers.push(resolve);
      this.ps.stdin.write(cmd + '\n');
    });
  }

  async refreshMonitors() {
    const raw = await this._sendRaw(
      '$b = (Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1).CurrentBrightness; if ($null -eq $b) { Write-Output "ERR" } else { Write-Output $b }'
    );
    const val = parseInt(raw, 10);
    if (!isNaN(val)) {
      this.monitors = [{ id: 'primary_wmi', brightness: val }];
      log(`Brilho atual lido: ${val}%`);
    } else {
      log(`Falha ao ler WMI (raw="${raw}"). Assumindo fallback 50%.`);
      this.monitors = [{ id: 'primary_wmi', brightness: 50 }];
    }
    return this.monitors;
  }

  getMonitors() {
    return this.monitors;
  }

  setBrightness(percentage) {
    if (this.monitors.length === 0) {
      this.monitors = [{ id: 'primary_wmi', brightness: 50 }];
    }
    const clamped = Math.max(0, Math.min(100, Math.round(percentage)));
    this.monitors[0].brightness = clamped;
    this.targetValue = clamped;

    if (!this.throttleTimer) {
      this.throttleTimer = setTimeout(async () => {
        this.throttleTimer = null;
        const finalVal = this.targetValue;
        const cmd = `$m = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue | Select-Object -First 1; if ($m) { Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = 1; Brightness = [byte]${finalVal} } | Out-Null; Write-Output "OK_${finalVal}" } else { Write-Output "NO_METHOD" }`;
        const res = await this._sendRaw(cmd);
        log(`SetBrightness(${finalVal}) -> ${res}`);
      }, 40);
    }

    return clamped;
  }

  stepBrightness(delta) {
    if (this.monitors.length === 0) {
      this.monitors = [{ id: 'primary_wmi', brightness: 50 }];
    }
    const next = Math.max(0, Math.min(100, this.monitors[0].brightness + delta));
    return this.setBrightness(next);
  }

  dispose() {
    if (this.ps) {
      this.ps.kill();
      this.ps = null;
    }
  }
}

module.exports = BrightnessController;
