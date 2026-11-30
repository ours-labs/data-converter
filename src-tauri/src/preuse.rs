//! Native Windows notice dialogs run before the webview and its backend exist.
use pgcsv::{consent, preuse_reader};
use std::{cell::Cell, mem::size_of, ptr};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::{
        Controls::{
            TASKDIALOG_BUTTON, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TD_ERROR_ICON,
            TD_INFORMATION_ICON, TDF_ALLOW_DIALOG_CANCELLATION, TDF_CALLBACK_TIMER,
            TDF_SHOW_MARQUEE_PROGRESS_BAR, TDF_USE_COMMAND_LINKS_NO_ICON, TDF_USE_HICON_MAIN,
            TDF_VERIFICATION_FLAG_CHECKED, TDM_CLICK_BUTTON, TDM_ENABLE_BUTTON,
            TDM_SET_MARQUEE_PROGRESS_BAR, TDM_SET_PROGRESS_BAR_MARQUEE, TDN_BUTTON_CLICKED,
            TDN_CREATED, TDN_TIMER, TDN_VERIFICATION_CLICKED, TaskDialogIndirect,
        },
        WindowsAndMessaging::{
            CreateIconFromResourceEx, DestroyIcon, GetSystemMetrics, MB_ICONERROR, MessageBoxW,
            SM_CXICON, SM_CYICON, SendMessageW,
        },
    },
};

const NEXT: i32 = 1001;
const LANGUAGE: i32 = 1002;
const CANCEL: i32 = 2;

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

struct NoticeState<'a> {
    language: &'a str,
    checked: Cell<bool>,
    reading: Cell<bool>,
}

unsafe extern "system" fn notice_callback(
    dialog: HWND,
    message: u32,
    value: WPARAM,
    _: LPARAM,
    state: isize,
) -> i32 {
    // TaskDialogIndirect is synchronous; the state lives for the entire call.
    let state = unsafe { &*(state as *const NoticeState<'_>) };
    match message as i32 {
        TDN_CREATED | TDN_VERIFICATION_CLICKED => {
            if message as i32 == TDN_VERIFICATION_CLICKED {
                state.checked.set(value != 0);
            }
            unsafe {
                SendMessageW(
                    dialog,
                    TDM_ENABLE_BUTTON as u32,
                    NEXT as usize,
                    state.checked.get().into(),
                )
            };
        }
        TDN_BUTTON_CLICKED if state.reading.get() => return 1,
        TDN_BUTTON_CLICKED if (FIRST_DOCUMENT..FIRST_DOCUMENT + 4).contains(&(value as i32)) => {
            state.reading.set(true);
            let index = value - FIRST_DOCUMENT as usize;
            if !unsafe { preuse_reader::show(dialog, state.language, index) } {
                let title = wide("OURS Data Converter");
                let error = wide(if state.language == "ja" {
                    "文書を表示できませんでした。"
                } else {
                    "Could not display the document."
                });
                unsafe { MessageBoxW(dialog, error.as_ptr(), title.as_ptr(), MB_ICONERROR) };
            }
            state.reading.set(false);
            return 1;
        }
        TDN_BUTTON_CLICKED if value == NEXT as usize && !state.checked.get() => return 1,
        _ => {}
    }
    0
}

struct PendingAcceptance<'a> {
    language: &'a str,
    result: Option<bool>,
}

unsafe extern "system" fn saving_callback(
    dialog: HWND,
    message: u32,
    value: WPARAM,
    _: LPARAM,
    state: isize,
) -> i32 {
    let state = unsafe { &mut *(state as *mut PendingAcceptance<'_>) };
    match message as i32 {
        TDN_CREATED => unsafe {
            SendMessageW(dialog, TDM_SET_MARQUEE_PROGRESS_BAR as u32, 1, 0);
            SendMessageW(dialog, TDM_SET_PROGRESS_BAR_MARQUEE as u32, 1, 25);
        },
        TDN_TIMER if state.result.is_none() => {
            state.result = Some(consent::accept(consent::VERSION, state.language).is_ok());
            unsafe { SendMessageW(dialog, TDM_CLICK_BUTTON as u32, NEXT as usize, 0) };
        }
        TDN_BUTTON_CLICKED if value == NEXT as usize && state.result.is_none() => return 1,
        _ => {}
    }
    0
}

fn window(config: &TASKDIALOGCONFIG) -> Option<i32> {
    let mut clicked = CANCEL;
    // Windows disables the verification checkbox when its output pointer is null.
    let mut verification_checked = 0;
    let result = unsafe {
        TaskDialogIndirect(
            config,
            &mut clicked,
            ptr::null_mut(),
            &mut verification_checked,
        )
    };
    (result >= 0).then_some(clicked)
}

fn config(title: &[u16], heading: &[u16], buttons: &[TASKDIALOG_BUTTON]) -> TASKDIALOGCONFIG {
    TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION,
        pszWindowTitle: title.as_ptr(),
        pszMainInstruction: heading.as_ptr(),
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: TD_INFORMATION_ICON,
        },
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        cxWidth: 310,
        ..Default::default()
    }
}

fn button(id: i32, label: &[u16]) -> TASKDIALOG_BUTTON {
    TASKDIALOG_BUTTON {
        nButtonID: id,
        pszButtonText: label.as_ptr(),
    }
}

fn welcome() -> bool {
    let title = wide("OURS Data Converter");
    let heading = wide("Welcome to OURS Labs.");
    let text = wide("Before using OURS Data Converter, review the important information.");
    let next = wide("Next");
    let cancel = wide("Cancel");
    let buttons = [button(NEXT, &next), button(CANCEL, &cancel)];
    let mut dialog = config(&title, &heading, &buttons);
    dialog.pszContent = text.as_ptr();
    const LOGO_PNG: &[u8; include_bytes!("../../ui/ours-labs-logo.png").len()] =
        include_bytes!("../../ui/ours-labs-logo.png");
    // CreateIconFromResourceEx requires DWORD-aligned resource bits.
    #[repr(align(4))]
    struct IconBits([u8; LOGO_PNG.len()]);
    static LOGO: IconBits = IconBits(*LOGO_PNG);
    let icon = unsafe {
        CreateIconFromResourceEx(
            LOGO.0.as_ptr(),
            LOGO.0.len() as u32,
            1,
            0x00030000,
            GetSystemMetrics(SM_CXICON),
            GetSystemMetrics(SM_CYICON),
            0,
        )
    };
    if !icon.is_null() {
        dialog.dwFlags |= TDF_USE_HICON_MAIN;
        dialog.Anonymous1 = TASKDIALOGCONFIG_0 { hMainIcon: icon };
    }
    let confirmed = window(&dialog) == Some(NEXT);
    if !icon.is_null() {
        unsafe { DestroyIcon(icon) };
    }
    confirmed
}

const FIRST_DOCUMENT: i32 = 1010;

fn review(language: &str, checked: &mut bool) -> Option<i32> {
    let ja = language == "ja";
    let title = wide("OURS Data Converter");
    let heading = wide(if ja {
        "ご利用前の重要事項"
    } else {
        "Before you begin"
    });
    let summary = wide(consent::summary(language));
    let check = wide(if ja {
        "利用規約に同意し、重要事項を確認しました。"
    } else {
        "I agree to the Terms and have reviewed the important information."
    });
    let alt = wide(if ja { "English" } else { "日本語" });
    let next = wide(if ja { "次へ" } else { "Next" });
    let cancel = wide(if ja { "キャンセル" } else { "Cancel" });
    let documents = preuse_reader::labels(language).map(wide);
    let buttons = [
        button(FIRST_DOCUMENT, &documents[0]),
        button(FIRST_DOCUMENT + 1, &documents[1]),
        button(FIRST_DOCUMENT + 2, &documents[2]),
        button(FIRST_DOCUMENT + 3, &documents[3]),
        button(NEXT, &next),
        button(LANGUAGE, &alt),
        button(CANCEL, &cancel),
    ];
    let state = NoticeState {
        language,
        checked: Cell::new(*checked),
        reading: Cell::new(false),
    };
    let mut dialog = config(&title, &heading, &buttons);
    dialog.dwFlags |= TDF_USE_COMMAND_LINKS_NO_ICON;
    if *checked {
        dialog.dwFlags |= TDF_VERIFICATION_FLAG_CHECKED;
    }
    dialog.nDefaultButton = NEXT;
    dialog.pszContent = summary.as_ptr();
    dialog.pszVerificationText = check.as_ptr();
    dialog.pfCallback = Some(notice_callback);
    dialog.lpCallbackData = &raw const state as isize;
    let clicked = window(&dialog);
    *checked = state.checked.get();
    clicked
}

fn save_and_finish(language: &str) -> bool {
    let title = wide("OURS Data Converter");
    let heading = wide(if language == "ja" {
        "確認を保存しています"
    } else {
        "Saving your acknowledgement"
    });
    let next = wide(if language == "ja" { "次へ" } else { "Next" });
    let buttons = [button(NEXT, &next)];
    let mut dialog = config(&title, &heading, &buttons);
    dialog.dwFlags = TDF_CALLBACK_TIMER | TDF_SHOW_MARQUEE_PROGRESS_BAR;
    dialog.pfCallback = Some(saving_callback);
    let mut state = PendingAcceptance {
        language,
        result: None,
    };
    dialog.lpCallbackData = (&mut state as *mut PendingAcceptance<'_>) as isize;
    if window(&dialog) != Some(NEXT) || state.result != Some(true) {
        return false;
    }

    let heading = wide("You’re all set.");
    let thanks = wide("Thank you for choosing OURS Labs.");
    let finish = wide("Finish");
    let buttons = [button(NEXT, &finish)];
    let mut dialog = config(&title, &heading, &buttons);
    dialog.pszContent = thanks.as_ptr();
    window(&dialog) == Some(NEXT)
}

pub fn ensure_current() -> bool {
    if consent::accepted() {
        return true;
    }
    if !welcome() {
        return false;
    }
    let mut language = "en";
    let mut checked = false;
    loop {
        match review(language, &mut checked) {
            Some(LANGUAGE) => language = if language == "en" { "ja" } else { "en" },
            Some(NEXT) if checked => {
                if save_and_finish(language) {
                    return true;
                }
                if !consent::accepted() {
                    let title = wide("OURS Data Converter");
                    let message = wide(if language == "ja" {
                        "確認を保存できませんでした。"
                    } else {
                        "Could not save your acknowledgement."
                    });
                    let close = wide(if language == "ja" {
                        "閉じる"
                    } else {
                        "Close"
                    });
                    let buttons = [button(CANCEL, &close)];
                    let mut dialog = config(&title, &message, &buttons);
                    dialog.Anonymous1 = TASKDIALOGCONFIG_0 {
                        pszMainIcon: TD_ERROR_ICON,
                    };
                    window(&dialog);
                }
                return false;
            }
            _ => return false,
        }
    }
}
