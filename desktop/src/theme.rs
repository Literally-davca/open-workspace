use eframe::egui::{self, Color32, Margin, RichText, Rounding, Stroke, Vec2};

// Material 3 dark palette, close to Google Drive for Desktop.
pub const BG_SHELL: Color32 = Color32::from_rgb(27, 27, 27); // #1B1B1B — web overview --background (dark)
pub const BG_SURFACE: Color32 = Color32::from_rgb(32, 33, 36); // #202124 — web --muted (dark)
pub const BG_CARD: Color32 = Color32::from_rgb(40, 42, 44); // #282A2C cards
pub const BG_ELEVATED: Color32 = Color32::from_rgb(51, 53, 55); // #333537 hover / raised
pub const BORDER_SUBTLE: Color32 = Color32::from_rgb(68, 71, 70); // #444746
pub const TEXT_PRIMARY: Color32 = Color32::from_rgb(227, 227, 227);
pub const TEXT_MUTED: Color32 = Color32::from_rgb(168, 172, 176);
pub const TEXT_FAINT: Color32 = Color32::from_rgb(128, 134, 139);

pub const NAV_ACTIVE_BG: Color32 = Color32::from_rgb(0, 74, 119); // #004A77
pub const NAV_ACTIVE_FG: Color32 = Color32::from_rgb(194, 231, 255); // #C2E7FF

pub const BLUE: Color32 = Color32::from_rgb(168, 199, 250); // #A8C7FA — web --primary (dark)
pub const BLUE_SOLID: Color32 = Color32::from_rgb(26, 115, 232);
pub const GREEN: Color32 = Color32::from_rgb(129, 201, 149);
pub const GREEN_SOLID: Color32 = Color32::from_rgb(52, 168, 83);
pub const AMBER: Color32 = Color32::from_rgb(253, 214, 99);
pub const RED: Color32 = Color32::from_rgb(242, 139, 130);
pub const RED_SOLID: Color32 = Color32::from_rgb(217, 48, 37);
pub const VIOLET: Color32 = Color32::from_rgb(192, 132, 252);
pub const CYAN: Color32 = Color32::from_rgb(103, 232, 249);

pub fn apply_workspace_theme(ctx: &egui::Context) {
    let mut visuals = egui::Visuals::dark();
    visuals.window_fill = BG_SHELL;
    visuals.panel_fill = BG_SHELL;
    visuals.faint_bg_color = BG_CARD;
    visuals.extreme_bg_color = BG_SURFACE;
    visuals.override_text_color = Some(TEXT_PRIMARY);
    visuals.hyperlink_color = BLUE;

    visuals.selection.bg_fill = NAV_ACTIVE_BG;
    visuals.selection.stroke = Stroke::new(1.0_f32, BLUE);

    visuals.widgets.noninteractive.bg_fill = BG_CARD;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, BORDER_SUBTLE);
    visuals.widgets.noninteractive.rounding = Rounding::same(12.0);

    visuals.widgets.inactive.bg_fill = BG_ELEVATED;
    visuals.widgets.inactive.weak_bg_fill = BG_CARD;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, BORDER_SUBTLE);
    visuals.widgets.inactive.rounding = Rounding::same(20.0);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, TEXT_PRIMARY);

    visuals.widgets.hovered.bg_fill = BG_ELEVATED;
    visuals.widgets.hovered.weak_bg_fill = BG_ELEVATED;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, BLUE);
    visuals.widgets.hovered.rounding = Rounding::same(20.0);

    visuals.widgets.active.bg_fill = NAV_ACTIVE_BG;
    visuals.widgets.active.weak_bg_fill = NAV_ACTIVE_BG;
    visuals.widgets.active.rounding = Rounding::same(20.0);

    visuals.widgets.open.bg_fill = BG_ELEVATED;
    visuals.widgets.open.rounding = Rounding::same(12.0);

    let mut style = (*ctx.style()).clone();
    style.visuals = visuals;
    style.spacing.item_spacing = Vec2::new(10.0, 10.0);
    style.spacing.button_padding = Vec2::new(16.0, 9.0);
    style.spacing.interact_size.y = 36.0;
    style.spacing.scroll.bar_width = 8.0;
    use egui::{FontFamily, FontId, TextStyle};
    style.text_styles = [
        (
            TextStyle::Small,
            FontId::new(11.5, FontFamily::Proportional),
        ),
        (TextStyle::Body, FontId::new(13.5, FontFamily::Proportional)),
        (
            TextStyle::Button,
            FontId::new(13.5, FontFamily::Proportional),
        ),
        (
            TextStyle::Heading,
            FontId::new(22.0, FontFamily::Proportional),
        ),
        (
            TextStyle::Monospace,
            FontId::new(12.5, FontFamily::Monospace),
        ),
    ]
    .into();
    ctx.set_style(style);
}

pub fn card() -> egui::Frame {
    egui::Frame::none()
        .fill(BG_CARD)
        .rounding(Rounding::same(20.0))
        .inner_margin(Margin::same(20.0))
}

pub fn surface_card() -> egui::Frame {
    egui::Frame::none()
        .fill(BG_SURFACE)
        .rounding(Rounding::same(20.0))
        .inner_margin(Margin::same(24.0))
}

pub fn primary_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    accent_button(ui, label, BLUE_SOLID)
}

pub fn accent_button(ui: &mut egui::Ui, label: &str, color: Color32) -> egui::Response {
    let btn = egui::Button::new(
        RichText::new(label)
            .color(Color32::WHITE)
            .strong()
            .size(13.5),
    )
    .fill(color)
    .stroke(Stroke::NONE)
    .rounding(Rounding::same(20.0));
    ui.add(btn)
}

pub fn outline_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).color(BLUE).size(13.5))
        .fill(Color32::TRANSPARENT)
        .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE))
        .rounding(Rounding::same(20.0));
    ui.add(btn)
}

pub fn text_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).color(BLUE).size(13.5))
        .fill(Color32::TRANSPARENT)
        .stroke(Stroke::NONE)
        .rounding(Rounding::same(20.0));
    ui.add(btn)
}

pub fn danger_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).color(RED).size(13.5))
        .fill(Color32::TRANSPARENT)
        .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE))
        .rounding(Rounding::same(20.0));
    ui.add(btn)
}

/// Small status pill, e.g. "● Připojeno".
pub fn status_pill(ui: &mut egui::Ui, text: &str, color: Color32) {
    let bg = Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 30);
    egui::Frame::none()
        .fill(bg)
        .stroke(Stroke::new(
            1.0_f32,
            Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 110),
        ))
        .rounding(Rounding::same(14.0))
        .inner_margin(Margin::symmetric(10.0, 4.0))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                let (rect, _) = ui.allocate_exact_size(Vec2::splat(8.0), egui::Sense::hover());
                ui.painter().circle_filled(rect.center(), 4.0, color);
                ui.label(RichText::new(text).color(color).size(12.0).strong());
            });
        });
}

pub fn state_dot(ui: &mut egui::Ui, color: Color32) {
    let (rect, _) = ui.allocate_exact_size(Vec2::splat(10.0), egui::Sense::hover());
    ui.painter().circle_filled(rect.center(), 5.0, color);
}

/// Centred empty-state block with a big muted glyph, title and hint.
pub fn empty_state(ui: &mut egui::Ui, glyph: &str, title: &str, hint: &str) {
    ui.vertical_centered(|ui| {
        ui.add_space(40.0);
        ui.label(RichText::new(glyph).size(38.0).color(TEXT_FAINT));
        ui.add_space(8.0);
        ui.label(RichText::new(title).size(16.0).strong().color(TEXT_PRIMARY));
        ui.add_space(4.0);
        ui.label(RichText::new(hint).size(13.0).color(TEXT_MUTED));
        ui.add_space(40.0);
    });
}

pub fn section_title(ui: &mut egui::Ui, title: &str, subtitle: Option<&str>) {
    ui.label(RichText::new(title).size(17.0).strong().color(TEXT_PRIMARY));
    if let Some(sub) = subtitle {
        ui.add_space(2.0);
        ui.label(RichText::new(sub).size(12.5).color(TEXT_MUTED));
    }
}

/// The service logo: rounded blue tile with four white squares, matching
/// public/icons/apps/overview.svg used by the web overview header.
pub fn logo(ui: &mut egui::Ui, size: f32) {
    let (rect, _) = ui.allocate_exact_size(Vec2::splat(size), egui::Sense::hover());
    let painter = ui.painter();
    // Vertical gradient approximation of the SVG linearGradient.
    let top = Color32::from_rgb(66, 133, 244);
    let bottom = Color32::from_rgb(26, 86, 219);
    let steps = 16;
    for i in 0..steps {
        let t = i as f32 / steps as f32;
        let c = Color32::from_rgb(
            (top.r() as f32 + (bottom.r() as f32 - top.r() as f32) * t) as u8,
            (top.g() as f32 + (bottom.g() as f32 - top.g() as f32) * t) as u8,
            (top.b() as f32 + (bottom.b() as f32 - top.b() as f32) * t) as u8,
        );
        let y0 = rect.top() + rect.height() * i as f32 / steps as f32;
        let y1 = rect.top() + rect.height() * (i + 1) as f32 / steps as f32;
        painter.rect_filled(
            egui::Rect::from_min_max(egui::pos2(rect.left(), y0), egui::pos2(rect.right(), y1 + 0.5)),
            if i == 0 || i == steps - 1 { size * 0.22 } else { 0.0 },
            c,
        );
    }
    let cell = size * 0.219;
    let gap = size * 0.062;
    let start = rect.min + Vec2::splat(size * 0.25);
    for (row, col, alpha) in [(0, 0, 255u8), (0, 1, 191), (1, 0, 191), (1, 1, 255)] {
        let min = start + Vec2::new(col as f32 * (cell + gap), row as f32 * (cell + gap));
        painter.rect_filled(
            egui::Rect::from_min_size(min, Vec2::splat(cell)),
            size * 0.055,
            Color32::from_rgba_unmultiplied(255, 255, 255, alpha),
        );
    }
}
