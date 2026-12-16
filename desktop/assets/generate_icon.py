#!/usr/bin/env python3
"""Generate the Open Workspace desktop icon from the service logo.

Source of truth for the motif is public/icons/apps/overview.svg:
blue diagonal gradient (#4285f4 -> #1a56db) rounded square with four
white tiles (opacities 1 / 0.75 / 0.75 / 1) on a 512x512 canvas.

Outputs (next to this script):
  icon.png       512x512 master PNG
  icon.ico       Windows icon, PNG-compressed entries 16..256
  icon-64.rgba   raw 64x64 RGBA raster embedded by src/tray.rs

Requires Pillow. Re-run after changing the logo:
  python3 desktop/assets/generate_icon.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
SS = 4  # supersampling factor for antialiased edges
CANVAS = 512


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def render(size):
    """Render the logo at `size`x`size`, supersampled then downscaled."""
    big = CANVAS * SS
    scale = big / CANVAS

    # Diagonal linear gradient: build small, upscale (linear => exact).
    grad_small = Image.new("RGB", (256, 256))
    grad_small.putdata(
        [lerp((0x42, 0x85, 0xF4), (0x1A, 0x56, 0xDB), (x + y) / 510)
         for y in range(256) for x in range(256)]
    )
    grad = grad_small.resize((big, big), Image.BICUBIC).convert("RGBA")

    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [24 * scale, 24 * scale, 488 * scale - 1, 488 * scale - 1],
        radius=112 * scale, fill=255)
    img.paste(grad, (0, 0), mask)

    tiles = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(tiles)
    for (x, y, opacity) in [(128, 128, 1.0), (272, 128, 0.75),
                            (128, 272, 0.75), (272, 272, 1.0)]:
        d.rounded_rectangle(
            [x * scale, y * scale, (x + 112) * scale - 1, (y + 112) * scale - 1],
            radius=28 * scale, fill=(255, 255, 255, round(255 * opacity)))
    img.alpha_composite(tiles)

    return img.resize((size, size), Image.LANCZOS)


def main():
    master = render(512)
    master.save(HERE / "icon.png")

    sizes = [16, 24, 32, 48, 64, 128, 256]
    # Pillow writes PNG-compressed ICO entries (Windows Vista+ reads them).
    render(256).save(HERE / "icon.ico",
                     sizes=[(s, s) for s in sizes])

    (HERE / "icon-64.rgba").write_bytes(render(64).tobytes())
    print("wrote icon.png, icon.ico, icon-64.rgba in", HERE)


if __name__ == "__main__":
    main()
