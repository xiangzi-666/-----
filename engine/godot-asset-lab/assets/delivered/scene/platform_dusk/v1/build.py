#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""scene/platform_dusk — I1 场景（320x180，ground_y = 139）。

逐像素绘制的黄昏检修平台：
  天空渐变 + 星点 + 两层远山 + 地平线雾带
  平台地面（y=139 起）+ 面板接缝 + 泛光
  地标：右侧信号灯柱（顶灯 + 光锥）、左侧配电箱、地面货箱

场景内不含角色与按钮（它们是独立资产）；障碍盒与地标框由测量脚本对 PNG 复核。
"""
import os

from pixelstudio import Sprite

W, H = 320, 180
GROUND_Y = 139

SKY = ["#151433", "#1d1c42", "#2a2854", "#3a3563", "#544069", "#7a4f6a",
       "#a86868", "#cf8768", "#e8a878"]
HILL_FAR = "#241f45"
HILL_MID = "#1a1735"
HILL_NEAR = "#121026"
FLOOR_TOP = "#6a6a7c"
FLOOR_HI = "#7d7d90"
FLOOR_MID = "#4a4a5c"
FLOOR_LOW = "#33333f"
FLOOR_EDGE = "#22222c"
JOINT = "#2a2a36"
METAL_D = "#232a33"
METAL_M = "#3c4a56"
METAL_L = "#5f7180"
GLOW0 = "#ffd88a"
GLOW1 = "#f0b060"
GLOW2 = "#c07a40"
CRATE_D = "#3a2d22"
CRATE_M = "#5c4530"
CRATE_L = "#7d5f40"
CRATE_HI = "#9c7a52"
BOX_D = "#2a2f38"
BOX_M = "#3d4552"
BOX_L = "#556072"
STAR = "#e8e8ff"

OUT_DIR = os.environ.get("PILOT_OUT") or os.path.dirname(os.path.abspath(__file__))


def sky(s):
    n = len(SKY)
    band = 122 // n
    for i, c in enumerate(SKY):
        y0 = i * band
        y1 = min(GROUND_Y - 8, (i + 1) * band - 1)
        s.rect(0, y0, W - 1, y1, c)
    # 相邻色带之间加一排棋盘抖动，避免硬边
    for i in range(n - 1):
        y = (i + 1) * band
        a, b = SKY[i], SKY[i + 1]
        for x in range(W):
            s.px(x, y - 1, a if (x + y) % 2 else b)


def stars(s):
    pts = [(18, 12), (44, 26), (77, 9), (103, 31), (126, 17), (152, 40),
           (178, 22), (205, 34), (232, 14), (258, 27), (284, 19), (300, 44),
           (63, 47), (196, 52), (240, 58), (96, 60)]
    for x, y in pts:
        s.px(x, y, STAR)


def hills(s):
    # 远山（左高右低）
    far = [(0, 104), (26, 92), (48, 98), (72, 84), (96, 96), (120, 88),
           (146, 100), (172, 90), (200, 99), (228, 86), (256, 96), (282, 88),
           (306, 98), (319, 92)]
    for i in range(len(far) - 1):
        x0, y0 = far[i]
        x1, y1 = far[i + 1]
        for x in range(x0, x1 + 1):
            t = (x - x0) / max(1, (x1 - x0))
            y = round(y0 + (y1 - y0) * t)
            s.rect(x, y, x, GROUND_Y - 12, HILL_FAR)
    # 中景山
    mid = [(0, 116), (34, 108), (60, 114), (92, 104), (120, 112), (150, 106),
           (182, 115), (214, 107), (246, 114), (274, 108), (300, 116), (319, 112)]
    for i in range(len(mid) - 1):
        x0, y0 = mid[i]
        x1, y1 = mid[i + 1]
        for x in range(x0, x1 + 1):
            t = (x - x0) / max(1, (x1 - x0))
            y = round(y0 + (y1 - y0) * t)
            s.rect(x, y, x, GROUND_Y - 8, HILL_MID)
    # 近景暗坡
    near = [(0, 128), (48, 124), (96, 130), (150, 126), (198, 131),
            (250, 126), (290, 130), (319, 127)]
    for i in range(len(near) - 1):
        x0, y0 = near[i]
        x1, y1 = near[i + 1]
        for x in range(x0, x1 + 1):
            t = (x - x0) / max(1, (x1 - x0))
            y = round(y0 + (y1 - y0) * t)
            s.rect(x, y, x, GROUND_Y - 1, HILL_NEAR)


def floor(s):
    s.rect(0, GROUND_Y, W - 1, H - 1, FLOOR_MID)
    # 台沿警示条（远景边，2 行）
    for x in range(0, W, 12):
        s.rect(x, GROUND_Y, x + 5, GROUND_Y + 1, GLOW1)
        s.rect(x + 6, GROUND_Y, x + 11, GROUND_Y + 1, FLOOR_EDGE)
    s.rect(0, GROUND_Y, W - 1, GROUND_Y, FLOOR_HI)
    s.rect(0, GROUND_Y + 2, W - 1, GROUND_Y + 2, FLOOR_EDGE)   # 台沿投影
    s.rect(0, GROUND_Y + 3, W - 1, GROUND_Y + 3, FLOOR_TOP)
    s.rect(0, GROUND_Y + 4, W - 1, GROUND_Y + 26, FLOOR_MID)
    s.rect(0, GROUND_Y + 27, W - 1, H - 1, FLOOR_LOW)
    # 面板接缝
    for x in range(12, W, 40):
        s.rect(x, GROUND_Y + 3, x, H - 1, JOINT)
        s.rect(x + 1, GROUND_Y + 3, x + 1, H - 1, FLOOR_TOP)
    # 铆钉
    for x in range(6, W, 40):
        s.px(x, GROUND_Y + 8, FLOOR_TOP)
        s.px(x, GROUND_Y + 20, FLOOR_TOP)
    # 近处地面暗角
    s.rect(0, H - 8, W - 1, H - 1, FLOOR_EDGE)


def lamp_post(s):
    """右侧信号灯柱：立柱 + 灯头 + 光锥 + 地面光斑。"""
    x0, x1 = 244, 250
    top = 52
    s.rect(x0, top, x1, GROUND_Y, METAL_M)
    s.rect(x0, top, x0, GROUND_Y, METAL_L)               # 受光面
    s.rect(x1, top, x1, GROUND_Y, METAL_D)               # 背光面
    s.rect(x0 - 1, GROUND_Y - 3, x1 + 1, GROUND_Y, METAL_D)   # 柱脚
    s.rect(x0 - 1, GROUND_Y - 3, x1 + 1, GROUND_Y - 3, METAL_M)
    # 灯头
    s.rect(x0 - 5, top - 6, x1 + 5, top + 2, METAL_D)
    s.rect(x0 - 5, top - 6, x1 + 5, top - 5, METAL_M)
    s.rect(x0 - 3, top + 3, x1 + 3, top + 4, GLOW0)      # 灯罩发光
    s.rect(x0 - 2, top + 5, x1 + 2, top + 5, GLOW1)
    # 光锥（从灯罩一直落到台面）
    span = GROUND_Y - (top + 6)
    for i in range(0, span):
        y = top + 6 + i
        half = 3 + i // 4
        for x in range(x0 + 3 - half, x0 + 3 + half):
            if (x + y) % 3 == 0:
                s.px(x, y, GLOW2)
    # 地面光斑
    for i in range(0, 9):
        y = GROUND_Y + 1 + i
        half = 26 - i * 2
        for x in range(x0 + 3 - half, x0 + 3 + half):
            if (x + y) % 2 == 0:
                s.px(x, y, GLOW2)


def crate(s):
    """地面货箱（真实障碍物，供 obstacles 测量）。"""
    x0, y0 = 56, GROUND_Y - 18
    x1, y1 = 82, GROUND_Y
    s.rect(x0, y0, x1, y1, CRATE_M)
    s.rect(x0, y0, x1, y0, CRATE_HI)
    s.rect(x0, y0, x1, y0 + 1, CRATE_L)
    s.rect(x0, y1, x1, y1, CRATE_D)
    s.rect(x0, y0, x0, y1, CRATE_L)
    s.rect(x1, y0, x1, y1, CRATE_D)
    s.rect(x0 + 2, y0 + 5, x1 - 2, y0 + 5, CRATE_D)      # 木板缝
    s.rect(x0 + 2, y0 + 12, x1 - 2, y0 + 12, CRATE_D)
    s.rect(x0 + 3, y0 + 6, x0 + 4, y0 + 11, CRATE_L)     # 侧面木纹
    s.rect(x1 - 4, y0 + 6, x1 - 3, y0 + 11, CRATE_D)


def panel_box(s):
    """左侧配电箱（第二个地标）。"""
    x0, y0 = 24, GROUND_Y - 30
    x1, y1 = 44, GROUND_Y
    s.rect(x0, y0, x1, y1, BOX_M)
    s.rect(x0, y0, x1, y0, BOX_L)
    s.rect(x0, y0, x0, y1, BOX_L)
    s.rect(x1, y0, x1, y1, BOX_D)
    s.rect(x0 + 3, y0 + 4, x1 - 3, y0 + 12, BOX_D)       # 门板
    s.px(x1 - 6, y0 + 8, GLOW1)                          # 指示灯
    s.px(x1 - 6, y0 + 15, METAL_L)                       # 把手
    s.rect(x0 + 2, y1 - 2, x1 - 2, y1, BOX_D)            # 底部阴影


def rail(s):
    """左侧护栏。"""
    for x in range(1, 22, 6):
        s.rect(x, GROUND_Y - 22, x + 1, GROUND_Y - 1, METAL_D)
    s.rect(0, GROUND_Y - 22, 22, GROUND_Y - 21, METAL_M)
    s.rect(0, GROUND_Y - 12, 22, GROUND_Y - 11, METAL_D)


def main():
    out = OUT_DIR
    s = Sprite(W, H)
    sky(s)
    stars(s)
    hills(s)
    floor(s)
    rail(s)
    panel_box(s)
    crate(s)
    lamp_post(s)

    s.frame(1)
    s.set_duration(1000, frames=[1])
    s.tag("scene_idle", 1, 1, "forward")
    s.save_png(os.path.join(out, "platform_dusk.png"))
    s.save_png(os.path.join(out, "platform_dusk@2x.png"), scale=2)
    s.save_spritesheet(os.path.join(out, "platform_dusk_sheet.png"), layout="horizontal",
                       scale=1, padding=0, json_path=os.path.join(out, "platform_dusk_sheet.json"),
                       tag="scene_idle")
    print("bbox", s.composite(1).getbbox())


if __name__ == "__main__":
    main()
