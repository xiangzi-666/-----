
# 上游真实契约：脚本即作品源码，由 pixelstudio 逐像素绘制
from pixelstudio import Sprite, PALETTES, ramp

gem = ramp("#41a6f6", 4)
gold = ramp("#fee761", 3)
OUT = "#1a1c2c"
s = Sprite(16, 16, palette=gem + gold + [OUT, "#f4f4f4"])

s.polygon([(7, 1), (11, 5), (7, 13), (3, 5)], gem[2])
s.polygon([(7, 1), (11, 5), (7, 7), (3, 5)], gem[3])
s.line(3, 5, 11, 5, gem[1])
s.px(5, 4, "#f4f4f4")
s.px(6, 4, "#f4f4f4")
s.outline(OUT, where="outside")

s.save_png("loot_gem.png")
s.save_png("loot_gem@8x.png", scale=8)
s.save_spritesheet("loot_gem_sheet.png", layout="horizontal", padding=1)
s.stats()
