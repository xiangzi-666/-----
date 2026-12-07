"""spark_burst — 16x16 effect, 4 frames (spark grows).

Run through asset-service:
  POST /assets/character  {source: build_script, output_dir: effects/spark_burst}
"""
from pixelstudio import Sprite

OUT = "#1a1c2c"
Y = "#ffec27"
O = "#ffcd75"
W = "#f4f4f4"

s = Sprite(16, 16, palette=[OUT, Y, O, W])


def spark(radius, color, core):
    s.rect(8 - radius, 8, 8 + radius, 8, color)
    s.rect(8, 8 - radius, 8, 8 + radius, color)
    s.rect(7, 7, 9, 9, core)


s.frame(1)
s.px(8, 8, W)
s.add_frame(copy=False)
s.frame(2)
spark(1, Y, W)
s.add_frame(copy=False)
s.frame(3)
spark(3, O, Y)
s.rect(7, 7, 9, 9, W)
s.add_frame(copy=False)
s.frame(4)
spark(5, Y, W)
for dx, dy in ((-4, -4), (4, -4), (-4, 4), (4, 4)):
    s.px(8 + dx, 8 + dy, O)
s.set_duration(90, frames=[1, 2, 3, 4])
s.tag("burst", 1, 4)
s.save_png("spark_burst.png")
s.save_spritesheet("spark_burst_sheet.png", layout="horizontal", padding=1)
