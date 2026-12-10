"""Draws bedside's app icons (a crescent moon with sound waves) with Pillow. Run: python tools/make_icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
S = 1024
BG = (11, 16, 32, 255)
MOON = (157, 200, 247, 255)
WAVE = (51, 140, 237, 255)


def draw(maskable: bool) -> Image.Image:
    img = Image.new("RGBA", (S, S), BG)
    d = ImageDraw.Draw(img)
    scale = 0.72 if maskable else 0.9  # keep the art inside the maskable safe zone
    c = S / 2
    r = S * 0.30 * scale
    cx, cy = c - S * 0.10 * scale, c
    # crescent: a disc minus an offset disc
    moon = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(moon)
    md.ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
    off = r * 0.55
    md.ellipse([cx - r + off, cy - r - off * 0.35, cx + r + off, cy + r - off * 0.35], fill=0)
    img.paste(MOON, (0, 0), moon)
    # three sound-wave arcs to the right
    for i, w in enumerate([0.16, 0.26, 0.36]):
        rr = S * w * scale
        box = [cx + r * 0.25 - rr, cy - rr, cx + r * 0.25 + rr, cy + rr]
        d.arc(box, start=-38, end=38, fill=WAVE, width=int(S * 0.028 * scale) + 1)
    return img


def main() -> None:
    OUT.mkdir(exist_ok=True)
    plain = draw(False)
    plain.resize((512, 512), Image.LANCZOS).save(OUT / "icon-512.png")
    plain.resize((192, 192), Image.LANCZOS).save(OUT / "icon-192.png")
    plain.resize((180, 180), Image.LANCZOS).convert("RGB").save(OUT / "apple-touch-icon.png")
    draw(True).resize((512, 512), Image.LANCZOS).save(OUT / "icon-512-maskable.png")
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
