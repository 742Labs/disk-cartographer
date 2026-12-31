use std::path::PathBuf;

#[cfg(windows)]
pub fn pick(window: &tauri::WebviewWindow) -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_parent(window)
        .set_title("Choose a folder to map")
        .pick_folder()
}

#[cfg(target_os = "linux")]
pub fn pick(window: &tauri::WebviewWindow) -> Option<PathBuf> {
    use gtk::prelude::*;
    use gtk::{FileChooserAction, FileChooserDialog, ResponseType};
    let parent = window.gtk_window().ok()?;
    let picker = FileChooserDialog::with_buttons(
        Some("Choose a folder to map"),
        Some(&parent),
        FileChooserAction::SelectFolder,
        &[
            ("Cancel", ResponseType::Cancel),
            ("Choose folder", ResponseType::Accept),
        ],
    );
    picker.set_local_only(true);
    picker.set_default_response(ResponseType::Accept);
    let path = if picker.run() == ResponseType::Accept {
        picker.filename()
    } else {
        None
    };
    picker.close();
    path
}

#[cfg(windows)]
pub fn confirm(window: &tauri::WebviewWindow, description: String) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let text: Vec<_> = description.encode_utf16().chain([0]).collect();
    let title: Vec<_> = "Move to Recycle Bin?".encode_utf16().chain([0]).collect();
    // Both null-terminated buffers live until the modal call returns. Closing
    // the dialog or pressing Enter without choosing OK leaves the file alone.
    unsafe {
        MessageBoxW(
            hwnd.0,
            text.as_ptr(),
            title.as_ptr(),
            MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON2,
        ) == IDOK
    }
}

#[cfg(target_os = "linux")]
pub fn confirm(window: &tauri::WebviewWindow, description: String) -> bool {
    use gtk::prelude::*;
    use gtk::{ButtonsType, DialogFlags, MessageDialog, MessageType, ResponseType};
    let Ok(parent) = window.gtk_window() else {
        return false;
    };
    let dialog = MessageDialog::new(
        Some(&parent),
        DialogFlags::MODAL,
        MessageType::Warning,
        ButtonsType::None,
        "Move to Trash?",
    );
    dialog.set_secondary_text(Some(&description));
    dialog.add_buttons(&[
        ("Cancel", ResponseType::Cancel),
        ("Move to Trash", ResponseType::Accept),
    ]);
    dialog.set_default_response(ResponseType::Cancel);
    if let Some(cancel) = dialog.widget_for_response(ResponseType::Cancel) {
        cancel.grab_focus();
    }
    let ok = dialog.run() == ResponseType::Accept;
    dialog.close();
    ok
}
