#!/usr/bin/env python3
"""
Generuje ikony aplikacji (pulpu / home screen) w folderze icons/.

Projekt: granatowe tlo (jak aplikacja) + pomaranczowa drukarka 3D z dysza
i drukowanym przedmiotem na stole. Rysowane jest w 2048x2048 i skalowane
w dol, wiec krawedzie sa wygladzone w kazdym rozmiarze.

Uzycie:  python3 tools/make_icons.py   (wymaga Pillow)
"""
import pathlib

from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
SS = 2048  # rozmiar rysowania (supersampling)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def background(size):
    top = (36, 49, 94)      # #24315e
    bottom = (13, 17, 32)   # #0d1120
    img = Image.new("RGB", (size, size), top)
    d = ImageDraw.Draw(img)
    for y in range(size):
        d.line([(0, y), (size, y)], fill=lerp(top, bottom, y / size))
    return img


def draw_design(size):
    """Zwraca obraz projektu (drukarke) na przezroczystym tle, w rozmiarze size."""
    k = size / 1024.0  # wspolrzedne ponizej w układzie 1024x1024

    def R(x0, y0, x1, y1, **kw):
        d.rounded_rectangle([x0 * k, y0 * k, x1 * k, y1 * k], **kw)

    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    ORANGE = (255, 122, 26, 255)
    ORANGE_LT = (255, 176, 103, 255)
    WHITE = (238, 241, 248, 255)
    DARK = (43, 53, 80, 255)
    BED = (52, 68, 110, 255)
    BED_TOP = (84, 106, 160, 255)

    # kolumny ramy
    d.rectangle([238 * k, 250 * k, 294 * k, 720 * k], fill=ORANGE)
    d.rectangle([730 * k, 250 * k, 786 * k, 720 * k], fill=ORANGE)
    # belka gorna
    R(196, 196, 828, 292, radius=38 * k, fill=ORANGE)
    # szpula filamentu na belce (prawa strona)
    d.ellipse([664 * k, 208 * k, 736 * k, 280 * k], outline=DARK, width=int(13 * k))
    d.ellipse([692 * k, 236 * k, 708 * k, 252 * k], fill=DARK)
    # ekranik po lewej
    R(232, 222, 332, 268, radius=10 * k, fill=(16, 23, 40, 255))
    d.ellipse([252 * k, 236 * k, 270 * k, 254 * k], fill=(61, 214, 140, 255))
    d.rectangle([282 * k, 240 * k, 314 * k, 250 * k], fill=ORANGE_LT)

    # wozek z glowica
    R(416, 290, 608, 394, radius=26 * k, fill=WHITE)
    d.rectangle([476 * k, 394 * k, 548 * k, 444 * k], fill=DARK)
    d.polygon([(476 * k, 444 * k), (548 * k, 444 * k), (512 * k, 514 * k)], fill=DARK)
    d.polygon([(497 * k, 482 * k), (527 * k, 482 * k), (512 * k, 514 * k)], fill=ORANGE)

    # nitka filamentu z dyszy do przedmiotu
    d.line([(512 * k, 514 * k), (512 * k, 578 * k)], fill=(255, 217, 176, 255), width=max(2, int(10 * k)))

    # drukowany przedmiot (szescian izometryczny) na stole
    d.polygon([(512 * k, 568 * k), (612 * k, 614 * k), (512 * k, 660 * k), (412 * k, 614 * k)], fill=ORANGE_LT)
    d.polygon([(412 * k, 614 * k), (512 * k, 660 * k), (512 * k, 718 * k), (412 * k, 672 * k)], fill=(232, 100, 12, 255))
    d.polygon([(512 * k, 660 * k), (612 * k, 614 * k), (612 * k, 672 * k), (512 * k, 718 * k)], fill=(200, 80, 8, 255))

    # stol (bed)
    R(168, 716, 856, 800, radius=30 * k, fill=BED)
    R(168, 716, 856, 750, radius=30 * k, fill=BED_TOP)
    d.rectangle([168 * k, 736 * k, 856 * k, 750 * k], fill=BED_TOP)
    d.rectangle([196 * k, 764 * k, 828 * k, 780 * k], fill=ORANGE)
    # nozki
    d.rectangle([240 * k, 800 * k, 300 * k, 834 * k], fill=DARK)
    d.rectangle([724 * k, 800 * k, 784 * k, 834 * k], fill=DARK)
    return img


def make_icon(size, maskable=False):
    design = draw_design(SS)
    if maskable:
        inner = int(SS * 0.80)  # bezpieczna strefa maskable (Android adaptive)
        design = design.resize((inner, inner), Image.LANCZOS)
        canvas = background(SS).convert("RGBA")
        off = (SS - inner) // 2
        canvas.alpha_composite(design, (off, off))
        return canvas.convert("RGB").resize((size, size), Image.LANCZOS)
    canvas = background(SS).convert("RGBA")
    canvas.alpha_composite(design)
    return canvas.convert("RGB").resize((size, size), Image.LANCZOS)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    outputs = [
        ("apple-touch-icon.png", make_icon(180)),
        ("icon-192.png", make_icon(192)),
        ("icon-512.png", make_icon(512)),
        ("icon-maskable-512.png", make_icon(512, maskable=True)),
        ("favicon-32.png", make_icon(32)),
        ("favicon-16.png", make_icon(16)),
    ]
    for name, img in outputs:
        img.save(OUT / name, optimize=True)
        print("icons/" + name, img.size, img.mode)
    # favicon.ico wielorozmiarowy
    base = make_icon(48)
    base.save(OUT / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])
    print("icons/favicon.ico")


if __name__ == "__main__":
    main()
