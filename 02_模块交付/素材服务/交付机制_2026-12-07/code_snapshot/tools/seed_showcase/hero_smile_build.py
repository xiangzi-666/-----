"""hero_smile — 32x32 chibi expression, 2 frames (open / blink).

Run through asset-service:
  POST /assets/character  {source: build_script, output_dir: expressions/hero_smile}
"""
from pixelstudio import Sprite

OUT = "#1a1c2c"
SKIN = "#ffcd75"
SKIN2 = "#ef9e9a"
HAIR = "#b13e53"
WHITE = "#f4f4f4"
MOUTH = "#8f563b"

s = Sprite(32, 32, palette=[OUT, SKIN, SKIN2, HAIR, WHITE, MOUTH])


def draw(blink):
    s.ellipse(7, 4, 24, 24, HAIR)
    s.ellipse(9, 7, 22, 22, SKIN)
    s.ellipse(10, 10, 21, 21, SKIN2)
    s.rect(9, 6, 22, 9, HAIR)
    s.rect(8, 8, 10, 16, HAIR)
    s.rect(22, 8, 24, 14, HAIR)
    if blink:
        s.rect(12, 14, 14, 14, OUT)
        s.rect(17, 14, 19, 14, OUT)
    else:
        s.rect(12, 12, 14, 15, OUT)
        s.px(12, 12, WHITE)
        s.rect(17, 12, 19, 15, OUT)
        s.px(17, 12, WHITE)
    s.rect(14, 18, 17, 18, MOUTH)
    s.px(13, 17, MOUTH)
    s.px(18, 17, MOUTH)
    s.outline(OUT, where="outside")


s.frame(1)
draw(False)
s.add_frame(copy=False)
s.frame(2)
draw(True)
s.set_duration(160, frames=[1, 2])
s.tag("smile", 1, 2)
s.save_png("hero_smile.png")
s.save_spritesheet("hero_smile_sheet.png", layout="horizontal", padding=1)
