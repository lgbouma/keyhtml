#!/usr/bin/env python3
"""Regenerate the iPhone app icon from the shapes of the desktop icon (desktop/build/icon.svg): a slide
on a stand with a yellow title bar and </> on it. Requires Pillow.

iOS wants a square without transparency and rounds the corners itself, so the dark background fills
the whole picture here and the drawing is a little larger than on the Mac icon. Drawn at 2x and
downsampled for smooth edges.
"""
import os

from PIL import Image, ImageDraw, ImageFilter

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "Keyhtml", "Resources",
                   "Assets.xcassets", "AppIcon.appiconset", "icon-1024.png")
S = 2048           # working size
K = 1.22           # the drawing, scaled about the centre of the 1024 design
YELLOW = (250, 226, 50)
WHITE = (255, 255, 255)
GREY = (169, 169, 169)


def p(x, y):
    """A point of the 1024 design, enlarged about its centre, in working pixels."""
    return ((x - 512) * K + 512) * S / 1024, ((y - 512 + 10) * K + 512) * S / 1024


def w(v):
    return v * K * S / 1024


def stroke(draw, points, width, colour):
    pts = [p(*q) for q in points]
    draw.line(pts, fill=colour, width=int(round(w(width))), joint="curve")
    r = w(width) / 2
    for x, y in (pts[0], pts[-1]):
        draw.ellipse([x - r, y - r, x + r, y + r], fill=colour)


def main():
    img = Image.new("RGB", (S, S))
    top, bottom = (58, 58, 64), (18, 18, 20)
    px = img.load()
    for y in range(S):
        t = y / (S - 1)
        c = tuple(int(round(top[i] + (bottom[i] - top[i]) * t)) for i in range(3))
        for x in range(S):
            px[x, y] = c

    # the slide, with a soft shadow under it
    x0, y0 = p(212, 304)
    x1, y1 = p(812, 642)
    shadow = Image.new("L", (S, S), 0)
    ImageDraw.Draw(shadow).rounded_rectangle([x0, y0 + w(14), x1, y1 + w(14)], radius=w(20), fill=115)
    shadow = shadow.filter(ImageFilter.GaussianBlur(w(18)))
    img.paste((0, 0, 0), (0, 0), shadow)
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([x0, y0, x1, y1], radius=w(20), fill=(4, 4, 5), outline=(60, 60, 64), width=int(round(w(4))))

    draw.rounded_rectangle([*p(268, 356), *p(568, 390)], radius=w(8), fill=YELLOW)
    stroke(draw, [(430, 452), (366, 512), (430, 572)], 26, WHITE)
    stroke(draw, [(594, 452), (658, 512), (594, 572)], 26, WHITE)
    stroke(draw, [(540, 440), (484, 584)], 26, YELLOW)
    stroke(draw, [(512, 646), (512, 720)], 22, GREY)
    stroke(draw, [(412, 742), (612, 742)], 22, GREY)

    img.resize((1024, 1024), Image.LANCZOS).save(OUT)
    print("wrote", os.path.normpath(OUT))


if __name__ == "__main__":
    main()
