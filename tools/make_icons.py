"""Draws bedside's app icons with Pillow: the night's sound as a row of bars (grey quiet, three blues of
snoring) with a small crescent moon above. Run: python tools/make_icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
S = 1024
BG = (11, 16, 32, 255)          # navy, the app's dark ground
MOON = (157, 200, 247, 255)     # epic-snore blue, also the moon
LOUD = (51, 140, 237, 255)
MILD = (27, 100, 190, 255)
SLATE = (77, 88, 116, 255)      # quiet: sound that wasn't snoring

# (x, y, width, height, corner radius, colour) on a 1024 box
BARS = [
    (150, 650, 72, 110, 20, SLATE),
    (250, 540, 72, 220, 20, MILD),
    (350, 400, 72, 360, 20, LOUD),
    (450, 280, 72, 480, 20, MOON),
    (550, 440, 72, 320, 20, LOUD),
    (650, 580, 72, 180, 20, MILD),
    (750, 670, 72, 90, 20, SLATE),
]
# crescent = a disc (centre, radius) minus an offset disc
MOON_DISC = (730, 330, 105)
MOON_CUT = (780, 300, 95)


def draw(scale: float) -> Image.Image:
    """scale < 1 shrinks the art around the centre, to keep it inside a maskable icon's safe zone."""
    img = Image.new("RGBA", (S, S), BG)
    d = ImageDraw.Draw(img)
    f = lambda v: S / 2 + (v - S / 2) * scale
    for x, y, w, h, rad, col in BARS:
        d.rounded_rectangle([f(x), f(y), f(x + w), f(y + h)], radius=rad * scale, fill=col)
    m = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(m)
    cx, cy, r = MOON_DISC
    md.ellipse([f(cx - r), f(cy - r), f(cx + r), f(cy + r)], fill=255)
    cx, cy, r = MOON_CUT
    md.ellipse([f(cx - r), f(cy - r), f(cx + r), f(cy + r)], fill=0)
    img.paste(MOON, (0, 0), m)
    return img


def main() -> None:
    OUT.mkdir(exist_ok=True)
    plain = draw(1.0)
    plain.resize((512, 512), Image.LANCZOS).save(OUT / "icon-512.png")
    plain.resize((192, 192), Image.LANCZOS).save(OUT / "icon-192.png")
    plain.resize((180, 180), Image.LANCZOS).convert("RGB").save(OUT / "apple-touch-icon.png")
    draw(0.78).resize((512, 512), Image.LANCZOS).save(OUT / "icon-512-maskable.png")
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
