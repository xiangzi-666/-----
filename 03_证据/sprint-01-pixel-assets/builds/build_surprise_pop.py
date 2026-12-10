#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""surprise_pop — Sprint 01 表情/反应资产：惊讶气泡"!"（逐像素绘制）。

契约 kind=expression：
  画布 12x16，base_center 锚点 (6,15)。
  2 姿势上下浮动循环（8,8 = 16 帧 @30fps），悬停于角色头顶表达"惊讶/注意"。
"""
import json
import os

from pixelstudio import Sprite

W, H = 12, 16
MARK = "#f2c84a"
MARK2 = "#f7e08a"
RIM  = "#a06a20"
OUT  = "#141225"

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


def draw(sp, oy):
    R = lambda x0, y0, x1, y1, c: sp.rect(x0, y0 + oy, x1, y1 + oy, c)
    P = lambda x, y, c: sp.px(x, y + oy, c)
    R(3, 1, 8, 9, MARK)                 # 感叹号竖段
    R(3, 1, 8, 2, MARK2)
    R(3, 1, 3, 9, RIM)
    P(8, 3, MARK2); P(8, 6, MARK2)
    R(3, 12, 8, 14, MARK)               # 点（底行 14，外描边落 15 = 锚点行）
    R(3, 12, 3, 14, RIM)
    R(4, 12, 8, 12, MARK2)


def main():
    out_dir = OUT_DIR
    sp = Sprite(W, H)
    for i, oy in enumerate((0, -1)):
        if i > 0:
            sp.add_frame(copy=False)
        sp.frame(i + 1)
        draw(sp, oy)
        sp.outline(OUT, where="outside")
        sp.set_duration(267 if i == 0 else 266, frames=[i + 1])
    sp.tag("loop", 1, 2, "forward")

    sheet = os.path.join(out_dir, "surprise_pop_sheet.png")
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag="loop")
    sp.save_gif(os.path.join(out_dir, "surprise_pop.gif"), scale=8, tag="loop")
    sp.frame(1)
    sp.save_png(os.path.join(out_dir, "surprise_pop.png"))
    sp.save_png(os.path.join(out_dir, "surprise_pop@8x.png"), scale=8)

    report = {
        "canvas": [W, H],
        "declared": {
            "anchor_base_center": [6, 15],
            "actions": {"loop": {"keyframes": 2, "durations_ms": [267, 266]}},
        },
    }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
