#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pilot_scout — I1 侧视像素角色（逐像素绘制，无 AI 生成、无模板套用）。

三套独立动作，各自一套 Aseprite 兼容图集：
  idle        4 帧  8,8,8,8          = 32 帧 @30fps（循环）
  walk        6 帧  4,4,4,4,4,4      = 24 帧 @30fps（循环）
  press_stand 8 姿势 2,3,3,2,4,4,4,4 = 26 帧 @30fps（不循环，contact_frame=8）

画布 32x32，脚底锚点 (16,31)：最低不透明行 == 31 == 锚点行。
侧视朝向：面向 +x（右）。轮廓由帽檐前伸 / 鼻尖 / 下巴 / 背包 / 鞋头共同给出；
远侧腿压暗、近侧腿压在上层，保证侧视纵深可读。
"""
import json
import os

from pixelstudio import Sprite

W, H = 32, 32
GROUND = 31          # 脚底行（最低不透明像素所在行）
FOOT_X = 16          # 脚底锚点 x

OUT   = "#141225"
SKIN0 = "#6b3a2e"
SKIN1 = "#a8603f"
SKIN2 = "#d18a5f"
SKIN3 = "#f0b98c"
HAIR  = "#2b1d24"
JKT0  = "#16262b"
JKT1  = "#24413f"
JKT2  = "#38665c"
JKT3  = "#59967d"
PANT0 = "#2a2f4a"   # 远侧腿
PANT1 = "#3b4270"   # 近侧腿
PANT2 = "#5a6aa0"   # 近侧腿受光
BOOT0 = "#100d15"   # 远侧鞋
BOOT1 = "#4a3a2e"   # 近侧鞋
CAP   = "#e09030"
CAP2  = "#a8621c"
GLV   = "#f2a03d"
MET   = "#c9d6d6"

TOUCH = (27, 16)                  # 手套中心：press_stand 的 contact 帧
SHOULDER = (17, 13)               # 站立时近侧肩关节（画布坐标）

OUT_DIR = os.environ.get("PILOT_OUT") or os.path.dirname(os.path.abspath(__file__))


# ---------------------------------------------------------------- primitives
def seg(s, x0, y0, x1, y1, w, c):
    """直线段：每步只占 1 行，横向宽度 w（1..3）。"""
    x0, y0, x1, y1 = int(round(x0)), int(round(y0)), int(round(x1)), int(round(y1))
    n = max(abs(x1 - x0), abs(y1 - y0))
    if n == 0:
        s.rect(x0, y0, x0 + w - 1, y0, c)
        return
    for i in range(n + 1):
        x = round(x0 + (x1 - x0) * i / n)
        y = round(y0 + (y1 - y0) * i / n)
        s.rect(x, y, x + w - 1, y, c)


def boot(s, ax, ay, toe, body_c, sole_c):
    """侧视靴：踝块 + 前伸鞋头 + 鞋底（ay = 鞋底行）。"""
    s.rect(ax - 1, ay - 2, ax, ay - 1, body_c)
    s.rect(ax - 1, ay - 1, ax + toe, ay - 1, body_c)
    s.rect(ax - 1, ay, ax + toe, ay, sole_c)


def draw_leg(s, hip, knee, ankle, toe, pant, hi, boot_c, sole_c):
    seg(s, hip[0], hip[1], knee[0], knee[1], 3, pant)
    seg(s, knee[0], knee[1], ankle[0], ankle[1] - 2, 3, pant)
    seg(s, hip[0] + 2, hip[1], ankle[0] + 2, ankle[1] - 2, 1, hi)   # 前缘受光
    s.px(knee[0], knee[1] - 1, hi)
    boot(s, ankle[0], ankle[1], toe, boot_c, sole_c)

def draw_head(s, ox, oy):
    R = lambda x0, y0, x1, y1, c: s.rect(x0 + ox, y0 + oy, x1 + ox, y1 + oy, c)
    P = lambda x, y, c: s.px(x + ox, y + oy, c)

    R(12, 5, 13, 9, HAIR)               # 后脑头发
    R(15, 9, 17, 12, SKIN1)             # 脖子（先画，被下巴压住）
    R(15, 12, 17, 12, SKIN0)
    R(13, 5, 18, 9, SKIN2)              # 面部（脸平面 x=18）
    R(13, 5, 18, 5, SKIN1)              # 帽檐投影
    P(13, 6, SKIN1)                     # 太阳穴
    P(13, 7, SKIN1)
    P(16, 6, HAIR)                      # 眉
    P(17, 6, OUT)                       # 眼
    P(19, 7, SKIN3)                     # 鼻尖（突出脸平面 1px）
    P(19, 8, SKIN1)                     # 鼻底
    P(18, 8, SKIN1)                     # 唇
    P(17, 8, SKIN0)                     # 嘴
    R(14, 9, 17, 9, SKIN1)              # 下颌（比面平面收 1px）
    P(13, 8, SKIN0)                     # 耳
    R(15, 10, 17, 10, SKIN0)            # 颏下阴影（分离头与脖）
    # 工帽：帽冠 2 行 + 帽檐 1 行（前伸到鼻尖同一列）
    R(13, 2, 18, 3, CAP2)
    R(14, 2, 17, 2, CAP)
    R(13, 4, 19, 4, CAP)
    P(13, 3, CAP)


def draw_torso(s, ox, oy, lean=0):
    R = lambda x0, y0, x1, y1, c: s.rect(x0 + ox + lean, y0 + oy, x1 + ox + lean, y1 + oy, c)
    L = lambda x0, y0, x1, y1, c: s.line(x0 + ox + lean, y0 + oy, x1 + ox + lean, y1 + oy, c)
    P = lambda x, y, c: s.px(x + ox + lean, y + oy, c)

    # 背包（背部轮廓）
    R(10, 14, 12, 19, JKT0)
    R(10, 14, 11, 14, JKT1)
    R(10, 18, 11, 19, JKT1)

    # 夹克
    s.polygon([(13 + ox + lean, 12 + oy), (18 + ox + lean, 12 + oy),
               (19 + ox + lean, 15 + oy), (18 + ox + lean, 18 + oy),
               (18 + ox + lean, 20 + oy), (13 + ox + lean, 20 + oy),
               (12 + ox + lean, 18 + oy), (12 + ox + lean, 14 + oy)], JKT2)
    R(12, 14, 12, 19, JKT1)             # 背光面
    R(19, 13, 19, 17, JKT3)             # 前胸受光
    R(14, 12, 18, 12, JKT3)             # 领口
    P(16, 15, JKT1)                     # 胸袋
    P(17, 15, JKT1)
    # 腰带与扣
    R(12, 20, 18, 21, BOOT0)
    P(15, 20, MET)


def draw_arm(s, sh, elbow, hand):
    seg(s, sh[0], sh[1], elbow[0], elbow[1], 2, JKT1)       # 袖子（比躯干暗一档）
    seg(s, elbow[0], elbow[1], hand[0], hand[1] - 1, 2, JKT1)
    s.px(sh[0] + 1, sh[1], JKT3)                            # 肩缝高光
    s.px(elbow[0] + 1, elbow[1], JKT3)                      # 肘部高光
    s.rect(hand[0] - 1, hand[1] - 1, hand[0] + 1, hand[1] + 1, GLV)
    s.px(hand[0] + 1, hand[1] - 1, "#ffc46b")
    s.px(hand[0] - 1, hand[1] + 1, "#bd7423")


def draw_body(s, pose):
    bob = pose.get("bob", 0)
    lean = pose.get("lean", 0)

    f = pose["far"]
    draw_leg(s, (12, 21 + bob), f["knee"], f["ankle"], f["toe"],
             PANT0, PANT0, "#2b2620", "#161210")

    n = pose["near"]
    draw_leg(s, (16, 21 + bob), n["knee"], n["ankle"], n["toe"],
             PANT1, PANT2, BOOT1, "#2a2018")

    s.rect(13, 20 + bob, 18, 21 + bob, PANT1)
    s.px(18, 20 + bob, PANT2)

    draw_torso(s, 0, bob, lean)
    draw_head(s, lean, bob)

    draw_arm(s, (SHOULDER[0] + lean, SHOULDER[1] + bob), pose["elbow"], pose["hand"])


# ---------------------------------------------------------------- pose tables
def leg(knee, ankle, toe):
    return {"knee": knee, "ankle": ankle, "toe": toe}


ARM_DOWN = {"elbow": (19, 17), "hand": (19, 20)}

IDLE = [
    {"bob": 0,  "near": leg((16, 26), (16, GROUND), 2), "far": leg((12, 26), (12, GROUND), 1), **ARM_DOWN},
    {"bob": -1, "near": leg((16, 25), (16, GROUND), 2), "far": leg((12, 25), (12, GROUND), 1),
     "elbow": (19, 16), "hand": (20, 19)},
    {"bob": -1, "near": leg((16, 25), (16, GROUND), 2), "far": leg((12, 25), (12, GROUND), 1),
     "elbow": (19, 16), "hand": (19, 19)},
    {"bob": 0,  "near": leg((16, 26), (16, GROUND), 2), "far": leg((12, 26), (12, GROUND), 1), **ARM_DOWN},
]
IDLE_MS = [267, 267, 267, 266]

WALK = [
    # 0 接触：近腿前伸
    {"bob": 0,  "near": leg((17, 25), (18, GROUND), 3), "far": leg((11, 26), (11, GROUND), 1),
     "elbow": (19, 16), "hand": (18, 20)},
    # 1 下沉
    {"bob": 1,  "near": leg((16, 27), (17, GROUND), 3), "far": leg((11, 27), (11, GROUND), 1),
     "elbow": (19, 17), "hand": (18, 21)},
    # 2 经过（最高）
    {"bob": -1, "near": leg((15, 25), (15, 30), 3), "far": leg((12, 27), (12, GROUND), 1),
     "elbow": (19, 15), "hand": (20, 18)},
    # 3 接触：远腿前伸
    {"bob": 0,  "near": leg((11, 26), (11, GROUND), 1), "far": leg((17, 25), (18, GROUND), 3),
     "elbow": (20, 15), "hand": (21, 18)},
    # 4 下沉
    {"bob": 1,  "near": leg((11, 27), (11, GROUND), 1), "far": leg((17, 26), (18, GROUND), 3),
     "elbow": (20, 16), "hand": (21, 19)},
    # 5 经过（最高）
    {"bob": -1, "near": leg((13, 27), (13, GROUND), 3), "far": leg((17, 25), (17, 30), 3),
     "elbow": (19, 15), "hand": (19, 20)},
]
WALK_MS = [133, 133, 134, 133, 133, 134]

PRESS = [
    # 0 站立（0-1）
    {"bob": 0, "near": leg((16, 26), (16, GROUND), 2), "far": leg((12, 26), (12, GROUND), 1), **ARM_DOWN},
    # 1 预备：重心前移（2-4）
    {"bob": 0, "lean": 1, "near": leg((16, 26), (16, GROUND), 2), "far": leg((12, 26), (12, GROUND), 1),
     "elbow": (19, 16), "hand": (21, 18)},
    # 2 抬手（5-7）
    {"bob": 0, "lean": 1, "near": leg((16, 26), (16, GROUND), 2), "far": leg((12, 26), (12, GROUND), 1),
     "elbow": (22, 14), "hand": (25, 16)},
    # 3 触碰（8-9，contact_frame = 8）
    {"bob": 0, "lean": 1, "near": leg((16, 26), (16, GROUND), 2), "far": leg((12, 26), (12, GROUND), 1),
     "elbow": (24, 15), "hand": TOUCH},
    # 4 压下（10-13）
    {"bob": 1, "lean": 1, "near": leg((16, 27), (16, GROUND), 2), "far": leg((12, 27), (12, GROUND), 1),
     "elbow": (24, 16), "hand": TOUCH},
    # 5 保持（14-17）
    {"bob": 1, "lean": 1, "near": leg((16, 27), (16, GROUND), 2), "far": leg((12, 27), (12, GROUND), 1),
     "elbow": (24, 16), "hand": TOUCH},
    # 6 松开回撤（18-21）
    {"bob": 0, "lean": 1, "near": leg((16, 26), (16, GROUND), 2), "far": leg((12, 26), (12, GROUND), 1),
     "elbow": (22, 14), "hand": (25, 17)},
    # 7 归位（22-25）
    {"bob": 0, "near": leg((16, 26), (16, GROUND), 2), "far": leg((12, 26), (12, GROUND), 1), **ARM_DOWN},
]
PRESS_MS = [67, 100, 100, 67, 133, 133, 133, 133]


# ---------------------------------------------------------------- build
def build(name, poses, ms, out_dir):
    sp = Sprite(W, H)
    for i, pose in enumerate(poses):
        if i > 0:
            sp.add_frame(copy=False)
        sp.frame(i + 1)
        draw_body(sp, pose)
        sp.set_duration(ms[i], frames=[i + 1])
        sp.outline(OUT, where="outside")
    sp.tag(name, 1, len(poses), "forward")
    sheet = os.path.join(out_dir, "pilot_scout_%s_sheet.png" % name)
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag=name)
    sp.save_gif(os.path.join(out_dir, "pilot_scout_%s.gif" % name), scale=6, tag=name)
    sp.preview(os.path.join(out_dir, "qc_%s_preview.png" % name), scale=6, labels=True, cols=8)
    return sp


def main():
    out_dir = OUT_DIR
    sp_idle = build("idle", IDLE, IDLE_MS, out_dir)
    sp_walk = build("walk", WALK, WALK_MS, out_dir)
    sp_press = build("press_stand", PRESS, PRESS_MS, out_dir)

    sp_idle.frame(1)
    sp_idle.save_png(os.path.join(out_dir, "pilot_scout.png"))
    sp_idle.save_png(os.path.join(out_dir, "pilot_scout@8x.png"), scale=8)

    report = {"canvas": [W, H], "ground_row": GROUND, "foot_x": FOOT_X, "actions": {}}
    for name, sp in (("idle", sp_idle), ("walk", sp_walk), ("press_stand", sp_press)):
        boxes = [sp.composite(i + 1).getbbox() for i in range(sp.n_frames)]
        report["actions"][name] = {
            "frames": sp.n_frames,
            "durations_ms": [f.duration for f in sp.frames],
            "bbox_per_frame": boxes,
        }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
