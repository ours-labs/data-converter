//! Shared Windows document reader for the portable app and Installer.
use crate::{Result, consent};
use std::{
    mem::{size_of, zeroed},
    os::windows::io::{FromRawHandle, OwnedHandle},
    ptr,
};
use windows_sys::Win32::{
    Foundation::{HWND, INVALID_HANDLE_VALUE, LPARAM, RECT, WPARAM},
    Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        LibraryLoader::GetModuleHandleW,
    },
    UI::{
        Controls::EM_SETSEL,
        HiDpi::{
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, GetDpiForWindow,
            SetThreadDpiAwarenessContext,
        },
        Input::KeyboardAndMouse::{IsWindowEnabled, SetFocus},
        WindowsAndMessaging::*,
    },
};

const EDIT: i32 = 100;
const REFLOW: u32 = WM_APP + 1;
const TOPICS: [&str; 4] = ["terms", "important", "data", "licence"];

pub fn labels(language: &str) -> [&'static str; 4] {
    if language == "ja" {
        [
            "利用規約を読む",
            "重要事項の全文",
            "データの取扱い",
            "ライセンス",
        ]
    } else {
        [
            "Terms",
            "Important information",
            "Data handling",
            "Licenses",
        ]
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

#[repr(C, align(4))]
struct ReaderTemplate {
    dialog: DLGTEMPLATE,
    menu_class_title: [u16; 3],
    point_size: u16,
    font: [u16; 9],
}

struct ReaderText {
    owner: HWND,
    title: Vec<u16>,
    text: Vec<u16>,
    close: Vec<u16>,
}

fn work_area(window: HWND) -> Option<RECT> {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
    (unsafe { GetMonitorInfoW(monitor, &mut info) } != 0).then_some(info.rcWork)
}

fn fit(work: RECT, left: i32, top: i32, width: i32, height: i32) -> (i32, i32, i32, i32) {
    let width = width.min(work.right - work.left);
    let height = height.min(work.bottom - work.top);
    (
        left.clamp(work.left, work.right - width),
        top.clamp(work.top, work.bottom - height),
        width,
        height,
    )
}

fn place(window: HWND, owner: HWND, initial: bool) {
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(window, &mut rect) } == 0 {
        return;
    }
    let Some(work) = work_area(if initial { owner } else { window }) else {
        return;
    };
    let mut left = rect.left;
    let mut top = rect.top;
    let width = rect.right - left;
    let height = rect.bottom - top;
    if initial {
        let mut parent = RECT::default();
        if unsafe { GetWindowRect(owner, &mut parent) } != 0 {
            left = parent.left + (parent.right - parent.left - width) / 2;
            top = parent.top + (parent.bottom - parent.top - height) / 2;
        }
    }
    let (x, y, w, h) = fit(work, left, top, width, height);
    if (x, y, w, h) != (rect.left, rect.top, width, height) {
        unsafe {
            SetWindowPos(
                window,
                ptr::null_mut(),
                x,
                y,
                w,
                h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            )
        };
    }
}

fn layout(window: HWND) {
    let mut client = RECT::default();
    let mut metrics = RECT {
        left: 7,
        top: 7,
        right: 55,
        bottom: 15,
    };
    unsafe {
        if GetClientRect(window, &mut client) == 0 || MapDialogRect(window, &mut metrics) == 0 {
            return;
        }
        let edit = GetDlgItem(window, EDIT);
        let close = GetDlgItem(window, IDCANCEL);
        let button_width = metrics.right.min((client.right - 2 * metrics.left).max(1));
        let button_y = (client.bottom - metrics.top - metrics.bottom).max(0);
        MoveWindow(
            edit,
            metrics.left,
            metrics.top,
            (client.right - 2 * metrics.left).max(1),
            (button_y - 2 * metrics.top).max(1),
            1,
        );
        MoveWindow(
            close,
            (client.right - metrics.left - button_width).max(0),
            button_y,
            button_width,
            metrics.bottom,
            1,
        );
    }
}

unsafe extern "system" fn reader_callback(
    window: HWND,
    message: u32,
    value: WPARAM,
    parameter: LPARAM,
) -> isize {
    match message {
        WM_INITDIALOG => unsafe {
            let text = &*(parameter as *const ReaderText);
            SetWindowTextW(window, text.title.as_ptr());
            let font = SendMessageW(window, WM_GETFONT, 0, 0) as usize;
            let instance = GetModuleHandleW(ptr::null());
            let edit = CreateWindowExW(
                WS_EX_CLIENTEDGE,
                windows_sys::w!("EDIT"),
                text.text.as_ptr(),
                WS_CHILD
                    | WS_VISIBLE
                    | WS_VSCROLL
                    | WS_TABSTOP
                    | (ES_MULTILINE | ES_AUTOVSCROLL | ES_READONLY) as u32,
                0,
                0,
                0,
                0,
                window,
                EDIT as usize as _,
                instance,
                ptr::null(),
            );
            let close = CreateWindowExW(
                0,
                windows_sys::w!("BUTTON"),
                text.close.as_ptr(),
                WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON as u32,
                0,
                0,
                0,
                0,
                window,
                IDCANCEL as usize as _,
                instance,
                ptr::null(),
            );
            if edit.is_null() || close.is_null() {
                EndDialog(window, -1);
                return 0;
            }
            SendMessageW(edit, WM_SETFONT, font, 1);
            SendMessageW(close, WM_SETFONT, font, 1);
            SendMessageW(edit, EM_SETSEL, 0, 0);
            place(window, text.owner, true);
            layout(window);
            SetFocus(edit);
            0
        },
        WM_GETMINMAXINFO => unsafe {
            if let Some(work) = work_area(window) {
                let info = &mut *(parameter as *mut MINMAXINFO);
                let dpi = GetDpiForWindow(window).max(96) as i32;
                let width = work.right - work.left;
                let height = work.bottom - work.top;
                info.ptMinTrackSize.x = (320 * dpi / 96).min(width);
                info.ptMinTrackSize.y = (220 * dpi / 96).min(height);
                info.ptMaxTrackSize.x = width;
                info.ptMaxTrackSize.y = height;
            }
            1
        },
        WM_SIZE => {
            layout(window);
            1
        }
        WM_DPICHANGED => {
            // Let the Windows per-monitor dialog manager update the font first.
            unsafe { PostMessageW(window, REFLOW, 0, 0) };
            0
        }
        WM_EXITSIZEMOVE | WM_DISPLAYCHANGE | REFLOW => {
            place(window, ptr::null_mut(), false);
            layout(window);
            1
        }
        WM_CLOSE => {
            unsafe { EndDialog(window, 1) };
            1
        }
        WM_COMMAND if value & 0xffff == IDCANCEL as usize => {
            unsafe { EndDialog(window, 1) };
            1
        }
        _ => 0,
    }
}

/// Display one bundled document from the current review dialog.
///
/// # Safety
/// The caller must supply the live review dialog as the owner. It must continue
/// dispatching messages for the lifetime of this call.
pub unsafe fn show(owner: HWND, language: &str, index: usize) -> bool {
    let Some(&title) = labels(language).get(index) else {
        return false;
    };
    if owner.is_null() {
        return false;
    }
    let text = ReaderText {
        owner,
        title: wide(title),
        text: wide(
            &consent::document(language, index)
                .replace("\r\n", "\n")
                .replace('\n', "\r\n"),
        ),
        close: wide(if language == "ja" {
            "閉じる"
        } else {
            "Close"
        }),
    };
    let template = ReaderTemplate {
        dialog: DLGTEMPLATE {
            style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | DS_SETFONT as u32,
            cx: 335,
            cy: 210,
            ..Default::default()
        },
        menu_class_title: [0; 3],
        point_size: 9,
        font: [83, 101, 103, 111, 101, 32, 85, 73, 0],
    };
    unsafe {
        let previous = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let result = DialogBoxIndirectParamW(
            GetModuleHandleW(ptr::null()),
            &raw const template.dialog,
            owner,
            Some(reader_callback),
            &raw const text as LPARAM,
        );
        if !previous.is_null() {
            SetThreadDpiAwarenessContext(previous);
        }
        result == 1
    }
}

fn launching_process() -> Option<u32> {
    unsafe {
        let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if handle == INVALID_HANDLE_VALUE {
            return None;
        }
        let _snapshot = OwnedHandle::from_raw_handle(handle);
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Process32FirstW(handle, &mut entry);
        while found != 0 {
            if entry.th32ProcessID == std::process::id() {
                return Some(entry.th32ParentProcessID);
            }
            found = Process32NextW(handle, &mut entry);
        }
        None
    }
}

fn arguments(arguments: &[String]) -> Option<(HWND, &str, usize)> {
    let [handle, language, topic] = arguments else {
        return None;
    };
    let handle = handle.parse::<usize>().ok()?;
    let index = TOPICS.iter().position(|name| name == topic)?;
    (handle != 0 && matches!(language.as_str(), "en" | "ja")).then_some((
        handle as HWND,
        language,
        index,
    ))
}

pub(crate) fn run(arguments_list: &[String]) -> Result<()> {
    let (owner, language, index) =
        arguments(arguments_list).ok_or("Invalid document reader arguments")?;
    let mut pid = 0;
    let valid = unsafe {
        GetWindowThreadProcessId(owner, &mut pid) != 0
            && GetAncestor(owner, GA_ROOT) == owner
            && IsWindowEnabled(owner) == 0
    };
    if !valid || launching_process() != Some(pid) {
        return Err("Invalid document reader owner".into());
    }
    if !unsafe { show(owner, language, index) } {
        return Err("Could not display the document".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_reader_accepts_only_bundled_topics_and_supported_languages() {
        for (index, topic) in TOPICS.iter().enumerate() {
            for language in ["en", "ja"] {
                let args = ["1", language, topic].map(String::from);
                assert_eq!(
                    arguments(&args).map(|(_, language, index)| (language, index)),
                    Some((language, index))
                );
            }
        }
        for value in [
            ["0", "en", "terms"],
            ["-1", "en", "terms"],
            ["bad", "en", "terms"],
            ["1", "fr", "terms"],
            ["1", "ja", "C:\\other.txt"],
        ] {
            assert!(arguments(&value.map(String::from)).is_none());
        }
        assert!(arguments(&[]).is_none());
        assert!(arguments(&["1", "en", "terms", "extra"].map(String::from)).is_none());
        assert!(run(&["1", "en", "terms"].map(String::from)).is_err());
    }

    #[test]
    fn reader_fits_a_smaller_work_area_on_a_left_monitor() {
        let work = RECT {
            left: -800,
            top: 20,
            right: 0,
            bottom: 440,
        };
        assert_eq!(fit(work, -925, -100, 1024, 680), (-800, 20, 800, 420));
        assert_eq!(fit(work, -200, 380, 360, 240), (-360, 200, 360, 240));
    }
}
