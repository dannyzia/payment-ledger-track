#!/usr/bin/env python3
"""
Generate the dp Ledger Track brand assets: Android launcher icons, adaptive layers,
splash screens, web/PWA icons and the 1200x630 link-preview image.

Sources (all in docs/Images/dp/New):
  Launcher Icon.webp        blue tile, dp mark only, 2048x2048  -> background colour
  Launcher Icon_light.webp  navy dp mark on white, 1024x1024    -> foreground mark (alpha)
  SplashScreen.webp         dark blue art, dp + "Ledger Track"  -> logo group, splash, preview

Colours are sampled from the images, never guessed:
  blue #47C6FD, navy #0D1B32, dark blue #004E98

Run from the repository root:  python3 scripts/generate-android-assets.py
It is idempotent: it overwrites the same outputs each time.

Why this script instead of @capacitor/assets: that tool emits 48-192 px adaptive layers
with a 16.7% inset on both the foreground and the background, which leaves a transparent
border around the blue background and shrinks the mark under the circular mask.
"""

from __future__ import annotations

import glob
import os

from PIL import Image, ImageDraw

# Paths are resolved from the repository root, not the caller's working directory:
# scripts/build-android.sh runs this from apps/web.
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT)

SRC = "docs/Images/dp/New"
WEB = "apps/web"
RES = f"{WEB}/android/app/src/main/res"

BLUE = (71, 198, 253)  # Launcher Icon.webp
NAVY = (13, 27, 50)  # Launcher Icon_light.webp
DARK = (0, 78, 152)  # SplashScreen.webp
YELLOW = (255, 200, 20)

# mark occupies ~66% of the source tile; Android's circular mask keeps ~61%, so 56% stays safe
ADAPTIVE_MARK_W = 0.56
LEGACY_MARK_W = 0.66
ROUND_MARK_W = 0.60
WEB_MARK_W = 0.80
WEB_SAFE_MARK_W = 0.60  # inside the 80% maskable safe zone


def load_sources():
    tile = Image.open(f"{SRC}/Launcher Icon.webp").convert("RGB")
    light = Image.open(f"{SRC}/Launcher Icon_light.webp").convert("RGB")
    splash = Image.open(f"{SRC}/SplashScreen.webp").convert("RGB")
    return tile, light, splash


def mark_layer(light: Image.Image) -> Image.Image:
    """The dp mark as fixed-navy alpha, so no white fringe survives the cut."""
    grey = light.convert("L")
    navy_lum = int(0.299 * NAVY[0] + 0.587 * NAVY[1] + 0.114 * NAVY[2])
    alpha = grey.point(lambda p: max(0, min(255, int((255 - p) * 255 / (255 - navy_lum)))))
    layer = Image.new("RGBA", light.size, NAVY + (0,))
    layer.putalpha(alpha)
    box = layer.getchannel("A").point(lambda p: 255 if p > 40 else 0).getbbox()
    return layer.crop(box)


def place(mark: Image.Image, size: int, frac_w: float, bg=None) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (bg or (0, 0, 0)) + (255,) if bg else (0, 0, 0, 0))
    if bg is None:
        canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    w = int(size * frac_w)
    h = int(w * mark.size[1] / mark.size[0])
    small = mark.resize((w, h), Image.LANCZOS)
    canvas.alpha_composite(small, ((size - w) // 2, (size - h) // 2))
    return canvas


def round_icon(mark: Image.Image, size: int, frac_w: float) -> Image.Image:
    base = Image.new("RGBA", (size, size), BLUE + (255,))
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
    base.putalpha(mask.resize((size, size), Image.LANCZOS))
    w = int(size * frac_w)
    h = int(w * mark.size[1] / mark.size[0])
    base.alpha_composite(mark.resize((w, h), Image.LANCZOS), ((size - w) // 2, (size - h) // 2))
    return base


def logo_group(splash: Image.Image) -> Image.Image:
    """Crop dp + 'Ledger Track' + underline. Bounds measured from the artwork."""
    return splash.crop((204, 949, 1338, 1776))


def compose(W: int, H: int, group: Image.Image, frac: float, path: str, cap: float = 0.86):
    canvas = Image.new("RGB", (W, H), DARK)
    gw = int(W * frac)
    gh = int(gw * group.size[1] / group.size[0])
    if gh > int(H * cap):
        gh = int(H * cap)
        gw = int(gh * group.size[0] / group.size[1])
    canvas.paste(group.resize((gw, gh), Image.LANCZOS), ((W - gw) // 2, (H - gh) // 2))
    # The art is flat brand colour, so a 256-colour palette is visually identical and
    # keeps the 24 splash PNGs from adding ~2 MB to the APK.
    canvas.quantize(colors=256, method=Image.Quantize.MEDIANCUT).save(path, optimize=True)


def main() -> None:
    tile, light, splash = load_sources()
    mark = mark_layer(light)

    # 1. Adaptive icon layers: 108dp canvas at every density.
    densities = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}
    for name, size in densities.items():
        out = f"{RES}/mipmap-{name}"
        os.makedirs(out, exist_ok=True)
        place(mark, size, ADAPTIVE_MARK_W).save(f"{out}/ic_launcher_foreground.png")
        Image.new("RGBA", (size, size), BLUE + (255,)).save(f"{out}/ic_launcher_background.png")

    # 2. Legacy square and round icons.
    for name, size in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
        out = f"{RES}/mipmap-{name}"
        os.makedirs(out, exist_ok=True)
        place(mark, size, LEGACY_MARK_W, bg=BLUE).convert("RGB").save(f"{out}/ic_launcher.png")
        round_icon(mark, size, ROUND_MARK_W).convert("RGB").save(f"{out}/ic_launcher_round.png")

    # 3. Adaptive icon XML. No insets: the layers are already sized for the 108dp canvas.
    for xml_name, fg in (
        ("ic_launcher.xml", "ic_launcher_foreground"),
        ("ic_launcher_round.xml", "ic_launcher_foreground"),
    ):
        os.makedirs(f"{RES}/mipmap-anydpi-v26", exist_ok=True)
        with open(f"{RES}/mipmap-anydpi-v26/{xml_name}", "w", encoding="utf-8") as fh:
            fh.write(
                '<?xml version="1.0" encoding="utf-8"?>\n'
                '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                "    <background android:drawable=\"@mipmap/ic_launcher_background\" />\n"
                f'    <foreground android:drawable="@mipmap/{fg}" />\n'
                "</adaptive-icon>\n"
            )

    # 4. Splash screens: logo group on the dark blue, at every existing size.
    group = logo_group(splash)
    group.save(f"{WEB}/static/images/brand-logo-group.png")
    for path in glob.glob(f"{RES}/**/splash.png", recursive=True):
        w, h = Image.open(path).size
        frac = 0.40 if w >= h else 0.62
        compose(w, h, group, frac, path, cap=0.62)

    # 5. System splash icon (Android 12+ / core-splashscreen): the mark from the splash art,
    #    with the dark-blue plate made transparent so only the mark shows on the splash
    #    background. Alpha comes from the distance to DARK; colours are kept, so the navy
    #    strokes, the light-blue halo and the white eyes survive the cut.
    crop = splash.crop((206, 951, 1332, 1498)).convert("RGB")
    splash_mark = crop.convert("RGBA")
    px = crop.load()
    mask = Image.new("L", crop.size, 0)
    mp = mask.load()
    for y in range(crop.size[1]):
        for x in range(crop.size[0]):
            r, g, b = px[x, y]
            d = abs(r - DARK[0]) + abs(g - DARK[1]) + abs(b - DARK[2])
            mp[x, y] = 0 if d <= 18 else 255 if d > 70 else int((d - 18) * 255 / 52)
    splash_mark.putalpha(mask)
    for name, size in {"mdpi": 120, "hdpi": 180, "xhdpi": 240, "xxhdpi": 360, "xxxhdpi": 480}.items():
        out = f"{RES}/drawable-{name}"
        os.makedirs(out, exist_ok=True)
        splash_mark.resize((size, size), Image.LANCZOS).save(f"{out}/ic_splash_logo.png")
    splash_mark.resize((480, 480), Image.LANCZOS).save("/tmp/ic_splash_logo_preview.png")

    # 6. Web, PWA and apple-touch icons.
    os.makedirs(f"{WEB}/static/icons", exist_ok=True)
    place(mark, 512, WEB_MARK_W, bg=BLUE).convert("RGB").save(f"{WEB}/static/icons/icon-512.png")
    place(mark, 192, WEB_MARK_W, bg=BLUE).convert("RGB").save(f"{WEB}/static/icons/icon-192.png")
    place(mark, 512, WEB_SAFE_MARK_W, bg=BLUE).convert("RGB").save(
        f"{WEB}/static/icons/icon-512-maskable.png"
    )
    place(mark, 192, WEB_SAFE_MARK_W, bg=BLUE).convert("RGB").save(
        f"{WEB}/static/icons/icon-192-maskable.png"
    )
    place(mark, 180, 0.76, bg=BLUE).convert("RGB").save(f"{WEB}/static/icons/apple-touch-icon.png")
    place(mark, 64, 0.84, bg=BLUE).convert("RGB").save(f"{WEB}/static/favicon.png")

    # 7. Committed capacitor-assets sources (used by other tooling; the build does not need them).
    place(mark, 1024, ADAPTIVE_MARK_W).save(f"{WEB}/assets/icon-foreground.png")
    Image.new("RGBA", (1024, 1024), BLUE + (255,)).save(f"{WEB}/assets/icon-background.png")
    place(mark, 1024, LEGACY_MARK_W, bg=BLUE).convert("RGB").save(f"{WEB}/assets/icon.png")
    compose(2732, 2732, group, 0.44, f"{WEB}/assets/splash.png")
    compose(2732, 2732, group, 0.44, f"{WEB}/assets/splash-dark.png")

    # 8. Link preview (og:image / twitter:image).
    os.makedirs(f"{WEB}/static/images", exist_ok=True)
    compose(1200, 630, group, 0.46, f"{WEB}/static/images/og-preview.png")

    print(
        "brand assets written:"
        f"\n  mark {mark.size}, logo group {group.size}"
        f"\n  adaptive layers 108-432 px, legacy 48-192 px, splash screens regenerated"
        f"\n  colours: blue #{BLUE[0]:02X}{BLUE[1]:02X}{BLUE[2]:02X}"
        f" navy #{NAVY[0]:02X}{NAVY[1]:02X}{NAVY[2]:02X}"
        f" dark #{DARK[0]:02X}{DARK[1]:02X}{DARK[2]:02X}"
    )


if __name__ == "__main__":
    main()
