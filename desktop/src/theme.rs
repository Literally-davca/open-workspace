use eframe::egui::{self, Color32, Margin, RichText, Rounding, Stroke, Vec2};

pub const BG_CANVAS: Color32 = Color32::from_rgb(19, 19, 20);      // #131314
pub const BG_SIDEBAR: Color32 = Color32::from_rgb(24, 25, 28);     // #18191C
pub const BG_CARD: Color32 = Color32::from_rgb(30, 31, 34);        // #1E1F22
pub const BG_ELEVATED: Color32 = Color32::from_rgb(40, 42, 46);    // #282A2E
pub const BORDER_SUBTLE: Color32 = Color32::from_rgb(54, 57, 63);  // #36393F
pub const TEXT_PRIMARY: Color32 = Color32::from_rgb(236, 238, 241);
pub const TEXT_MUTED: Color32 = Color32::from_rgb(154, 160, 166);

pub const BLUE: Color32 = Color32::from_rgb(66, 133, 244);         // Google Blue
pub const GREEN: Color32 = Color32::from_rgb(52, 168, 83);         // Google Green
pub const AMBER: Color32 = Color32::from_rgb(251, 188, 5);         // Google Amber
pub const RED: Color32 = Color32::from_rgb(234, 67, 53);           // Google Red
pub const VIOLET: Color32 = Color32::from_rgb(147, 51, 234);       // Forms Violet
pub const CYAN: Color32 = Color32::from_rgb(6, 182, 212);          // Chat Cyan

pub fn apply_workspace_theme(ctx: &egui::Context) {
    let mut visuals = egui::Visuals::dark();
    visuals.window_fill = BG_CANVAS;
    visuals.panel_fill = BG_CANVAS;
    visuals.faint_bg_color = BG_CARD;
    visuals.extreme_bg_color = Color32::from_rgb(15, 15, 17);
    visuals.override_text_color = Some(TEXT_PRIMARY);

    visuals.selection.bg_fill = Color32::from_rgba_unmultiplied(66, 133, 244, 65);
    visuals.selection.stroke = Stroke::new(1.0, BLUE);

    visuals.widgets.noninteractive.bg_fill = BG_CARD;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0, BORDER_SUBTLE);
    visuals.widgets.noninteractive.rounding = Rounding::same(10.0);

    visuals.widgets.inactive.bg_fill = BG_ELEVATED;
    visuals.widgets.inactive.weak_bg_fill = BG_ELEVATED;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0, BORDER_SUBTLE);
    visuals.widgets.inactive.rounding = Rounding::same(10.0);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0, TEXT_PRIMARY);

    visuals.widgets.hovered.bg_fill = Color32::from_rgb(52, 55, 62);
    visuals.widgets.hovered.weak_bg_fill = Color32::from_rgb(52, 55, 62);
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0, BLUE);
    visuals.widgets.hovered.rounding = Rounding::same(10.0);

    visuals.widgets.active.bg_fill = BLUE;
    visuals.widgets.active.weak_bg_fill = BLUE;
    visuals.widgets.active.rounding = Rounding::same(10.0);

    let mut style = (*ctx.style()).clone();
    style.visuals = visuals;
    style.spacing.item_spacing = Vec2::new(10.0, 10.0);
    style.spacing.button_padding = Vec2::new(14.0, 8.0);
    style.spacing.interact_size.y = 32.0;
    ctx.set_style(style);
}

pub fn card_frame() -> egui::Frame {
    egui::Frame::none()
        .fill(BG_CARD)
        .stroke(Stroke::new(1.0, BORDER_SUBTLE))
        .rounding(Rounding::same(14.0))
        .inner_margin(Margin::same(16.0))
}

pub fn accent_button(ui: &mut egui::Ui, label: &str, color: Color32) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).color(Color32::WHITE).strong().size(13.0))
        .fill(color)
        .stroke(Stroke::NONE)
        .rounding(Rounding::same(18.0));
    ui.add(btn)
}

pub fn pill_badge(ui: &mut egui::Ui, text: &str, color: Color32) {
    let bg = Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 38);
    egui::Frame::none()
        .fill(bg)
        .stroke(Stroke::new(1.0, Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 120)))
        .rounding(Rounding::same(12.0))
        .inner_margin(Margin::symmetric(9.0, 3.0))
        .show(ui, |ui| {
            ui.label(RichText::new(text).color(color).size(11.5).strong());
        });
}
