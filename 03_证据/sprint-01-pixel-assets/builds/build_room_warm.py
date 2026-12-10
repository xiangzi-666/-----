#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""room_warm — Sprint 01 室内场景（逐像素绘制，非 AI 出图）。

契约对齐 platform_dusk / courtyard_day：
  画布 320x180（16:9 横屏），top_left 锚点，单张扁平 PNG。
  前中后景在同一张图内：墙面/窗/门/壁炉/书架（中后景）→ 地板/地毯（前景）。
  地面活动线 ground_y = 139（与室外场景一致，降低导演侧适配成本）。
  阻挡物：书架、壁炉（立在活动线上的立体物）；门为背景绘制不阻挡。
"""
import json
import os

from pixelstudio import Sprite

W, H = 320, 180
GROUND = 139

WAL0 = "#b8a888"
WAL1 = "#d8c8a8"
WAL2 = "#c4b494"
WAI0 = "#6a4e38"
WAI1 = "#8a6a4a"
WAI2 = "#9a7a58"
FLR0 = "#7a5a38"
FLR1 = "#a07a4e"
FLR2 = "#b08a5e"
WNF  = "#6a4a32"
WNS  = "#a8d0e8"
WNS2 = "#7fb4d8"
WNC  = "#f2f4f0"
DRA  = "#f2ecd9"
DRW  = "#4a6e9e"
DRF  = "#7a5236"
DRF2 = "#8a6244"
DRK  = "#d9a13c"
BSF0 = "#4a361e"
BSF1 = "#6b4e30"
BSF2 = "#8a6a44"
BOOK = ["#a04848", "#4a6e9e", "#5e8c48", "#c89030", "#7a4878", "#b86a3a"]
STN0 = "#5a5a62"
STN1 = "#8a8a92"
STN2 = "#6e6e76"
FIR0 = "#c85030"
FIR1 = "#e8823c"
FIR2 = "#f2c84a"
FIR3 = "#f7e08a"
MANT = "#6b4e30"
RUG0 = "#7a3040"
RUG1 = "#a04858"
RUG2 = "#c8b08a"
PIC0 = "#5a4128"
PIC1 = "#8a6a44"
PIC2 = "#6e9e7a"
PIC3 = "#7fb4d8"

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


def draw():
    sp = Sprite(W, H)
    R = lambda x0, y0, x1, y1, c: sp.rect(x0, y0, x1, y1, c)
    P = lambda x, y, c: sp.px(x, y, c)

    # ---- 后景：墙面 + 墙裙
    R(0, 0, 319, 110, WAL1)
    R(0, 0, 319, 8, WAL0)                 # 顶部阴影带
    R(0, 110, 319, 137, WAI1)             # 墙裙
    R(0, 110, 319, 111, WAI2)
    for y in range(116, 136, 8):
        R(0, y, 319, y, WAI0)             # 墙裙横缝
    R(0, 136, 319, 138, WAI0)             # 踢脚线

    # ---- 中景：窗户（左中，背景）
    R(56, 38, 112, 92, WNF)
    R(60, 42, 108, 88, WNS)
    R(60, 42, 108, 62, WNS2)
    R(70, 44, 92, 50, WNC)                # 窗外云
    R(60, 80, 108, 88, "#5e8c48")         # 窗外草地
    R(83, 42, 85, 88, WNF)                # 窗棂
    R(60, 64, 108, 65, WNF)
    R(52, 92, 116, 95, WNF)               # 窗台

    # ---- 中景：挂画（中右）
    R(148, 44, 182, 70, PIC0)
    R(150, 46, 180, 68, PIC1)
    R(150, 58, 180, 68, PIC2)             # 画中远山草地
    R(158, 48, 172, 56, PIC3)             # 画中天空
    R(162, 60, 168, 66, PIC0)             # 画中小屋

    # ---- 中景：门（右侧，背景不阻挡）
    R(206, 56, 246, 138, DRF)
    R(206, 56, 246, 58, DRF2)
    R(206, 56, 208, 138, DRF2)
    for y in range(64, 132, 16):          # 门板横缝
        R(210, y, 242, y, DRF2)
    R(238, 100, 241, 104, DRK)            # 门把
    R(210, 62, 224, 76, DRA)              # 信箱投递口标牌（白色信封图案）
    R(214, 66, 221, 72, DRW)              # 标牌上的信封

    # ---- 中景：书架（左缘，阻挡）
    R(4, 48, 44, 138, BSF0)
    R(6, 50, 42, 136, BSF1)
    for row, y0 in enumerate((54, 76, 98, 118)):
        x = 8
        while x < 40:
            bw = 4 + (x * 7 + row * 3) % 5
            R(x, y0, min(x + bw, 39), y0 + 16, BOOK[(x + row) % 6])
            x += bw + 1
        R(6, y0 + 17, 42, y0 + 19, BSF2)  # 隔板
    R(6, 50, 42, 51, BSF2)

    # ---- 中景：壁炉（右缘，阻挡）
    R(272, 84, 319, 138, STN1)
    for y in range(88, 138, 10):          # 石缝
        R(272, y, 319, y, STN2)
        R(282 + (y // 10 % 2) * 16, y, 282 + (y // 10 % 2) * 16 + 2, y + 10, STN2)
    R(268, 78, 319, 84, MANT)             # 壁炉架
    R(268, 78, 319, 79, "#7a5a38")
    R(284, 104, 312, 138, STN0)           # 炉膛开口
    R(288, 118, 308, 138, FIR0)           # 火焰
    R(292, 124, 304, 138, FIR1)
    R(296, 130, 300, 138, FIR2)
    R(298, 134, 299, 138, FIR3)
    for x, y in ((290, 116), (306, 112), (284, 108)):   # 火星
        P(x, y, FIR2); P(x, y - 1, FIR3)

    # ---- 前景：地板 + 地毯
    R(0, 139, 319, 179, FLR1)
    R(0, 139, 319, 140, FLR2)
    for y in range(146, 180, 9):          # 地板横板缝
        R(0, y, 319, y, FLR0)
    for x in range(12, 320, 46):          # 板端接缝（交错）
        R(x, 141, x, 145, FLR0)
        R((x + 23) % 320, 147, (x + 23) % 320, 154, FLR0)
        R(x, 156, x, 163, FLR0)
        R((x + 23) % 320, 165, (x + 23) % 320, 172, FLR0)
    R(0, 176, 319, 179, FLR0)             # 底部暗
    # 地毯（中前景，角色可站上去）
    R(118, 150, 226, 172, RUG0)
    R(122, 153, 222, 169, RUG1)
    R(132, 157, 212, 165, RUG0)
    R(138, 159, 206, 163, RUG2)
    for x in range(124, 220, 12):
        P(x, 155, RUG2); P(x + 4, 167, RUG2)
    return sp


def main():
    out_dir = OUT_DIR
    sp = draw()
    sp.tag("scene", 1, 1, "forward")
    sp.save_png(os.path.join(out_dir, "room_warm.png"))
    sheet = os.path.join(out_dir, "room_warm_sheet.png")
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag="scene")
    sp.save_png(os.path.join(out_dir, "room_warm@2x.png"), scale=2)

    report = {
        "canvas": [W, H],
        "declared": {
            "ground_y": GROUND,
            "walk_bounds": {"left": 46, "right": 268},
            "obstacles": [
                {"id": "bookshelf", "rect": [4, 48, 44, 139], "blocking": True},
                {"id": "fireplace", "rect": [268, 78, 319, 139], "blocking": True},
            ],
        },
        "notes": "窗/门/挂画为背景绘制，不设阻挡；地面活动线 y=139，地毯区域可站立。",
    }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
