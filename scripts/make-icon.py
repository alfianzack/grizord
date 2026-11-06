"""Renders the Grid Agent icon to desktop/build/icon.png and icon.ico.

Pillow cannot read SVG, so the shapes of desktop/build/icon.svg are drawn
again here, on the same 512 grid. Change both together.

    python scripts/make-icon.py
"""
from pathlib import Path
from PIL import Image, ImageDraw

BG, MUTED, ACCENT = '#121c30', '#335a96', '#5b9dff'
SS = 4  # supersampling factor, for smooth edges
OUT = Path(__file__).resolve().parent.parent / 'desktop' / 'build'


def s(v: float) -> int:
    return round(v * SS)


def dot(d: ImageDraw.ImageDraw, x: float, y: float, r: float, fill: str) -> None:
    d.ellipse([s(x - r), s(y - r), s(x + r), s(y + r)], fill=fill)


def stroke(d: ImageDraw.ImageDraw, pts: list[tuple[float, float]], w: float, fill: str) -> None:
    """A polyline with round caps and joins, as SVG draws it."""
    for a, b in zip(pts, pts[1:]):
        d.line([(s(a[0]), s(a[1])), (s(b[0]), s(b[1]))], fill=fill, width=s(w))
    for x, y in pts:
        dot(d, x, y, w / 2, fill)


def render() -> Image.Image:
    img = Image.new('RGBA', (s(512), s(512)), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, s(512) - 1, s(512) - 1], radius=s(112), fill=BG)
    for y in (136, 376):
        for x in (136, 256, 376):
            dot(d, x, y, 22, MUTED)
    stroke(d, [(118, 196), (194, 256), (118, 316)], 36, ACCENT)
    stroke(d, [(250, 316), (394, 316)], 36, ACCENT)
    return img.resize((512, 512), Image.LANCZOS)


if __name__ == '__main__':
    icon = render()
    icon.save(OUT / 'icon.png')
    icon.save(OUT / 'icon.ico', sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])
    print('wrote', OUT / 'icon.png', 'and', OUT / 'icon.ico')
