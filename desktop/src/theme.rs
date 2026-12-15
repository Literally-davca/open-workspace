use eframe::egui::{self, Color32, Margin, RichText, Rounding, Stroke, Vec2};

// Google Drive for Desktop Dark palette (from user reference screenshots)
pub const BG_SHELL: Color32 = Color32::from_rgb(27, 27, 27);       // #1B1B1B outer shell & sidebar
pub const BG_SURFACE: Color32 = Color32::from_rgb(19, 19, 20);     // #131314 main dark container (Activity / Notifications)
pub const BG_CARD: Color32 = Color32::from_rgb(40, 42, 44);        // #282A2C Bento cards & search pill
pub const BG_ELEVATED: Color32 = Color32::from_rgb(51, 53, 55);    // #333537 "Open Drive folder" pill
pub const BORDER_SUBTLE: Color32 = Color32::from_rgb(68, 71, 70);  // #444746 subtle card/outline border
pub const TEXT_PRIMARY: Color32 = Color32::from_rgb(227, 227, 227);
pub const TEXT_MUTED: Color32 = Color32::from_rgb(160, 164, 168);

pub const NAV_ACTIVE_BG: Color32 = Color32::from_rgb(0, 74, 119);  // #004A77 Google Drive active pill
pub const NAV_ACTIVE_FG: Color32 = Color32::from_rgb(194, 231, 255); // #C2E7FF

pub const BLUE: Color32 = Color32::from_rgb(138, 180, 248);        // Google Dark Blue
pub const BLUE_SOLID: Color32 = Color32::from_rgb(26, 115, 232);
pub const GREEN: Color32 = Color32::from_rgb(129, 201, 149);       // Google Dark Green
pub const GREEN_SOLID: Color32 = Color32::from_rgb(52, 168, 83);
pub const AMBER: Color32 = Color32::from_rgb(253, 214, 99);        // Google Dark Amber
pub const RED: Color32 = Color32::from_rgb(242, 139, 130);         // Google Dark Red
pub const VIOLET: Color32 = Color32::from_rgb(192, 132, 252);
pub const CYAN: Color32 = Color32::from_rgb(103, 232, 249);

pub fn apply_workspace_theme(ctx: &egui::Context) {
    let mut visuals = egui::Visuals::dark();
    visuals.window_fill = BG_SHELL;
    visuals.panel_fill = BG_SHELL;
    visuals.faint_bg_color = BG_CARD;
    visuals.extreme_bg_color = BG_SURFACE;
    visuals.override_text_color = Some(TEXT_PRIMARY);

    visuals.selection.bg_fill = NAV_ACTIVE_BG;
    visuals.selection.stroke = Stroke::new(1.0, BLUE);

    visuals.widgets.noninteractive.bg_fill = BG_CARD;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0, BORDER_SUBTLE);
    visuals.widgets.noninteractive.rounding = Rounding::same(12.0);

    visuals.widgets.inactive.bg_fill = BG_CARD;
    visuals.widgets.inactive.weak_bg_fill = BG_CARD;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0, BORDER_SUBTLE);
    visuals.widgets.inactive.rounding = Rounding::same(18.0);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0, TEXT_PRIMARY);

    visuals.widgets.hovered.bg_fill = BG_ELEVATED;
    visuals.widgets.hovered.weak_bg_fill = BG_ELEVATED;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0, BLUE);
    visuals.widgets.hovered.rounding = Rounding::same(18.0);

    visuals.widgets.active.bg_fill = NAV_ACTIVE_BG;
    visuals.widgets.active.weak_bg_fill = NAV_ACTIVE_BG;
    visuals.widgets.active.rounding = Rounding::same(18.0);

    let mut style = (*ctx.style()).clone();
    style.visuals = visuals;
    style.spacing.item_spacing = Vec2::new(10.0, 10.0);
    style.spacing.button_padding = Vec2::new(14.0, 8.0);
    style.spacing.interact_size.y = 32.0;
    ctx.set_style(style);
}

pub fn bento_card() -> egui::Frame {
    egui::Frame::none()
        .fill(BG_CARD)
        .rounding(Rounding::same(16.0))
        .inner_margin(Margin::same(20.0))
}

pub fn dark_panel_card() -> egui::Frame {
    egui::Frame::none()
        .fill(BG_SURFACE)
        .rounding(Rounding::same(16.0))
        .inner_margin(Margin::same(24.0))
}

pub fn outline_pill_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).color(TEXT_PRIMARY).size(13.0))
        .fill(Color32::TRANSPARENT)
        .stroke(Stroke::new(1.0, BORDER_SUBTLE))
        .rounding(Rounding::same(18.0));
    ui.add(btn)
}

pub fn accent_pill_button(ui: &mut egui::Ui, label: &str, color: Color32) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).color(Color32::WHITE).strong().size(13.0))
        .fill(color)
        .stroke(Stroke::NONE)
        .rounding(Rounding::same(18.0));
    ui.add(btn)
}

pub fn pill_badge(ui: &mut egui::Ui, text: &str, color: Color32) {
    let bg = Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 32);
    egui::Frame::none()
        .fill(bg)
        .stroke(Stroke::new(1.0, Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 110)))
        .rounding(Rounding::same(12.0))
        .inner_margin(Margin::symmetric(10.0, 3.0))
        .show(ui, |ui| {
            ui.label(RichText::new(text).color(color).size(11.5).strong());
        });
}
