#!/usr/bin/env python3
"""
Generate the dp Ledger Track brand assets from the approved artwork.

Sources (copies in apps/web/assets/brand; originals stay in docs/Images/dp):
  icon-source.webp    118fc040…  blue rounded tile: dp mark + yellow wordmark
  splash-source.webp  14fba641…  dark blue splash: dp + wordmark + loading bar + version
  logo-source.webp    8de10681…  the same logo on white

Outputs
  Android  adaptive icon layers (108 dp), legacy + round icons, splash screens,
           Android 12 system-splash icon
  Web      favicon, apple-touch icon, 192/512 and maskable PWA icons, site logo,
           link-preview image (1200x630)

Colours are sampled, never guessed: the blue is the mode of the icon tile, the dark
blue the mode of the splash art. Run from anywhere:  python3 scripts/generate-android-assets.py
"""

from __future__ import annotations

import glob
import os
from collections import Counter

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT)

SRC = "apps/web/assets/brand"
WEB = "apps/web"
RES = f"{WEB}/android/app/src/main/res"

ICON_SRC = f"{SRC}/icon-source.webp"
SPLASH_SRC = f"{SRC}/splash-source.webp"
LOGO_SRC = f"{SRC}/logo-source.webp"

# box of the dp mark inside icon-source.webp (2048x2048), measured from the art
TILE_MARK_BOX = (535, 330, 1511, 960)
# box of the dp mark inside splash-source.webp (1530x2720)
SPLASH_MARK_BOX = (219, 887, 1310, 1560)
# logo group inside splash-source.webp: mark + yellow wordmark + underline, no loader,
# no version footer
SPLASH_GROUP_BOX = (205, 873, 1334, 1772)
# logo on white inside logo-source.webp (2048x2048)
LOGO_BOX = (549, 673, 1515, 1361)

ADAPTIVE_MARK_W = 0.56  # 66% source mark, scaled down ~15%: the 61% circular mask keeps it whole
LEGACY_MARK_W = 0.66
ROUND_MARK_W = 0.60
WEB_MARK_W = 0.80
WEB_SAFE_MARK_W = 0.60


def mode_colour(im: Image.Image, box=None) -> tuple[int, int, int]:
    crop = im.crop(box) if box else im
    small = crop.resize((160, 160))
    return Counter(small.getdata()).most_common(1)[0][0]


def lumin(r: int, g: int, b: int) -> float:
    return 0.299 * r + 0.587 * g + 0.114 * b


def mark_alpha(crop: Image.Image, navy: tuple[int, int, int], bg_lum: float) -> Image.Image:
    """Fixed-colour mark with alpha from darkness, so no halo and no fringe.

    Both source marks sit on a light or mid blue plate; every pixel far from the plate
    colour becomes blue (the bowl interiors and eyes), every dark pixel becomes the mark.
    """
    px = crop.load()
    w, h = crop.size
    out = Image.new("RGBA", (w, h), navy + (0,))
    alpha = Image.new("L", (w, h), 0)
    ap = alpha.load()
    lo = 70.0  # fully opaque below this luminance
    hi = bg_lum - 10.0  # fully transparent at the plate colour
    for y in range(h):
        for x in range(w):
            l = lumin(*px[x, y])
            if l <= lo:
                ap[x, y] = 255
            elif l >= hi:
                ap[x, y] = 0
            else:
                ap[x, y] = int((hi - l) * 255 / (hi - lo))
    out.putalpha(alpha)
    box = alpha.point(lambda p: 255 if p > 40 else 0).getbbox()
    return out.crop(box)


def place(mark: Image.Image, size: int, frac_w: float, bg=None) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (bg + (255,)) if bg else (0, 0, 0, 0))
    w = int(size * frac_w)
    h = int(w * mark.size[1] / mark.size[0])
    canvas.alpha_composite(mark.resize((w, h), Image.LANCZOS), ((size - w) // 2, (size - h) // 2))
    return canvas


def round_icon(mark: Image.Image, size: int, frac_w: float, blue) -> Image.Image:
    base = Image.new("RGBA", (size, size), blue + (255,))
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
    base.putalpha(mask.resize((size, size), Image.LANCZOS))
    w = int(size * frac_w)
    h = int(w * mark.size[1] / mark.size[0])
    base.alpha_composite(mark.resize((w, h), Image.LANCZOS), ((size - w) // 2, (size - h) // 2))
    return base


def cut_out_white(im: Image.Image) -> Image.Image:
    """Make the white page transparent by flooding from the border only.

    The eyes inside the two bowls are enclosed, so the flood cannot reach them and they
    stay white — which is what the login page and the dark theme need.
    """
    rgb = im.convert("RGB")
    w, h = rgb.size
    out = rgb.convert("RGBA")
    px = rgb.load()
    alpha = Image.new("L", (w, h), 255)
    ap = alpha.load()
    stack = [(x, 0) for x in range(w)] + [(x, h - 1) for x in range(w)]
    stack += [(0, y) for y in range(h)] + [(w - 1, y) for y in range(h)]
    seen = bytearray(w * h)
    while stack:
        x, y = stack.pop()
        if x < 0 or y < 0 or x >= w or y >= h:
            continue
        i = y * w + x
        if seen[i]:
            continue
        seen[i] = 1
        r, g, b = px[x, y]
        if min(r, g, b) < 238:
            continue
        ap[x, y] = 0
        stack.extend(((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)))
    out.putalpha(alpha)
    return out


def compose(W: int, H: int, group: Image.Image, frac: float, path: str, bg, cap=0.86):
    canvas = Image.new("RGB", (W, H), bg)
    gw = int(W * frac)
    gh = int(gw * group.size[1] / group.size[0])
    if gh > int(H * cap):
        gh = int(H * cap)
        gw = int(gh * group.size[0] / group.size[1])
    canvas.paste(group.resize((gw, gh), Image.LANCZOS), ((W - gw) // 2, (H - gh) // 2))
    canvas.quantize(colors=256, method=Image.Quantize.MEDIANCUT).save(path, optimize=True)
    return canvas


def main() -> None:
    icon_art = Image.open(ICON_SRC).convert("RGB")
    splash_art = Image.open(SPLASH_SRC).convert("RGB")
    logo_art = Image.open(LOGO_SRC).convert("RGB")

    # 1. Sampled colours.
    blue = mode_colour(icon_art, (int(icon_art.size[0] * 0.10), int(icon_art.size[1] * 0.10),
                                  int(icon_art.size[0] * 0.90), int(icon_art.size[1] * 0.92)))
    dark = mode_colour(splash_art)
    tile_mark = icon_art.crop(TILE_MARK_BOX)
    # The mark colour is the mode of the DARK pixels; the plain mode of the crop is the plate.
    dark_px = [p for p in tile_mark.getdata() if lumin(*p) < 100]
    navy = Counter(dark_px).most_common(1)[0][0]

    # 2. The mark, cut from the tile.
    mark = mark_alpha(tile_mark, navy, lumin(*blue))

    # 3. Adaptive layers at every density, no inset.
    for name, size in {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}.items():
        out = f"{RES}/mipmap-{name}"
        os.makedirs(out, exist_ok=True)
        place(mark, size, ADAPTIVE_MARK_W).save(f"{out}/ic_launcher_foreground.png")
        Image.new("RGBA", (size, size), blue + (255,)).save(f"{out}/ic_launcher_background.png")

    # 4. Legacy square and round icons.
    for name, size in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
        out = f"{RES}/mipmap-{name}"
        place(mark, size, LEGACY_MARK_W, bg=blue).convert("RGB").save(f"{out}/ic_launcher.png")
        round_icon(mark, size, ROUND_MARK_W, blue).convert("RGB").save(
            f"{out}/ic_launcher_round.png"
        )

    # 5. Adaptive icon XML (no insets: the layers are already 108 dp).
    os.makedirs(f"{RES}/mipmap-anydpi-v26", exist_ok=True)
    for name in ("ic_launcher.xml", "ic_launcher_round.xml"):
        with open(f"{RES}/mipmap-anydpi-v26/{name}", "w", encoding="utf-8") as fh:
            fh.write(
                '<?xml version="1.0" encoding="utf-8"?>\n'
                '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '    <background android:drawable="@mipmap/ic_launcher_background" />\n'
                '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
                "</adaptive-icon>\n"
            )

    # 6. Splash screens: logo group on the sampled dark blue, at every existing size.
    group = splash_art.crop(SPLASH_GROUP_BOX)
    group.save(f"{WEB}/static/images/brand-logo-group.png")
    for path in glob.glob(f"{RES}/**/splash.png", recursive=True):
        w, h = Image.open(path).size
        compose(w, h, group, 0.40 if w >= h else 0.58, path, dark, cap=0.60)

    # 7. Android 12 system splash icon: the mark from the splash art, plate removed.
    smark = splash_art.crop(SPLASH_MARK_BOX)
    smark_px = smark.load()
    for name, size in {"mdpi": 120, "hdpi": 180, "xhdpi": 240, "xxhdpi": 360, "xxxhdpi": 480}.items():
        out = f"{RES}/drawable-{name}"
        os.makedirs(out, exist_ok=True)
        rgba = smark.convert("RGBA")
        alpha = Image.new("L", smark.size, 0)
        ap = alpha.load()
        for y in range(smark.size[1]):
            for x in range(smark.size[0]):
                r, g, b = smark_px[x, y]
                d = abs(r - dark[0]) + abs(g - dark[1]) + abs(b - dark[2])
                ap[x, y] = 0 if d <= 26 else 255 if d > 90 else int((d - 26) * 255 / 64)
        rgba.putalpha(alpha)
        rgba.resize((size, size), Image.LANCZOS).save(f"{out}/ic_splash_logo.png")

    # 8. Web, PWA and apple-touch icons.
    os.makedirs(f"{WEB}/static/icons", exist_ok=True)
    place(mark, 512, WEB_MARK_W, bg=blue).convert("RGB").save(f"{WEB}/static/icons/icon-512.png")
    place(mark, 192, WEB_MARK_W, bg=blue).convert("RGB").save(f"{WEB}/static/icons/icon-192.png")
    place(mark, 512, WEB_SAFE_MARK_W, bg=blue).convert("RGB").save(
        f"{WEB}/static/icons/icon-512-maskable.png"
    )
    place(mark, 192, WEB_SAFE_MARK_W, bg=blue).convert("RGB").save(
        f"{WEB}/static/icons/icon-192-maskable.png"
    )
    place(mark, 180, 0.76, bg=blue).convert("RGB").save(f"{WEB}/static/icons/apple-touch-icon.png")
    place(mark, 64, 0.84, bg=blue).convert("RGB").save(f"{WEB}/static/favicon.png")
    for size in (48, 72):
        place(mark, size, 0.84, bg=blue).convert("RGB").save(f"/tmp/icon-{size}.png")

    # 9. Site logo from the white-background artwork: opaque and transparent.
    logo = logo_art.crop(LOGO_BOX)
    logo.save(f"{WEB}/static/images/brand-logo.png")
    cut_out_white(logo).save(f"{WEB}/static/images/brand-logo-transparent.png")

    # 10. Link preview.
    compose(1200, 630, group, 0.46, f"{WEB}/static/images/og-preview.png", dark)

    # 11. Legacy capacitor-assets sources, kept in step.
    place(mark, 1024, ADAPTIVE_MARK_W).save(f"{WEB}/assets/icon-foreground.png")
    Image.new("RGBA", (1024, 1024), blue + (255,)).save(f"{WEB}/assets/icon-background.png")
    place(mark, 1024, LEGACY_MARK_W, bg=blue).convert("RGB").save(f"{WEB}/assets/icon.png")
    compose(2732, 2732, group, 0.44, f"{WEB}/assets/splash.png", dark)
    compose(2732, 2732, group, 0.44, f"{WEB}/assets/splash-dark.png", dark)

    print(
        "brand assets written"
        f"\n  blue #{blue[0]:02X}{blue[1]:02X}{blue[2]:02X} (mode of the icon tile)"
        f"\n  navy #{navy[0]:02X}{navy[1]:02X}{navy[2]:02X} (the mark)"
        f"\n  dark #{dark[0]:02X}{dark[1]:02X}{dark[2]:02X} (mode of the splash art)"
        f"\n  mark {mark.size}, splash mark {smark.size}, logo group {group.size}"
    )


if __name__ == "__main__":
    main()
