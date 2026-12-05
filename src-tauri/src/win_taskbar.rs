use tauri::WebviewWindow;

#[cfg(windows)]
pub fn update_taskbar_progress(window: &WebviewWindow, has_track: bool, position: f64, duration: f64) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{ITaskbarList3, TaskbarList, TBPF_NOPROGRESS, TBPF_NORMAL};

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0 as *mut std::ffi::c_void);

    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let Ok(taskbar) =
            CoCreateInstance::<_, ITaskbarList3>(&TaskbarList, None, CLSCTX_INPROC_SERVER)
        else {
            return;
        };
        if taskbar.HrInit().is_err() {
            return;
        }
        if !has_track || duration <= 0.0 {
            let _ = taskbar.SetProgressState(hwnd, TBPF_NOPROGRESS);
            return;
        }
        let frac = (position / duration).clamp(0.0, 1.0);
        let completed = (frac * 1000.0).round() as u64;
        let _ = taskbar.SetProgressState(hwnd, TBPF_NORMAL);
        let _ = taskbar.SetProgressValue(hwnd, completed, 1000);
    }
}

#[cfg(not(windows))]
pub fn update_taskbar_progress(
    _window: &WebviewWindow,
    _has_track: bool,
    _position: f64,
    _duration: f64,
) {
}
