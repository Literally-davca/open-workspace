//! Embeds the app icon and version information into the Windows exe
//! (Explorer, taskbar, Alt-Tab, file Properties). No-op for other
//! targets. FileVersion/ProductVersion come from the Cargo package
//! version via winresource's defaults.

fn main() {
    println!("cargo:rerun-if-changed=assets/icon.ico");
    println!("cargo:rerun-if-changed=build.rs");

    // Build scripts are compiled for the host, so cfg(windows) would
    // describe the host, not the target — ask Cargo instead. This also
    // makes cross-compiling to Windows from Linux embed the resource
    // (via the mingw windres on PATH).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let mut res = winresource::WindowsResource::new();
    res.set_icon("assets/icon.ico");
    res.set("ProductName", "Open Workspace");
    res.set("FileDescription", "Open Workspace Desktop");
    res.set("CompanyName", "Empty Pockets");
    res.set("InternalName", "open-workspace-desktop");
    res.set("OriginalFilename", "open-workspace-desktop.exe");
    res.set("LegalCopyright", "Copyright (C) Empty Pockets");
    if let Err(e) = res.compile() {
        panic!("failed to embed Windows icon/version resources: {e}");
    }
}
