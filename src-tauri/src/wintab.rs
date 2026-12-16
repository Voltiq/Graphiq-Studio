//! Pen pressure and tilt from Wintab, for tablets whose drivers don't give Windows Ink (or have it
//! turned off). The page asks for it in its settings; then a thread of its own opens a Wintab context
//! on a hidden window of its own (as Wacom's samples do) and sends each packet's pressure, lean and buttons to the page as a
//! `wintab-packet` event, which the page joins with the pointer events it already gets.
//!
//! wintab32.dll is loaded when asked for, never linked: PCs without a tablet driver don't have it.

use serde::Serialize;

#[derive(Clone, Serialize)]
pub struct Packet {
    /// 0–1.
    pressure: f32,
    /// The pen's lean in degrees, across (right is positive) and down (towards you is positive).
    tilt_x: f32,
    tilt_y: f32,
    /// Buttons held (bit 0 is the tip).
    buttons: u32,
}

#[derive(Clone, Serialize)]
pub struct Status {
    /// Whether Wintab is running.
    on: bool,
    /// The tablet's name, or why it isn't running.
    detail: String,
}

#[cfg(windows)]
mod imp {
    use super::{Packet, Status};
    use std::ffi::c_void;
    use std::sync::mpsc;
    use std::sync::Mutex;
    use tauri::{AppHandle, Emitter};

    type Hwnd = *mut c_void;
    type Hctx = *mut c_void;

    const LCNAMELEN: usize = 40;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct LogContextW {
        lc_name: [u16; LCNAMELEN],
        lc_options: u32,
        lc_status: u32,
        lc_locks: u32,
        lc_msg_base: u32,
        lc_device: u32,
        lc_pkt_rate: u32,
        lc_pkt_data: u32,
        lc_pkt_mode: u32,
        lc_move_mask: u32,
        lc_btn_dn_mask: u32,
        lc_btn_up_mask: u32,
        lc_in_org_x: i32,
        lc_in_org_y: i32,
        lc_in_org_z: i32,
        lc_in_ext_x: i32,
        lc_in_ext_y: i32,
        lc_in_ext_z: i32,
        lc_out_org_x: i32,
        lc_out_org_y: i32,
        lc_out_org_z: i32,
        lc_out_ext_x: i32,
        lc_out_ext_y: i32,
        lc_out_ext_z: i32,
        lc_sens_x: u32,
        lc_sens_y: u32,
        lc_sens_z: u32,
        lc_sys_mode: i32,
        lc_sys_org_x: i32,
        lc_sys_org_y: i32,
        lc_sys_ext_x: i32,
        lc_sys_ext_y: i32,
        lc_sys_sens_x: u32,
        lc_sys_sens_y: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Axis {
        min: i32,
        max: i32,
        units: u32,
        resolution: u32,
    }

    // The packet holds the fields asked for, in the order of their bits.
    const PK_STATUS: u32 = 0x0002;
    const PK_BUTTONS: u32 = 0x0040;
    const PK_NORMAL_PRESSURE: u32 = 0x0400;
    const PK_ORIENTATION: u32 = 0x1000;
    const PACKET_DATA: u32 = PK_STATUS | PK_BUTTONS | PK_NORMAL_PRESSURE | PK_ORIENTATION;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct RawPacket {
        status: u32,
        buttons: u32,
        pressure: u32,
        azimuth: i32,
        altitude: i32,
        twist: i32,
    }

    const WTI_DEFSYSCTX: u32 = 4;
    const WTI_DEVICES: u32 = 100;
    const DVC_NAME: u32 = 1;
    const DVC_NPRESSURE: u32 = 15;
    const DVC_ORIENTATION: u32 = 17;
    const CXO_SYSTEM: u32 = 0x0001;
    const CXO_MESSAGES: u32 = 0x0004;
    const WT_DEFBASE: u32 = 0x7FF0;
    const WM_APP: u32 = 0x8000;
    const MSG_FOCUS: u32 = WM_APP + 1;
    const MSG_STOP: u32 = WM_APP + 2;
    const WS_POPUP: u32 = 0x8000_0000;

    type WtInfoW = unsafe extern "system" fn(u32, u32, *mut c_void) -> u32;
    type WtOpenW = unsafe extern "system" fn(Hwnd, *mut LogContextW, i32) -> Hctx;
    type WtClose = unsafe extern "system" fn(Hctx) -> i32;
    type WtPacket = unsafe extern "system" fn(Hctx, u32, *mut c_void) -> i32;
    type WtOverlap = unsafe extern "system" fn(Hctx, i32) -> i32;

    #[repr(C)]
    struct Msg {
        hwnd: Hwnd,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        pt: [i32; 2],
        private: u32,
    }

    #[repr(C)]
    struct WndClassW {
        style: u32,
        wnd_proc: unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize,
        cls_extra: i32,
        wnd_extra: i32,
        instance: *mut c_void,
        icon: *mut c_void,
        cursor: *mut c_void,
        background: *mut c_void,
        menu_name: *const u16,
        class_name: *const u16,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
        fn FreeLibrary(module: *mut c_void) -> i32;
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassW(class: *const WndClassW) -> u16;
        fn CreateWindowExW(ex: u32, class: *const u16, name: *const u16, style: u32, x: i32, y: i32, w: i32, h: i32, parent: isize, menu: *mut c_void, inst: *mut c_void, param: *mut c_void) -> Hwnd;
        fn DestroyWindow(hwnd: Hwnd) -> i32;
        fn DefWindowProcW(hwnd: Hwnd, msg: u32, w: usize, l: isize) -> isize;
        fn GetMessageW(msg: *mut Msg, hwnd: Hwnd, min: u32, max: u32) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
        fn PostMessageW(hwnd: Hwnd, msg: u32, w: usize, l: isize) -> i32;
    }

    unsafe extern "system" fn wnd_proc(hwnd: Hwnd, msg: u32, w: usize, l: isize) -> isize {
        DefWindowProcW(hwnd, msg, w, l)
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// The running reader's window (as a number, to cross threads).
    static RUNNING: Mutex<Option<isize>> = Mutex::new(None);

    struct Api {
        lib: *mut c_void,
        info: WtInfoW,
        open: WtOpenW,
        close: WtClose,
        packet: WtPacket,
        overlap: WtOverlap,
    }

    unsafe fn load() -> Result<Api, String> {
        let lib = LoadLibraryW(wide("wintab32.dll").as_ptr());
        if lib.is_null() {
            return Err("No Wintab driver is installed.".into());
        }
        let get = |name: &str| {
            let n: Vec<u8> = name.bytes().chain(std::iter::once(0)).collect();
            GetProcAddress(lib, n.as_ptr())
        };
        let (info, open, close, packet, overlap) = (get("WTInfoW"), get("WTOpenW"), get("WTClose"), get("WTPacket"), get("WTOverlap"));
        if [info, open, close, packet, overlap].iter().any(|p| p.is_null()) {
            FreeLibrary(lib);
            return Err("The Wintab driver is missing parts.".into());
        }
        Ok(Api {
            lib,
            info: std::mem::transmute::<*mut c_void, WtInfoW>(info),
            open: std::mem::transmute::<*mut c_void, WtOpenW>(open),
            close: std::mem::transmute::<*mut c_void, WtClose>(close),
            packet: std::mem::transmute::<*mut c_void, WtPacket>(packet),
            overlap: std::mem::transmute::<*mut c_void, WtOverlap>(overlap),
        })
    }

    /// Starts the reader; says whether it runs, and the tablet's name or why not.
    pub fn start(app: AppHandle) -> Status {
        if RUNNING.lock().map(|r| r.is_some()).unwrap_or(false) {
            return Status { on: true, detail: String::new() };
        }
        let (tx, rx) = mpsc::channel::<Status>();
        std::thread::spawn(move || unsafe { run(app, tx) });
        rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap_or(Status { on: false, detail: "The Wintab driver didn't answer.".into() })
    }

    pub fn stop() {
        if let Some(hwnd) = RUNNING.lock().ok().and_then(|mut r| r.take()) {
            unsafe { PostMessageW(hwnd as Hwnd, MSG_STOP, 0, 0) };
        }
    }

    /// The app came to the front: its context goes on top, so the tablet's packets come here.
    pub fn focus() {
        if let Some(hwnd) = RUNNING.lock().ok().and_then(|r| *r) {
            unsafe { PostMessageW(hwnd as Hwnd, MSG_FOCUS, 0, 0) };
        }
    }

    unsafe fn run(app: AppHandle, tx: mpsc::Sender<Status>) {
        let fail = |detail: &str| Status { on: false, detail: detail.into() };
        let api = match load() {
            Ok(a) => a,
            Err(e) => return void(tx.send(fail(&e))),
        };
        // Is there a tablet at all?
        let mut lc: LogContextW = std::mem::zeroed();
        if (api.info)(WTI_DEFSYSCTX, 0, &mut lc as *mut _ as *mut c_void) == 0 {
            FreeLibrary(api.lib);
            return void(tx.send(fail("No tablet is connected.")));
        }
        let mut name = [0u16; 128];
        let n = (api.info)(WTI_DEVICES, DVC_NAME, std::ptr::null_mut());
        if n > 0 && (n as usize) <= name.len() * 2 {
            (api.info)(WTI_DEVICES, DVC_NAME, name.as_mut_ptr() as *mut c_void);
        }
        let device = String::from_utf16_lossy(&name).trim_end_matches('\0').to_string();
        let mut press = Axis::default();
        (api.info)(WTI_DEVICES, DVC_NPRESSURE, &mut press as *mut _ as *mut c_void);
        let max_pressure = press.max.max(1) as f32;
        let mut orient = [Axis::default(); 3];
        let has_tilt = (api.info)(WTI_DEVICES, DVC_ORIENTATION, orient.as_mut_ptr() as *mut c_void) > 0 && orient[1].max > 0;

        let class = wide("GraphiqWintab");
        let instance = GetModuleHandleW(std::ptr::null());
        let wc = WndClassW {
            style: 0,
            wnd_proc,
            cls_extra: 0,
            wnd_extra: 0,
            instance,
            icon: std::ptr::null_mut(),
            cursor: std::ptr::null_mut(),
            background: std::ptr::null_mut(),
            menu_name: std::ptr::null(),
            class_name: class.as_ptr(),
        };
        RegisterClassW(&wc);
        // Never shown: it's there for Wintab to send packets to.
        let hwnd = CreateWindowExW(0, class.as_ptr(), class.as_ptr(), WS_POPUP, 0, 0, 0, 0, 0, std::ptr::null_mut(), instance, std::ptr::null_mut());
        if hwnd.is_null() {
            FreeLibrary(api.lib);
            return void(tx.send(fail("Wintab couldn't start.")));
        }
        // A digitizing context of our own: it reads the pen but leaves the cursor to the driver.
        let title = wide("Graphiq Studio");
        lc.lc_name = [0; LCNAMELEN];
        for (i, c) in title.iter().take(LCNAMELEN - 1).enumerate() {
            lc.lc_name[i] = *c;
        }
        lc.lc_options = (lc.lc_options & !CXO_SYSTEM) | CXO_MESSAGES;
        lc.lc_msg_base = WT_DEFBASE;
        lc.lc_pkt_data = PACKET_DATA;
        lc.lc_pkt_mode = 0;
        lc.lc_move_mask = PACKET_DATA;
        let ctx = (api.open)(hwnd, &mut lc, 1);
        if ctx.is_null() {
            DestroyWindow(hwnd);
            FreeLibrary(api.lib);
            return void(tx.send(fail("No tablet answered. Is it plugged in, with its driver running?")));
        }
        (api.overlap)(ctx, 1);
        if let Ok(mut r) = RUNNING.lock() {
            *r = Some(hwnd as isize);
        }
        let _ = tx.send(Status { on: true, detail: device });

        let packet_msg = lc.lc_msg_base;
        let mut msg: Msg = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            match msg.message {
                m if m == packet_msg => {
                    let mut p = RawPacket::default();
                    if (api.packet)(msg.lparam as Hctx, msg.wparam as u32, &mut p as *mut _ as *mut c_void) != 0 {
                        // Azimuth: tenths of a degree clockwise from up; altitude: tenths above the tablet.
                        let (tilt_x, tilt_y) = if has_tilt && p.altitude.unsigned_abs() < 900 {
                            let lean = 90.0 - p.altitude.unsigned_abs() as f32 / 10.0;
                            let az = (p.azimuth as f32 / 10.0).to_radians();
                            (lean * az.sin(), -lean * az.cos())
                        } else {
                            (0.0, 0.0)
                        };
                        let _ = app.emit(
                            "wintab-packet",
                            Packet {
                                pressure: (p.pressure as f32 / max_pressure).clamp(0.0, 1.0),
                                tilt_x,
                                tilt_y,
                                buttons: p.buttons,
                            },
                        );
                    }
                }
                MSG_FOCUS => {
                    (api.overlap)(ctx, 1);
                }
                MSG_STOP => break,
                _ => {
                    DispatchMessageW(&msg);
                }
            }
        }
        (api.close)(ctx);
        DestroyWindow(hwnd);
        FreeLibrary(api.lib);
    }

    fn void<T>(_: T) {}
}

#[cfg(windows)]
#[tauri::command]
pub fn wintab_start(app: tauri::AppHandle) -> Status {
    imp::start(app)
}

#[cfg(not(windows))]
#[tauri::command]
pub fn wintab_start() -> Status {
    Status { on: false, detail: "Wintab is only on Windows.".into() }
}

#[tauri::command]
pub fn wintab_stop() {
    #[cfg(windows)]
    imp::stop();
}

#[tauri::command]
pub fn wintab_focus() {
    #[cfg(windows)]
    imp::focus();
}
