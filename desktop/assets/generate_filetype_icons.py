#!/usr/bin/env python3
"""Generate per-file-type Windows icons (.ico) for the .open* formats.

Sources of truth are the SVGs in assets/filetypes/ (one per registered
extension), mirroring the web format icons in public/icons/formats/
(document shape with a folded corner, module colours, Material-style
glyph); the legacy .epdoc/.epsheet/.epslides variants add a grey
"legacy" badge. There is no SVG rasteriser in the build environment,
so — like generate_icon.py — this script redraws the same geometry
with Pillow, reading the gradient colours back out of each SVG so a
colour change in the SVG is picked up on regeneration. If you change
the *geometry* in an SVG, mirror it in draw_glyph() below.

Outputs (assets/filetypes/): one .ico per extension, each with
PNG-compressed entries at 16/24/32/48/64/128/256 px. The .ico files
are installed by installer/windows.iss and also embedded in the exe
(src/filetypes.rs) so the app can self-register associations without
the installer.

Requires Pillow. Re-run after changing an SVG:
  python3 desktop/assets/generate_filetype_icons.py
"""

import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
SRC = HERE / "filetypes"
SS = 4  # supersampling factor for antialiased edges
CANVAS = 512
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

# extension (== svg/ico stem) -> glyph kind; legacy ones get the badge.
FILE_TYPES = {
    "opendocs": ("doc", False),
    "opensheets": ("sheet", False),
    "openslides": ("slide", False),
    "openforms": ("forms", False),
    "openkeep": ("keep", False),
    "opentasks": ("tasks", False),
    "openchat": ("chat", False),
    "openautomate": ("automate", False),
    "openmind": ("mind", False),
    "epdoc": ("doc", True),
    "epsheet": ("sheet", True),
    "epslides": ("slide", True),
}

WHITE = (255, 255, 255, 255)


def hex_rgb(value):
    return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))


def svg_gradient(svg_path):
    """The two gradient stop colours declared in the SVG source."""
    stops = re.findall(r'stop-color="(#[0-9a-fA-F]{6})"', svg_path.read_text())
    if len(stops) != 2:
        sys.exit(f"{svg_path}: expected exactly 2 gradient stops, got {stops}")
    return hex_rgb(stops[0]), hex_rgb(stops[1])


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def line(d, points, s, width):
    """Polyline with round caps/joins (SVG stroke-linecap=round)."""
    pts = [(x * s, y * s) for x, y in points]
    d.line(pts, fill=WHITE, width=round(width * s), joint="curve")
    r = width * s / 2
    for x, y in pts:
        d.ellipse([x - r, y - r, x + r, y + r], fill=WHITE)


def draw_glyph(d, kind, s, colors):
    """White Material-style glyph, coordinates mirroring the SVG
    sources in assets/filetypes/ (512 canvas, `s` = raster scale)."""
    if kind == "doc":
        for x2, y in [(328, 232), (328, 304), (272, 376)]:
            line(d, [(184, y), (x2, y)], s, 30)
    elif kind == "sheet":
        d.rounded_rectangle([176 * s, 208 * s, 336 * s, 384 * s],
                            radius=16 * s, outline=WHITE, width=round(26 * s))
        for y in (267, 326):
            d.line([176 * s, y * s, 336 * s, y * s], fill=WHITE,
                   width=round(22 * s))
        d.line([256 * s, 208 * s, 256 * s, 384 * s], fill=WHITE,
               width=round(22 * s))
    elif kind == "slide":
        d.rounded_rectangle([168 * s, 216 * s, 344 * s, 344 * s],
                            radius=18 * s, outline=WHITE, width=round(26 * s))
        line(d, [(256, 344), (256, 388)], s, 26)
        line(d, [(204, 388), (308, 388)], s, 26)
    elif kind == "forms":
        for x2, y in [(324, 240), (324, 312), (292, 384)]:
            r = 15 * s
            d.ellipse([196 * s - r, y * s - r, 196 * s + r, y * s + r],
                      fill=WHITE)
            line(d, [(236, y), (x2, y)], s, 26)
    elif kind == "keep":
        # Light-bulb outline: circle opening into a screw base.
        d.ellipse([170 * s, 193 * s, 342 * s, 365 * s], outline=WHITE,
                  width=round(26 * s))
        d.rectangle([210 * s, 330 * s, 302 * s, 392 * s],
                    fill=(0, 0, 0, 0))
        line(d, [(210, 349), (210, 377), (302, 377), (302, 349)], s, 26)
        line(d, [(224, 420), (288, 420)], s, 26)
    elif kind == "tasks":
        d.ellipse([164 * s, 208 * s, 348 * s, 392 * s], outline=WHITE,
                  width=round(26 * s))
        line(d, [(212, 302), (244, 334), (306, 266)], s, 28)
    elif kind == "chat":
        d.rounded_rectangle([156 * s, 224 * s, 356 * s, 356 * s],
                            radius=20 * s, outline=WHITE, width=round(26 * s))
        # Speech-bubble tail.
        d.polygon([(208 * s, 348 * s), (208 * s, 394 * s),
                   (262 * s, 348 * s)], fill=WHITE)
        line(d, [(212, 278), (300, 278)], s, 24)
        line(d, [(212, 320), (268, 320)], s, 24)
    elif kind == "automate":
        # Two workflow nodes joined by an S-curve, check in the second.
        line(d, [(196, 232), (252, 232), (296, 276), (296, 316)], s, 26)
        line(d, [(316, 384), (260, 384), (216, 340), (216, 300)], s, 26)
        for cx, cy in [(196, 232), (316, 384)]:
            r = 34 * s
            d.ellipse([cx * s - r, cy * s - r, cx * s + r, cy * s + r],
                      fill=WHITE)
        r = 14 * s
        d.ellipse([196 * s - r, 232 * s - r, 196 * s + r, 232 * s + r],
                  fill=colors[0] + (255,))
        check = [(302, 384), (312, 394), (332, 372)]
        pts = [(x * s, y * s) for x, y in check]
        d.line(pts, fill=colors[1] + (255,), width=round(14 * s),
               joint="curve")
    elif kind == "mind":
        for bx, by in [(188, 244), (324, 244), (188, 364), (324, 364)]:
            line(d, [(256, 304), (bx, by)], s, 22)
            r = 22 * s
            d.ellipse([bx * s - r, by * s - r, bx * s + r, by * s + r], fill=WHITE)
        r = 34 * s
        d.ellipse([256 * s - r, 304 * s - r, 256 * s + r, 304 * s + r], fill=WHITE)
    else:  # pragma: no cover - FILE_TYPES is closed
        raise ValueError(kind)


def draw_legacy_badge(d, s):
    """Grey clock badge (bottom-right), mirroring the legacy SVGs."""
    cx, cy, r = 400 * s, 400 * s, 64 * s
    d.ellipse([cx - r, cy - r, cx + r, cy + r],
              fill=(0x5F, 0x63, 0x68, 255), outline=WHITE,
              width=round(14 * s))
    line(d, [(400, 362), (400, 400), (428, 420)], s, 16)


def render(kind, legacy, colors, size):
    big = CANVAS * SS
    s = big / CANVAS
    grad_small = Image.new("RGB", (256, 256))
    grad_small.putdata(
        [lerp(colors[0], colors[1], (x + y) / 510)
         for y in range(256) for x in range(256)]
    )
    grad = grad_small.resize((big, big), Image.BICUBIC).convert("RGBA")

    # Document shape with folded top-right corner (SVG path
    # M140 40h168l84 84v324a24 24 0 0 1-24 24H140a24 24 0 0 1-24-24V64…).
    mask = Image.new("L", (big, big), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([116 * s, 40 * s, 392 * s, 472 * s],
                         radius=24 * s, fill=255)
    md.polygon([(308 * s, 40 * s), (392 * s, 40 * s), (392 * s, 124 * s)],
               fill=0)

    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    img.paste(grad, (0, 0), mask)

    overlay = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    # Folded corner flap.
    d.polygon([(308 * s, 40 * s), (392 * s, 124 * s), (308 * s, 124 * s)],
              fill=(255, 255, 255, 115))
    draw_glyph(d, kind, s, colors)
    if legacy:
        draw_legacy_badge(d, s)
    img.alpha_composite(overlay)
    return img.resize((size, size), Image.LANCZOS)


def main():
    for stem, (kind, legacy) in FILE_TYPES.items():
        svg = SRC / f"{stem}.svg"
        if not svg.exists():
            sys.exit(f"missing SVG source: {svg}")
        colors = svg_gradient(svg)
        # Pillow writes PNG-compressed ICO entries (Windows Vista+ reads them).
        render(kind, legacy, colors, 256).save(
            SRC / f"{stem}.ico", sizes=[(n, n) for n in ICO_SIZES])
        print(f"wrote {stem}.ico ({kind}{' legacy' if legacy else ''}, "
              f"{colors[0]} -> {colors[1]})")


if __name__ == "__main__":
    main()
