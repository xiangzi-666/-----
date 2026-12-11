# -*- coding: utf-8 -*-
"""sprint-01 IR 生成器（确定性）。

生成三份 production-ir/1：
  probe-occlusion-depth   双角色同资产 + z_index 遮挡换序 + motion.y 纵深 + 前景栅栏遮挡
  probe-shots-scenes      两镜头切镜 + 两场景切换 + zoom/pan 相机
  last-letter-film        《最后一封信》三镜头 450 帧（15s @30fps, 320x180）

同时写出每份 IR 的 authoring spec（provenance.source）。
运行：
  E:\\AnimationLab\\.venv-contracts\\Scripts\\python.exe build_ir.py
"""
import hashlib
import json
import os

ROOT = os.path.dirname(os.path.abspath(__file__))
WT = os.path.normpath(os.path.join(ROOT, "..", ".."))
PROJECT = os.path.join(WT, "engine", "godot-asset-lab")
ANIM_DESC = r"E:\AnimationLab\assets\descriptors"
SPRINT_DESC = os.path.join(PROJECT, "assets", "sprint01", "descriptors")
OUT_IR = os.path.join(WT, "ir")
EVIDENCE = os.path.join(WT, "evidence", "sprint-01")

GODOT = r"E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64_console.exe"
ENGINE_PROJECT = PROJECT

WORKTREE = WT


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def write_json(path, doc):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(doc, f, ensure_ascii=False, indent=2)
        f.write("\n")


# ---------------------------------------------------------------------------
# 构造辅助
# ---------------------------------------------------------------------------
def K(frame, value, interp="hold"):
    return {"frame": frame, "value": value, "interp": interp}


def CH(channel, keys):
    return {"channel": channel, "keys": keys}


def TR(subject, kind, channels):
    return {"subject": subject, "kind": kind, "channels": channels}


def lin_x(s, f0, f1, x0, x1, total_end):
    """motion.x 通道（key 全部落在 [s,total_end]）：
    s 前/段首 hold x0，[f0,f1) linear，f1 后 hold x1。"""
    if f0 == s:
        return CH("motion.x", [K(s, x0, "linear"), K(f1, x1), K(total_end, x1)])
    return CH("motion.x", [K(s, x0), K(f0, x0, "linear"), K(f1, x1), K(total_end, x1)])


def const_y(y, s, total_end):
    return CH("motion.y", [K(s, y), K(total_end, y)])


def act_track(steps, total_end):
    """steps: [(frame, action), ...] 最后一帧补尾键。"""
    keys = [K(f, a, "step") for f, a in steps]
    if keys[-1]["frame"] != total_end:
        keys.append(K(total_end, keys[-1]["value"], "step"))
    return CH("action", keys)


def face_track(steps, total_end):
    keys = [K(f, v, "step") for f, v in steps]
    if keys[-1]["frame"] != total_end:
        keys.append(K(total_end, keys[-1]["value"], "step"))
    return CH("facing", keys)


def state_track(steps, total_end):
    keys = [K(f, v, "step") for f, v in steps]
    if keys[-1]["frame"] != total_end:
        keys.append(K(total_end, keys[-1]["value"], "step"))
    return CH("state.state", keys)


def z_track(steps, total_end):
    keys = [K(f, v, "step") for f, v in steps]
    if keys[-1]["frame"] != total_end:
        keys.append(K(total_end, keys[-1]["value"], "step"))
    return CH("z_index", keys)


def cue(cue_id, start, dur, mode, zoom=1, **kw):
    c = {"id": cue_id, "start_frame": start, "duration_frames": dur,
         "mode": mode, "zoom": zoom}
    c.update(kw)
    return c


def move_event(eid, subject, start, end, x0, y0, x1, y1, facing, src):
    return {
        "id": eid, "kind": "move", "subject": subject,
        "start_frame": start, "duration_frames": end - start, "end_frame": end,
        "source_ref": src,
        "from": {"x": x0, "y": y0}, "to": {"x": x1, "y": y1},
        "facing": facing,
    }


def interact_event(eid, subject, start, end, prop, point, action_id, contact, stand_x, px, py, src):
    return {
        "id": eid, "kind": "interact", "subject": subject,
        "start_frame": start, "duration_frames": end - start, "end_frame": end,
        "source_ref": src,
        "interact": {
            "prop": prop, "point": point, "action_id": action_id,
            "contact_frame": contact, "stand_x": stand_x,
            "point_world": {"x": px, "y": py},
        },
    }


def state_event(eid, subject, frame, field, value, src):
    return {
        "id": eid, "kind": "set_state", "subject": subject,
        "start_frame": frame, "duration_frames": 0, "end_frame": frame,
        "source_ref": src,
        "state": {"fields": [{"field": field, "value": value}]},
    }


def action_event(eid, subject, start, end, action_id, src):
    return {
        "id": eid, "kind": "action", "subject": subject,
        "start_frame": start, "duration_frames": end - start, "end_frame": end,
        "source_ref": src, "action_id": action_id,
    }


# ---------------------------------------------------------------------------
# 资产引用
# ---------------------------------------------------------------------------
def asset_use(ref, kind, desc_path, clip=None):
    d = {"ref": ref, "kind": kind, "version": 1,
         "descriptor": {"path": desc_path, "sha256": sha256_file(desc_path)}}
    if clip:
        d["clip"] = clip
    return d


def delivered_clip(category, name):
    base = "res://assets/delivered/%s/%s/v1" % (category, name)
    return {"sheet_png": base + "/%s_sheet.png" % name,
            "sheet_json": base + "/%s_sheet.json" % name}


def sprint_clip(category, name):
    base = "res://assets/sprint01/%s/%s/v1" % (category, name)
    return {"sheet_png": base + "/%s_sheet.png" % name,
            "sheet_json": base + "/%s_sheet.json" % name}


A_SCOUT = ("character/pilot_scout@1", "character", os.path.join(ANIM_DESC, "character", "pilot_scout@1.json"), None)
A_KNIGHT = ("character/hero_knight@1", "character",
            os.path.join(SPRINT_DESC, "character", "hero_knight@1.json"), None)
A_LETTER = ("prop/letter@1", "prop",
            os.path.join(SPRINT_DESC, "prop", "letter@1.json"), sprint_clip("prop", "letter"))
A_FENCE = ("prop/fg_fence@1", "prop",
           os.path.join(SPRINT_DESC, "prop", "fg_fence@1.json"), sprint_clip("prop", "fg_fence"))
A_DUSK = ("scene/platform_dusk@1", "scene",
          os.path.join(ANIM_DESC, "scene", "platform_dusk@1.json"), delivered_clip("scene", "platform_dusk"))
A_YARD = ("scene/yard_day@1", "scene",
          os.path.join(SPRINT_DESC, "scene", "yard_day@1.json"), sprint_clip("scene", "yard_day"))
A_ROOM = ("scene/room_interior@1", "scene",
          os.path.join(SPRINT_DESC, "scene", "room_interior@1.json"), sprint_clip("scene", "room_interior"))


def assets_of(refs):
    return [asset_use(*r) for r in refs]


# ---------------------------------------------------------------------------
# 场景定义
# ---------------------------------------------------------------------------
SCOUT_FOOT = {"x": 16, "y": 31}
KNIGHT_FOOT = {"x": 14, "y": 31}


def scene_dusk(props):
    return {
        "id": "platform-dusk",
        "stage": {"width": 320, "height": 180},
        "ground_y": 139,
        "walk_bounds": {"left": 8, "right": 306},
        "obstacles": [
            {"id": "crate", "rect": [56, 121, 82, 139], "blocking": True},
            {"id": "panel_box", "rect": [24, 109, 44, 139], "blocking": True},
            {"id": "lamp_post", "rect": [239, 46, 255, 139], "blocking": True},
        ],
        "backdrop": {"color": "#151433", "asset_ref": "scene/platform_dusk@1"},
        "actors": [
            {"id": "scout-a", "asset_ref": "character/pilot_scout@1",
             "position": {"x": 130, "y": 139}, "facing": "right",
             "initial_action": "idle", "z_index": 1, "foot_anchor": SCOUT_FOOT},
            {"id": "scout-b", "asset_ref": "character/pilot_scout@1",
             "position": {"x": 96, "y": 139}, "facing": "right",
             "initial_action": "idle", "z_index": 0, "foot_anchor": SCOUT_FOOT},
        ],
        "props": props,
    }


def scene_yard(waiter_facing):
    return {
        "id": "yard-day",
        "stage": {"width": 320, "height": 180},
        "ground_y": 139,
        "walk_bounds": {"left": 8, "right": 286},
        "obstacles": [
            {"id": "tree", "rect": [50, 102, 62, 139], "blocking": True},
            {"id": "fence", "rect": [290, 118, 319, 139], "blocking": True},
        ],
        "backdrop": {"color": "#8fc7e8", "asset_ref": "scene/yard_day@1"},
        "actors": [
            {"id": "courier", "asset_ref": "character/pilot_scout@1",
             "position": {"x": 20, "y": 139}, "facing": "right",
             "initial_action": "idle", "z_index": 1, "foot_anchor": SCOUT_FOOT},
            {"id": "waiter", "asset_ref": "character/hero_knight@1",
             "position": {"x": 260, "y": 139}, "facing": waiter_facing,
             "initial_action": "idle", "z_index": 0, "foot_anchor": KNIGHT_FOOT},
        ],
        "props": [
            {"id": "letter", "asset_ref": "prop/letter@1",
             "position": {"x": 238, "y": 139}, "facing": "right",
             "initial_state": "idle", "z_index": 0},
        ],
    }


def scene_room():
    return {
        "id": "room-interior",
        "stage": {"width": 320, "height": 180},
        "ground_y": 139,
        "walk_bounds": {"left": 8, "right": 316},
        "obstacles": [
            {"id": "table", "rect": [222, 118, 272, 139], "blocking": True},
        ],
        "backdrop": {"color": "#7a6a58", "asset_ref": "scene/room_interior@1"},
        "actors": [
            {"id": "waiter", "asset_ref": "character/hero_knight@1",
             "position": {"x": 205, "y": 139}, "facing": "right",
             "initial_action": "idle", "z_index": 0, "foot_anchor": KNIGHT_FOOT},
        ],
        "props": [
            {"id": "letter", "asset_ref": "prop/letter@1",
             "position": {"x": 234, "y": 127}, "facing": "right",
             "initial_state": "placed", "z_index": 1},
        ],
    }


# ---------------------------------------------------------------------------
# IR 文档
# ---------------------------------------------------------------------------
def build_doc(project_id, title, total, assets, scenes, shots, syncs, out_root, spec):
    spec_path = os.path.join(OUT_IR, "specs", project_id + ".spec.json")
    write_json(spec_path, spec)
    doc = {
        "ir": "production-ir/1",
        "ir_version": 1,
        "project": {
            "id": project_id, "title": title, "fps": 30,
            "canvas": {"width": 320, "height": 180},
            "frame_count": total, "duration_ms": total * 1000 // 30,
        },
        "provenance": {
            "source_kind": "manual",
            "source": {"path": spec_path, "sha256": sha256_file(spec_path)},
            "compiler": {"name": "sprint01-ir-authoring", "version": "1.0.0"},
            "warnings": [],
        },
        "assets": assets,
        "scenes": scenes,
        "shots": shots,
        "timeline": {"shot_order": [s["id"] for s in shots], "total_frames": total},
        "sync": syncs,
        "render": {
            "renderer": "godot-2d",
            "engine": {"name": "godot", "version": "4.7.2", "binary": GODOT,
                       "project_path": ENGINE_PROJECT},
            "spec": {
                "width": 320, "height": 180, "fps": 30,
                "frame_range": {"start": 0, "end": total},
                "pixel_format": "RGBA8", "texture_filter": "nearest",
                "scale_mode": "integer",
            },
            "output": {"root": out_root, "format": "png", "pattern": "frame%08d.png"},
            "determinism": {"double_run": True, "compare": "sha256"},
            "quality_profile": "quality-profile-pixel-animation-v1",
        },
    }
    path = os.path.join(OUT_IR, project_id + ".json")
    write_json(path, doc)
    return path


# ---------------------------------------------------------------------------
# 探针 1：双角色遮挡换序 + 纵深 + 前景遮挡（platform_dusk，150 帧）
# ---------------------------------------------------------------------------
def build_probe_occlusion():
    total = 150
    shots = [{
        "id": "shot-01", "scene_id": "platform-dusk",
        "start_frame": 0, "end_frame": total,
        "intent": "scout-b 穿越 scout-a（z_index 换序遮挡）→ 纵深走向镜头前景（motion.y）→ 被前景栅栏遮挡",
        "camera": {"cues": [cue("cam-fixed", 0, total, "fixed", 1,
                                position={"x": 160, "y": 90})]},
        "events": [
            move_event("b-cross", "scout-b", 10, 110, 96, 139, 200, 139, "right",
                       "probe-occlusion-depth.spec.json#events[b-cross]"),
        ],
        "tracks": [
            TR("scout-b", "actor", [
                lin_x(0, 10, 110, 96, 200, total),
                CH("motion.y", [K(0, 139), K(110, 139, "linear"), K(140, 166), K(total, 166)]),
                act_track([(0, "idle"), (10, "walk"), (140, "idle")], total),
                face_track([(0, "right")], total),
                z_track([(0, -1), (55, -1), (56, 2)], total),
            ]),
            TR("scout-a", "actor", [
                CH("motion.x", [K(0, 130), K(total, 130)]),
                const_y(139, 0, total),
                act_track([(0, "idle")], total),
                face_track([(0, "right")], total),
            ]),
        ],
    }]
    syncs = [{
        "id": "sync-occlusion-swap", "frame": 56, "kind": "state",
        "subjects": ["scout-b"],
        "note": "z_index 由 -1 步进到 2：重叠区间内遮挡关系换序（先 B 在 A 后，再 B 在 A 前）",
    }]
    spec = {
        "spec": "sprint01-build-ir/1", "project_id": "probe-occlusion-depth",
        "intent": "验证双角色同屏、z_index 轨道遮挡换序、motion.y 纵深移动、前景道具遮挡",
        "params": {
            "scene": "platform-dusk", "cross": {"frames": [10, 110], "x": [96, 200]},
            "z_swap_frame": 56, "depth_via": "motion.y track（契约语义：move 事件必须落在地面线，纵深只能用轨道表达）",
            "depth": {"frames": [110, 140], "y": [139, 166]},
            "fg_fence": {"position": [160, 176], "z_index": 30},
            "expected_limitations": ["scout-b 纵深段 foot_err>0（契约 v1 单地面线，QA 走 sprint 专用校验）"],
        },
    }
    return build_doc("probe-occlusion-depth", "探针：双角色遮挡换序 + 纵深 + 前景遮挡",
                     total, assets_of([A_DUSK, A_SCOUT, A_FENCE]),
                     [scene_dusk([
                         {"id": "fence", "asset_ref": "prop/fg_fence@1",
                          "position": {"x": 160, "y": 176}, "facing": "right",
                          "initial_state": "idle", "z_index": 30}])],
                     shots, syncs, os.path.join(EVIDENCE, "probe-occlusion-depth"), spec)


# ---------------------------------------------------------------------------
# 探针 2：切镜 + 场景切换 + zoom/pan（240 帧）
# ---------------------------------------------------------------------------
def build_probe_shots():
    shots = [
        {
            "id": "shot-01", "scene_id": "platform-dusk",
            "start_frame": 0, "end_frame": 120,
            "intent": "室外场景：fixed 广角 → cut 到 follow zoom2",
            "camera": {"cues": [
                cue("cam-wide", 0, 60, "fixed", 1, position={"x": 160, "y": 90}),
                cue("cam-follow", 60, 60, "follow", 2, target="scout-a",
                    offset={"x": 0, "y": -29},
                    clamp={"x": [80, 240], "y": [45, 135]}),
            ]},
            "events": [
                move_event("scout-walk", "scout-a", 10, 100, 130, 139, 200, 139, "right",
                           "probe-shots-scenes.spec.json#events[scout-walk]"),
            ],
            "tracks": [
                TR("scout-a", "actor", [
                    lin_x(0, 10, 100, 130, 200, 120),
                    const_y(139, 0, 120),
                    act_track([(0, "idle"), (10, "walk"), (100, "idle")], 120),
                    face_track([(0, "right")], 120),
                ]),
            ],
        },
        {
            "id": "shot-02", "scene_id": "room-interior",
            "start_frame": 120, "end_frame": 240,
            "intent": "cut 切到另一场景（室内）：zoom2 固定 → pan → 固定",
            "camera": {"cues": [
                cue("cam-room-fixed", 120, 60, "fixed", 2, position={"x": 232, "y": 120}),
                cue("cam-room-pan", 180, 40, "pan", 2,
                    **{"from": {"x": 232, "y": 118}, "to": {"x": 238, "y": 124}}),
                cue("cam-room-close", 220, 20, "fixed", 2, position={"x": 238, "y": 124}),
            ]},
            "events": [
                action_event("waiter-idle-hold", "waiter", 130, 160, "idle",
                             "probe-shots-scenes.spec.json#events[waiter-idle-hold]"),
            ],
            "tracks": [
                TR("waiter", "actor", [
                    CH("motion.x", [K(120, 205), K(240, 205)]),
                    const_y(139, 120, 240),
                    act_track([(120, "idle")], 240),
                    face_track([(120, "right")], 240),
                ]),
                TR("letter", "prop", [
                    state_track([(120, "placed")], 240),
                ]),
            ],
        },
    ]
    spec = {
        "spec": "sprint01-build-ir/1", "project_id": "probe-shots-scenes",
        "intent": "验证多镜头 cut、场景切换（室外→室内）、zoom 变化、pan 相机、跨镜头道具状态",
        "params": {
            "shots": [
                {"id": "shot-01", "scene": "platform-dusk", "camera": ["fixed z1", "follow z2"]},
                {"id": "shot-02", "scene": "room-interior", "camera": ["fixed z2", "pan z2", "fixed z2"]},
            ],
        },
    }
    return build_doc("probe-shots-scenes", "探针：切镜 + 场景切换 + zoom/pan",
                     240, assets_of([A_DUSK, A_ROOM, A_SCOUT, A_KNIGHT, A_LETTER]),
                     [scene_dusk([]), scene_room()],
                     shots, [], os.path.join(EVIDENCE, "probe-shots-scenes"), spec)


# ---------------------------------------------------------------------------
# 《最后一封信》三镜头 450 帧
# ---------------------------------------------------------------------------
def build_film():
    total = 450
    shots = [
        {
            "id": "shot-01", "scene_id": "yard-day",
            "start_frame": 0, "end_frame": 150,
            "intent": "室外广角：邮差沿路进院（walk 20→150），等待者在远处站立（面向右，望向别处）",
            "camera": {"cues": [
                cue("cam-wide", 0, 150, "fixed", 1, position={"x": 160, "y": 90}),
            ]},
            "events": [
                move_event("courier-enter", "courier", 15, 95, 20, 139, 150, 139, "right",
                           "last-letter-film.spec.json#events[courier-enter]"),
            ],
            "tracks": [
                TR("courier", "actor", [
                    lin_x(0, 15, 95, 20, 150, 150),
                    const_y(139, 0, 150),
                    act_track([(0, "idle"), (15, "walk"), (95, "idle")], 150),
                    face_track([(0, "right")], 150),
                ]),
                TR("waiter", "actor", [
                    CH("motion.x", [K(0, 260), K(150, 260)]),
                    const_y(139, 0, 150),
                    act_track([(0, "idle")], 150),
                    face_track([(0, "right")], 150),
                ]),
                TR("letter", "prop", [state_track([(0, "idle")], 150)]),
            ],
        },
        {
            "id": "shot-02", "scene_id": "yard-day",
            "start_frame": 150, "end_frame": 330,
            "intent": "中景跟随：邮差接近等待者 → press_stand 递出（contact@240）→ 信件 placed + 等待者转身面向信件",
            "camera": {"cues": [
                cue("cam-follow", 150, 90, "follow", 2, target="courier",
                    offset={"x": 0, "y": -29},
                    clamp={"x": [80, 240], "y": [45, 135]}),
                cue("cam-handoff-close", 240, 90, "close_up", 2,
                    position={"x": 232, "y": 124}),
            ]},
            "events": [
                move_event("courier-approach", "courier", 150, 232, 150, 139, 227, 139, "right",
                           "last-letter-film.spec.json#events[courier-approach]"),
                interact_event("courier-drop", "courier", 232, 268, "letter", "drop",
                               "press_stand", 240, 227, 238, 124,
                               "last-letter-film.spec.json#events[courier-drop]"),
                state_event("letter-placed", "letter", 240, "state", "placed",
                            "last-letter-film.spec.json#events[letter-placed]"),
            ],
            "tracks": [
                TR("courier", "actor", [
                    CH("motion.x", [K(150, 150, "linear"), K(232, 227), K(330, 227)]),
                    const_y(139, 150, 330),
                    act_track([(150, "walk"), (232, "press_stand"), (268, "idle")], 330),
                    face_track([(150, "right")], 330),
                ]),
                TR("waiter", "actor", [
                    CH("motion.x", [K(150, 260), K(330, 260)]),
                    const_y(139, 150, 330),
                    act_track([(150, "idle")], 330),
                    face_track([(150, "right"), (240, "left")], 330),
                ]),
                TR("letter", "prop", [state_track([(150, "idle"), (240, "placed")], 330)]),
            ],
        },
        {
            "id": "shot-03", "scene_id": "room-interior",
            "start_frame": 330, "end_frame": 450,
            "intent": "切镜到室内特写：等待者立于桌旁看信，pan 微移后定格结束",
            "camera": {"cues": [
                cue("cam-room-pan", 330, 90, "pan", 2,
                    **{"from": {"x": 232, "y": 118}, "to": {"x": 238, "y": 124}}),
                cue("cam-room-hold", 420, 30, "fixed", 2, position={"x": 238, "y": 124}),
            ]},
            "events": [
                action_event("waiter-gaze", "waiter", 390, 420, "idle",
                             "last-letter-film.spec.json#events[waiter-gaze]"),
            ],
            "tracks": [
                TR("waiter", "actor", [
                    CH("motion.x", [K(330, 205), K(450, 205)]),
                    const_y(139, 330, 450),
                    act_track([(330, "idle")], 450),
                    face_track([(330, "right")], 450),
                ]),
                TR("letter", "prop", [state_track([(330, "placed")], 450)]),
            ],
        },
    ]
    syncs = [
        {"id": "sync-contact-240", "frame": 240, "kind": "contact",
         "subjects": ["courier", "letter"],
         "note": "interact.contact_frame 240 = 递信接触（press_stand 第 8 帧）"},
        {"id": "sync-letter-240", "frame": 240, "kind": "state",
         "subjects": ["letter"], "note": "信件 placed 与接触同帧"},
        {"id": "sync-reaction-240", "frame": 240, "kind": "state",
         "subjects": ["waiter"], "note": "等待者 facing right→left 转身，与接触同帧（反应）"},
    ]
    spec = {
        "spec": "sprint01-build-ir/1", "project_id": "last-letter-film",
        "intent": "《最后一封信》人工固定剧本：三镜头（室外广角/室外特写递信/室内看信），450 帧 15s",
        "params": {
            "shots": [
                {"id": "shot-01", "scene": "yard-day", "frames": [0, 150], "camera": "fixed z1 广角"},
                {"id": "shot-02", "scene": "yard-day", "frames": [150, 330],
                 "camera": ["follow z2", "close_up z2"],
                 "events": ["courier-approach", "courier-drop@240", "letter-placed@240", "waiter-turn@240"]},
                {"id": "shot-03", "scene": "room-interior", "frames": [330, 450],
                 "camera": ["pan z2", "fixed z2"]},
            ],
            "handoff": {"stand_x": 227, "letter": [238, 139], "point_world": [238, 124],
                        "hand_offset": [11, -15]},
            "known_limitations": [
                "等待者反应仅为面向变化（hero_knight 无专用反应动作资产）",
                "递交表达为『放置 + 状态变化』：无手持物品/真正传递动画（能力清单已标注）",
            ],
        },
    }
    return build_doc("last-letter-film", "《最后一封信》三镜头测试片（sprint-01）",
                     total, assets_of([A_YARD, A_ROOM, A_SCOUT, A_KNIGHT, A_LETTER]),
                     [scene_yard("right"), scene_room()],
                     shots, syncs, os.path.join(EVIDENCE, "last-letter-film"), spec)


def main():
    os.makedirs(OUT_IR, exist_ok=True)
    outs = [build_probe_occlusion(), build_probe_shots(), build_film()]
    for p in outs:
        print("IR_OK %s sha256=%s" % (p, sha256_file(p)))


if __name__ == "__main__":
    main()
