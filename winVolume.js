'use strict';

// Windows system (master) volume control via Core Audio, with zero native
// dependencies: a single long-lived PowerShell worker compiles a tiny C#
// CoreAudio helper once, reads volume values from stdin, and watches for
// external volume changes (e.g. keyboard media keys or taskbar slider)
// to push them back to the app in real time.

const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevel, Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevel);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevel, Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevel);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
    int GetMute(out bool pbMute);
    int GetVolumeStepInfo(out uint pnStep, out uint pnStepCount);
    int VolumeStepUp(Guid pguidEventContext);
    int VolumeStepDown(Guid pguidEventContext);
    int QueryHardwareSupport(out uint pdwHardwareSupportMask);
    int GetVolumeRange(out float pflVolumeMindB, out float pflVolumeMaxdB, out float pflVolumeIncrementdB);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    int GetState(out int pdwState);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
    int RegisterEndpointNotificationCallback(IntPtr pClient);
    int UnregisterEndpointNotificationCallback(IntPtr pClient);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumerator { }

public static class DTunesAudio {
    static readonly Guid IID_IAudioEndpointVolume = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
    static IAudioEndpointVolume endpoint;
    static string endpointId = null;
    static float lastVol = -1f;
    static Thread watchThread;
    static volatile bool running = false;
    static readonly object syncRoot = new object();

    static void ReleaseCom(object obj) {
        if (obj != null) {
            try { Marshal.ReleaseComObject(obj); } catch {}
        }
    }

    static void ResetEndpoint() {
        lock (syncRoot) {
            if (endpoint != null) {
                ReleaseCom(endpoint);
                endpoint = null;
            }
            endpointId = null;
        }
    }

    static IAudioEndpointVolume EnsureEndpoint() {
        IMMDeviceEnumerator enumerator = null;
        IMMDevice device = null;
        try {
            enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
            Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 0, out device));
            string curId = null;
            try {
                device.GetId(out curId);
            } catch {}

            lock (syncRoot) {
                if (endpoint != null && curId != null && curId == endpointId) {
                    return endpoint;
                }
                if (endpoint != null) {
                    ReleaseCom(endpoint);
                    endpoint = null;
                    endpointId = null;
                }
                object o;
                Guid iid = IID_IAudioEndpointVolume;
                Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out o));
                endpoint = (IAudioEndpointVolume)o;
                endpointId = curId;
                return endpoint;
            }
        } finally {
            ReleaseCom(device);
            ReleaseCom(enumerator);
        }
    }

    public static void Set(float v) {
        if (v < 0f) v = 0f;
        if (v > 1f) v = 1f;
        lock (syncRoot) {
            lastVol = v;
        }
        IAudioEndpointVolume ep = EnsureEndpoint();
        try {
            Marshal.ThrowExceptionForHR(ep.SetMasterVolumeLevelScalar(v, Guid.Empty));
        } catch {
            ResetEndpoint();
            throw;
        }
    }

    public static float Get() {
        IAudioEndpointVolume ep = EnsureEndpoint();
        float v;
        try {
            Marshal.ThrowExceptionForHR(ep.GetMasterVolumeLevelScalar(out v));
        } catch {
            ResetEndpoint();
            throw;
        }
        return v;
    }

    public static void StartWatcher() {
        if (running) return;
        running = true;
        try {
            float initial = Get();
            lock (syncRoot) { lastVol = initial; }
            Console.WriteLine("VOL " + initial.ToString(System.Globalization.CultureInfo.InvariantCulture));
        } catch {}
        watchThread = new Thread(() => {
            while (running) {
                try {
                    Thread.Sleep(150);
                    IAudioEndpointVolume ep = EnsureEndpoint();
                    float cur;
                    if (ep.GetMasterVolumeLevelScalar(out cur) == 0) {
                        bool changed = false;
                        lock (syncRoot) {
                            if (lastVol < 0f || Math.Abs(cur - lastVol) >= 0.008f) {
                                lastVol = cur;
                                changed = true;
                            }
                        }
                        if (changed) {
                            Console.WriteLine("VOL " + cur.ToString(System.Globalization.CultureInfo.InvariantCulture));
                        }
                    } else {
                        ResetEndpoint();
                    }
                } catch {
                    ResetEndpoint();
                }
            }
        });
        watchThread.IsBackground = true;
        watchThread.Start();
    }

    public static void StopWatcher() {
        running = false;
        ResetEndpoint();
    }
}
'@

if ($?) {
    [DTunesAudio]::StartWatcher()
    [Console]::Out.WriteLine('VOLREADY')
} else {
    [Console]::Out.WriteLine('VOLFAIL')
}
[Console]::Out.Flush()

while (($line = [Console]::In.ReadLine()) -ne $null) {
    $line = $line.Trim()
    if ($line.Length -eq 0) { continue }
    $parts = $line -split '\s+'
    $cmd = $parts[0]
    $reqId = if ($parts.Length -ge 2) { $parts[1] } else { '' }
    if ($cmd -eq 'GET') {
        try {
            $val = [DTunesAudio]::Get().ToString([Globalization.CultureInfo]::InvariantCulture)
            [Console]::Out.WriteLine("GET_OK $reqId $val")
        } catch {
            [Console]::Out.WriteLine("GET_ERR $reqId")
        }
    } elseif ($cmd -eq 'SET' -and $parts.Length -ge 3) {
        try {
            $v = [float]::Parse($parts[2], [Globalization.CultureInfo]::InvariantCulture)
            [DTunesAudio]::Set($v)
            [Console]::Out.WriteLine("SET_OK $reqId")
        } catch {
            [Console]::Out.WriteLine("SET_ERR $reqId")
        }
    } else {
        [Console]::Out.WriteLine("SET_ERR $reqId")
    }
    [Console]::Out.Flush()
}
`;

class WinVolumeManager extends EventEmitter {
  constructor() {
    super();
    this.child = null;
    this.ready = false;
    this.unusable = false;
    this.startFailed = false;
    this.lastSet = null;
    this.lastKnown = null;
    this.stdoutBuf = '';
    this.waiters = [];
    this.pendingGets = new Map();
    this.pendingSets = new Map();
    this.nextReqId = 1;
    this.scriptPath = null;
  }

  isSupported() {
    return process.platform === 'win32';
  }

  _drainWaiters(ok) {
    while (this.waiters.length) {
      const waiter = this.waiters.shift();
      try { waiter(ok); } catch (_) {}
    }
  }

  _drainPendingGets() {
    for (const [id, entry] of this.pendingGets.entries()) {
      this.pendingGets.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.resolve(this.lastKnown); } catch (_) {}
    }
  }

  _attachChild(child) {
    this.child = child;
    this.stdoutBuf = '';
    if (child.stdout) {
      if (typeof child.stdout.setEncoding === 'function') {
        child.stdout.setEncoding('utf8');
      }
      child.stdout.on('data', (chunk) => this._onData(chunk));
    }
    if (child.stderr) {
      if (typeof child.stderr.setEncoding === 'function') {
        child.stderr.setEncoding('utf8');
      }
      child.stderr.on('data', () => {});
    }
    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
      }
      this.ready = false;
      this._drainWaiters(false);
      this._drainPendingGets();
      this.pendingSets.clear();
      try { if (this.scriptPath && fs.existsSync(this.scriptPath)) fs.unlinkSync(this.scriptPath); } catch (_) {}
    });
    child.on('error', () => {
      this.startFailed = true;
      if (this.child === child) {
        this.child = null;
      }
      this.ready = false;
      this._drainWaiters(false);
      this._drainPendingGets();
      this.pendingSets.clear();
    });
  }

  start() {
    if (this.child || this.startFailed || process.platform !== 'win32') return;
    try {
      this.scriptPath = path.join(os.tmpdir(), `dtunes-volume-${process.pid}.ps1`);
      fs.writeFileSync(this.scriptPath, PS_SCRIPT, 'utf8');
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      this._attachChild(child);
    } catch (err) {
      this.startFailed = true;
      this.child = null;
      this.ready = false;
      this._drainWaiters(false);
      this._drainPendingGets();
      this.pendingSets.clear();
    }
  }

  _onData(chunk) {
    this.stdoutBuf += chunk;
    let nl;
    while ((nl = this.stdoutBuf.indexOf('\n')) !== -1) {
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line === 'VOLREADY') {
        this.ready = true;
        if (this.lastSet !== null) this._writeSet(this.lastSet);
        this._drainWaiters(true);
        continue;
      }
      if (line === 'VOLFAIL') {
        this.unusable = true;
        this.ready = false;
        this._drainWaiters(false);
        this._drainPendingGets();
        this.pendingSets.clear();
        continue;
      }
      if (line.startsWith('VOL ')) {
        const vol = parseFloat(line.slice(4));
        if (Number.isFinite(vol)) {
          this.lastKnown = vol;
          this.emit('change', vol);
        }
        continue;
      }
      if (line.startsWith('GET_OK ')) {
        const parts = line.split(/\s+/);
        const reqId = parts[1];
        const vol = parseFloat(parts[2]);
        const entry = this.pendingGets.get(reqId);
        if (entry) {
          this.pendingGets.delete(reqId);
          if (entry.timer) clearTimeout(entry.timer);
          if (Number.isFinite(vol)) {
            this.lastKnown = vol;
            entry.resolve(vol);
          } else {
            entry.resolve(this.lastKnown);
          }
        } else if (Number.isFinite(vol)) {
          this.lastKnown = vol;
        }
        continue;
      }
      if (line.startsWith('GET_ERR ')) {
        const reqId = line.slice(8).trim();
        const entry = this.pendingGets.get(reqId);
        if (entry) {
          this.pendingGets.delete(reqId);
          if (entry.timer) clearTimeout(entry.timer);
          entry.resolve(this.lastKnown);
        }
        continue;
      }
      if (line.startsWith('SET_OK ')) {
        const reqId = line.slice(7).trim();
        this.pendingSets.delete(reqId);
        continue;
      }
      if (line.startsWith('SET_ERR ')) {
        const reqId = line.slice(8).trim();
        this.pendingSets.delete(reqId);
        continue;
      }
    }
  }

  _writeSet(value) {
    if (!this.child || !this.ready) return;
    const reqId = String(this.nextReqId++);
    this.pendingSets.set(reqId, value);
    try {
      this.child.stdin.write(`SET ${reqId} ${value}\n`);
    } catch (err) {
      this.pendingSets.delete(reqId);
    }
  }

  whenReady(timeoutMs, cb) {
    if (this.ready) { cb(true); return; }
    if (this.unusable || this.startFailed) { cb(false); return; }
    this.start();
    if (!this.child && !this.ready) { cb(false); return; }
    let done = false;
    const waiter = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cb(ok);
    };
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        const idx = this.waiters.indexOf(waiter);
        if (idx !== -1) this.waiters.splice(idx, 1);
        cb(false);
      }
    }, timeoutMs);
    this.waiters.push(waiter);
  }

  setVolume(value) {
    const val = Math.max(0, Math.min(1, Number(value)));
    if (!Number.isFinite(val)) return;
    this.lastSet = val;
    this.lastKnown = val;
    if (this.ready) { this._writeSet(val); return; }
    this.whenReady(10000, (ok) => { if (ok) this._writeSet(this.lastSet); });
  }

  getVolume(timeoutMs = 8000) {
    return new Promise((resolve) => {
      this.whenReady(timeoutMs, (ok) => {
        if (!ok || !this.ready || !this.child) { resolve(this.lastKnown); return; }
        const reqId = String(this.nextReqId++);
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          this.pendingGets.delete(reqId);
          clearTimeout(timer);
          resolve(val !== null && val !== undefined ? val : this.lastKnown);
        };
        const timer = setTimeout(() => {
          finish(this.lastKnown);
        }, timeoutMs);
        this.pendingGets.set(reqId, { resolve: finish, timer });
        try {
          this.child.stdin.write(`GET ${reqId}\n`);
        } catch (err) {
          finish(this.lastKnown);
        }
      });
    });
  }

  dispose() {
    if (this.child) {
      try { this.child.kill(); } catch (err) {}
      this.child = null;
    }
    this.ready = false;
    this._drainWaiters(false);
    this._drainPendingGets();
    this.pendingSets.clear();
    try { if (this.scriptPath && fs.existsSync(this.scriptPath)) fs.unlinkSync(this.scriptPath); } catch (_) {}
  }
}

const manager = new WinVolumeManager();
if (process.platform === 'win32') {
  manager.start();
}

manager.WinVolumeManager = WinVolumeManager;
manager.PS_SCRIPT = PS_SCRIPT;

module.exports = manager;
