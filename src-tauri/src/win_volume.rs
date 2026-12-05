use tauri::{AppHandle, Emitter};

#[cfg(windows)]
mod platform {
    use super::*;
    use std::time::Duration;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    fn with_endpoint<T, F>(f: F) -> Option<T>
    where
        F: FnOnce(&IAudioEndpointVolume) -> Option<T>,
    {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .ok()?;
            let endpoint: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None).ok()?;
            f(&endpoint)
        }
    }

    pub fn get_master_volume() -> Option<f32> {
        with_endpoint(|ep| unsafe { ep.GetMasterVolumeLevelScalar().ok() })
    }

    pub fn set_master_volume(value: f32) {
        let clamped = value.clamp(0.0, 1.0);
        let _ = with_endpoint(|ep| unsafe {
            ep.SetMasterVolumeLevelScalar(clamped, std::ptr::null()).ok()
        });
    }

    pub fn spawn_volume_watcher(app: AppHandle) {
        std::thread::spawn(move || {
            let mut last_vol: f32 = -1.0;
            loop {
                std::thread::sleep(Duration::from_millis(150));
                if let Some(cur) = get_master_volume() {
                    if last_vol < 0.0 || (cur - last_vol).abs() >= 0.008 {
                        last_vol = cur;
                        let _ = app.emit("system-volume-changed", cur);
                    }
                }
            }
        });
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    pub fn get_master_volume() -> Option<f32> {
        None
    }
    pub fn set_master_volume(_value: f32) {}
    pub fn spawn_volume_watcher(_app: AppHandle) {}
}

pub use platform::{get_master_volume, set_master_volume, spawn_volume_watcher};
