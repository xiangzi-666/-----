#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""postman_eli — Sprint 01 邮差角色（逐像素绘制，非 AI 出图、非模板套用）。

契约对齐 pilot_scout（I1 试点）：
  画布 32x32，脚底锚点 (16,31)，侧视朝右（可镜像），30fps。
  idle   4 姿势  8,8,8,8        = 32 帧（循环）
  walk   6 姿势  4,4,4,4,4,4    = 24 帧（循环）
  deliver 6 姿势 3,3,3,3,5,5    = 22 帧（非循环，contact_frame=12 落在第 4 姿势=信件递出）

轮廓：帽檐前伸 / 鼻尖 / 挎包 / 鞋头共同给出侧视可读性；
远侧肢体整体压暗，近侧肢体带受光前缘。
"""
import json
import os

from pixelstudio import Sprite

W, H = 32, 32
GROUND = 31
FOOT_X = 16

OUT   = "#141225"
SKIN0 = "#6b3a2e"
SKIN1 = "#a8603f"
SKIN2 = "#d18a5f"
SKIN3 = "#f0b98c"
HAIR  = "#2b1d24"
UNI0  = "#22345c"   # 制服暗部（远侧/背光）
UNI1  = "#2e4a7a"   # 制服主色
UNI2  = "#3d618f"   # 制服受光
UNI3  = "#5478a8"   # 前缘高光
STRAP = "#5a4128"   # 背带
BAG0  = "#4a3a2e"   # 挎包暗
BAG1  = "#6b543a"   # 挎包主
BAG2  = "#8a7048"   # 挎包受光
BOOT0 = "#100d15"
BOOT1 = "#3a3145"
CAP0  = "#1d2c4e"
CAP1  = "#2e4a7a"
CAPB  = "#d9a13c"   # 帽徽
GLOVE = "#e8b04a"   # 手套
MAIL0 = "#c9c2b2"   # 信纸暗
MAIL1 = "#f2ecd9"   # 信纸主
SHOE_LIGHT = "#5a5470"

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


# ---------------------------------------------------------------- primitives
def seg(s, x0, y0, x1, y1, w, c):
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
    seg(s, hip[0] + 2, hip[1], ankle[0] + 2, ankle[1] - 2, 1, hi)
    boot(s, ankle[0], ankle[1], toe, boot_c, sole_c)


def draw_head(s, ox=0, oy=0):
    """侧视头 + 邮差帽。ox/oy 为整体偏移（呼吸/低头用）。"""
    R = lambda x0, y0, x1, y1, c: s.rect(x0 + ox, y0 + oy, x1 + ox, y1 + oy, c)
    P = lambda x, y, c: s.px(x + ox, y + oy, c)
    R(12, 5, 18, 11, SKIN2)            # 脸
    R(12, 5, 13, 11, SKIN1)            # 后脑暗
    R(12, 9, 13, 11, SKIN1)            # 下颌暗
    P(18, 8, SKIN3); P(19, 8, SKIN2)   # 鼻尖前伸
    P(17, 7, OUT)                      # 眼
    P(16, 10, SKIN1)                   # 嘴角暗
    R(12, 3, 18, 4, CAP1)              # 帽体
    R(12, 3, 18, 3, CAP0)              # 帽体上暗
    R(11, 5, 12, 5, CAP1)              # 后帽檐
    R(17, 4, 20, 4, CAP0)              # 前帽檐（前伸）
    P(17, 3, CAPB)                     # 帽徽
    P(12, 5, HAIR)                     # 鬓角


def draw_torso(s, ox=0, oy=0, lean=0):
    R = lambda x0, y0, x1, y1, c: s.rect(x0 + ox + lean, y0 + oy, x1 + ox + lean, y1 + oy, c)
    P = lambda x, y, c: s.px(x + ox + lean, y + oy, c)
    R(11, 12, 18, 21, UNI1)            # 躯干
    R(11, 12, 12, 21, UNI0)            # 背侧暗
    R(17, 12, 18, 21, UNI2)            # 前侧受光
    R(11, 12, 18, 12, UNI0)            # 肩线
    P(18, 14, UNI3)                    # 前缘高光
    P(16, 14, CAPB)                    # 制服扣
    seg(s, 16 + ox + lean, 13 + oy, 12 + ox + lean, 19 + oy, 1, STRAP)  # 背带
    R(8 + ox + lean, 18 + oy, 11 + ox + lean, 21 + oy, BAG1)            # 挎包
    R(8 + ox + lean, 18 + oy, 11 + ox + lean, 18 + oy, BAG2)            # 包盖受光
    R(8 + ox + lean, 21 + oy, 11 + ox + lean, 21 + oy, BAG0)            # 包底


def draw_arm(s, sh, hand, sleeve, glove):
    """近侧手臂：肩 → 手。"""
    seg(s, sh[0], sh[1], hand[0], hand[1] - 2, 2, sleeve)
    s.rect(hand[0] - 1, hand[1] - 1, hand[0], hand[1], glove)


def draw_far_arm(s, sh, hand):
    seg(s, sh[0], sh[1], hand[0], hand[1] - 2, 2, UNI0)
    s.rect(hand[0] - 1, hand[1] - 1, hand[0], hand[1], "#b07f2e")


# ---------------------------------------------------------------- poses
def draw_body(s, pose):
    """pose: dict(bob, lean, near_arm, far_arm, legs, letter)"""
    bob, lean = pose["bob"], pose["lean"]
    hx, hy = pose["near_arm"]      # 近手
    fx, fy = pose["far_arm"]       # 远手
    legs = pose["legs"]            # (近腿 ankle_x, 远腿 ankle_x, stride)
    na_x, fa_x, _ = legs
    # 远侧肢体先画（被躯干遮住一部分，保证纵深）
    draw_far_arm(s, (14, 13), (fx, fy))
    draw_leg(s, (13, 22), (12, 25), (fa_x, 30), 2, UNI0, UNI0, BOOT0, OUT)
    draw_head(s, 0, bob)
    draw_torso(s, 0, bob, lean)
    draw_leg(s, (16, 22), (16, 25), (na_x, 30), 3, UNI1, UNI2, BOOT1, OUT)
    draw_arm(s, (16, 13 + bob), (hx + lean, hy + bob), UNI2, GLOVE)
    if pose.get("letter"):
        s.rect(hx + lean + 1, hy + bob - 2, hx + lean + 3, hy + bob - 1, MAIL1)
        s.rect(hx + lean + 1, hy + bob - 1, hx + lean + 3, hy + bob - 1, MAIL0)


IDLE = [
    {"bob": 0, "lean": 0, "near_arm": (17, 20), "far_arm": (14, 19), "legs": (15, 13, 0)},
    {"bob": 0, "lean": 0, "near_arm": (17, 20), "far_arm": (14, 19), "legs": (15, 13, 0)},
    {"bob": -1, "lean": 0, "near_arm": (17, 19), "far_arm": (14, 18), "legs": (15, 13, 0)},
    {"bob": 0, "lean": 0, "near_arm": (17, 20), "far_arm": (14, 19), "legs": (15, 13, 0)},
]

# walk：6 姿势，stride = -3..+3，躯干小 bob，手臂反向摆动
WALK = []
for i, st in enumerate((-3, -2, 0, 3, 2, 0)):
    bob = -1 if i in (1, 4) else 0
    arm = 17 + (-st) // 2
    WALK.append({"bob": bob, "lean": 0, "near_arm": (arm, 20 + bob),
                 "far_arm": (14 - (-st) // 2, 19 + bob),
                 "legs": (16 + st, 13 - st, st)})

# deliver：前倾 + 手臂前伸递信；姿势 4（index 3）为完全递出（contact）
DELIVER = [
    {"bob": 0, "lean": 1, "near_arm": (19, 18), "far_arm": (14, 19), "legs": (15, 13, 0)},
    {"bob": 0, "lean": 2, "near_arm": (21, 17), "far_arm": (14, 19), "legs": (16, 12, 0)},
    {"bob": -1, "lean": 2, "near_arm": (23, 16), "far_arm": (14, 18), "legs": (16, 12, 0)},
    {"bob": -1, "lean": 2, "near_arm": (24, 16), "far_arm": (14, 18), "legs": (16, 12, 0), "letter": True},
    {"bob": 0, "lean": 2, "near_arm": (24, 16), "far_arm": (14, 19), "legs": (16, 12, 0), "letter": True},
    {"bob": 0, "lean": 1, "near_arm": (19, 19), "far_arm": (14, 19), "legs": (15, 13, 0)},
]


def build(name, poses, ms, out_dir):
    sp = Sprite(W, H)
    for i, pose in enumerate(poses):
        if i > 0:
            sp.add_frame(copy=False)
        sp.frame(i + 1)
        draw_body(sp, pose)
        sp.outline(OUT, where="outside")
        sp.set_duration(ms[i], frames=[i + 1])
    sp.tag(name, 1, len(poses), "forward")
    sheet = os.path.join(out_dir, "postman_eli_%s_sheet.png" % name)
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag=name)
    sp.save_gif(os.path.join(out_dir, "postman_eli_%s.gif" % name), scale=6, tag=name)
    sp.preview(os.path.join(out_dir, "qc_%s_preview.png" % name), scale=6, labels=True, cols=8)
    return sp


def main():
    out_dir = OUT_DIR
    sp_idle = build("idle", IDLE, [267, 267, 266, 267], out_dir)
    sp_walk = build("walk", WALK, [133, 133, 134, 133, 133, 134], out_dir)
    sp_deliver = build("deliver", DELIVER, [100, 100, 100, 167, 167, 100], out_dir)

    sp_idle.frame(1)
    sp_idle.save_png(os.path.join(out_dir, "postman_eli.png"))
    sp_idle.save_png(os.path.join(out_dir, "postman_eli@8x.png"), scale=8)

    report = {"canvas": [W, H], "ground_row": GROUND, "foot_x": FOOT_X, "actions": {}}
    for name, sp in (("idle", sp_idle), ("walk", sp_walk), ("deliver", sp_deliver)):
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
