#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AI 导演 DSL v0.1 — JSON 合法性与语义校验器。

纯 Python 标准库实现，无第三方依赖（不依赖 jsonschema）。

用法:
    python validate.py <文档.json> [--catalog <catalog.json>]

退出码:
    0 = 通过
    1 = 校验失败（JSON 语法 / 结构 / 语义错误）
    2 = 参数或 IO 错误

输出:
    通过:  "OK <文件>"
    失败:  逐条 "[ERROR] path: message" 与 "[WARN] path: message"
"""

import json
import os
import re
import sys
from collections import defaultdict

DSL = "director-dsl"
SCHEMA_VERSION = "0.1"
FPS_ONLY = 30
FACINGS = ("left", "right")
EVENT_TYPES = ("move", "interact", "set_state")
CAMERA_ACTIONS = ("fixed", "pan", "follow", "close_up")
AUDIO_TYPES = ("narration", "sfx", "music")
KINDS = ("press", "pull")
DEFAULT_GROUND_Y = 139
DEFAULT_BOUNDS = (8.0, 312.0)
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def is_str(v):
    return isinstance(v, str)


def is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def is_bool(v):
    return isinstance(v, bool)


def is_dict(v):
    return isinstance(v, dict)


def is_list(v):
    return isinstance(v, list)


class Validator:
    def __init__(self, catalog=None):
        self.errors = []
        self.warnings = []
        self.catalog = catalog or {}

    # ---- 记录 ----
    def err(self, path, msg):
        self.errors.append("[ERROR] %s: %s" % (path, msg))

    def warn(self, path, msg):
        self.warnings.append("[WARN] %s: %s" % (path, msg))

    @property
    def ok(self):
        return not self.errors

    # ---- 顶层 ----
    def validate_document(self, doc, source=""):
        if not is_dict(doc):
            self.err("$", "文档根必须是 JSON 对象")
            return

        if doc.get("dsl") != DSL:
            self.err("$.dsl", "必须为 %r" % DSL)
        if doc.get("schemaVersion") != SCHEMA_VERSION:
            self.err("$.schemaVersion", "必须为 %r" % SCHEMA_VERSION)

        kind = doc.get("kind")
        if kind not in ("document", "patch"):
            self.err("$.kind", "必须为 'document' 或 'patch'")
            return

        if kind == "document":
            self._require(doc, "$", ["project", "scenes", "timeline"])
            if "project" in doc:
                self._project(doc["project"], "$.project")
            if "scenes" in doc:
                self._scenes(doc["scenes"], "$.scenes", doc)
            if "timeline" in doc:
                self._timeline(doc["timeline"], "$.timeline", doc)
        else:
            self._require(doc, "$", ["base", "replace"])
            self._patch(doc, source)

    # ---- 基础字段辅助 ----
    def _require(self, obj, path, fields):
        for f in fields:
            if f not in obj:
                self.err(path, "缺少字段 %r" % f)

    def _position(self, pos, path):
        if not is_dict(pos):
            self.err(path, "位置必须为对象 {x, y}")
            return
        for k in ("x", "y"):
            if k not in pos:
                self.err(path, "位置缺少字段 %r" % k)
            elif not is_num(pos[k]):
                self.err("%s.%s" % (path, k), "必须为数值")

    def _facing(self, v, path):
        if v not in FACINGS:
            self.err(path, "朝向必须为 'left' 或 'right'，当前 %r" % (v,))

    def _color(self, v, path):
        if not is_str(v) or not COLOR_RE.match(v):
            self.err(path, "颜色必须为 #RRGGBB，当前 %r" % (v,))

    def _asset_ref(self, obj, path):
        self._require(obj, path, ["assetId", "assetVersion"])
        for k in ("assetId", "assetVersion"):
            if k in obj and (not is_str(obj[k]) or obj[k] == ""):
                self.err("%s.%s" % (path, k), "必须为非空字符串")
        if self.catalog and is_str(obj.get("assetId")) and is_str(obj.get("assetVersion")):
            self._check_catalog(obj, path)

    def _check_catalog(self, obj, path):
        kind = "actor" if obj.get("__kind__") == "actor" else "prop"
        key = "%s@%s" % (obj["assetId"], obj["assetVersion"])
        table = self.catalog.get(kind, {})
        if key not in table:
            self.err(path, "资产引用 %r 在素材服务目录 %r 中不存在" % (key, kind))

    # ---- project ----
    def _project(self, p, path):
        self._require(p, path, ["id", "title", "fps", "width", "height"])
        for k in ("id", "title"):
            if k in p and (not is_str(p[k]) or p[k] == ""):
                self.err("%s.%s" % (path, k), "必须为非空字符串")
        if "fps" in p:
            if p["fps"] != FPS_ONLY:
                self.err("%s.fps" % path, "v0.1 仅支持 %d FPS，当前 %r" % (FPS_ONLY, p["fps"]))
        for k in ("width", "height"):
            if k in p and (not is_int(p[k]) or p[k] < 1):
                self.err("%s.%s" % (path, k), "必须为 >= 1 的整数")
        if "script" in p:
            self._script(p["script"], "%s.script" % path)

    def _script(self, s, path):
        if not is_dict(s):
            self.err(path, "必须为对象")
            return
        if "beats" in s:
            if not is_list(s["beats"]) or not all(is_str(x) for x in s["beats"]):
                self.err("%s.beats" % path, "必须为字符串数组")

    # ---- scenes ----
    def _scenes(self, scenes, path, doc):
        if not is_list(scenes) or len(scenes) == 0:
            self.err(path, "必须为非空数组")
            return
        seen = set()
        for i, sc in enumerate(scenes):
            p = "%s[%d]" % (path, i)
            if not is_dict(sc):
                self.err(p, "必须为对象")
                continue
            sid = sc.get("id")
            if not is_str(sid) or sid == "":
                self.err(p, "缺少非空字段 'id'")
            elif sid in seen:
                self.err("%s.id" % p, "场景 id %r 重复" % sid)
            else:
                seen.add(sid)
            self._scene(sc, p, doc)

    def _scene(self, sc, path, doc):
        self._require(sc, path, ["actors", "props"])
        ground_y = sc.get("groundY", DEFAULT_GROUND_Y)
        if not is_num(ground_y):
            self.err("%s.groundY" % path, "必须为数值")
            ground_y = DEFAULT_GROUND_Y
        width = sc.get("width", doc.get("project", {}).get("width", 320))
        height = sc.get("height", doc.get("project", {}).get("height", 180))
        bounds = self._bounds(sc, path, ground_y, width)

        for k in ("actors", "props"):
            arr = sc.get(k, [])
            if not is_list(arr):
                self.err("%s.%s" % (path, k), "必须为数组")
                continue
            kind = "actor" if k == "actors" else "prop"
            seen = set()
            for j, ent in enumerate(arr):
                p = "%s.%s[%d]" % (path, k, j)
                if not is_dict(ent):
                    self.err(p, "必须为对象")
                    continue
                eid = ent.get("id")
                if not is_str(eid) or eid == "":
                    self.err(p, "缺少非空字段 'id'")
                elif eid in seen:
                    self.err("%s.id" % p, "对象 id %r 在同一场景中重复" % eid)
                else:
                    seen.add(eid)
                self._entity(ent, p, kind, ground_y, bounds)

        if "obstacles" in sc:
            self._obstacles(sc["obstacles"], "%s.obstacles" % path, width, height)
        if "backdrop" in sc:
            self._color(sc["backdrop"], "%s.backdrop" % path)

    def _bounds(self, sc, path, ground_y, width):
        b = sc.get("bounds", {"left": DEFAULT_BOUNDS[0], "right": DEFAULT_BOUNDS[1]})
        if not is_dict(b):
            self.err("%s.bounds" % path, "必须为对象 {left, right}")
            return DEFAULT_BOUNDS
        for k in ("left", "right"):
            if k not in b or not is_num(b[k]):
                self.err("%s.bounds.%s" % (path, k), "必须为数值")
                return DEFAULT_BOUNDS
        if b.get("left", 0) >= b.get("right", 0):
            self.err("%s.bounds" % path, "必须满足 left < right")
        return (float(b["left"]), float(b["right"]))

    def _entity(self, ent, path, kind, ground_y, bounds):
        ent["__kind__"] = kind  # 供 _check_catalog 使用（临时标记）
        self._require(ent, path, ["id", "assetId", "assetVersion", "position", "facing"])
        self._asset_ref(ent, path)
        if "position" in ent:
            self._position(ent["position"], "%s.position" % path)
            pos = ent["position"]
            if is_dict(pos) and "y" in pos and is_num(pos["y"]) and pos["y"] != ground_y:
                self.err("%s.position.y" % path,
                         "对象锚点 y 必须等于场景 groundY(%s)，当前 %s（v0.1 无垂直位移）" % (ground_y, pos["y"]))
            if is_dict(pos) and "x" in pos and is_num(pos["x"]):
                x = float(pos["x"])
                if x < bounds[0] or x > bounds[1]:
                    self.err("%s.position.x" % path,
                             "初始 x %s 超出活动范围 [%s, %s]" % (x, bounds[0], bounds[1]))
        if "facing" in ent:
            self._facing(ent["facing"], "%s.facing" % path)
        if "state" in ent and not is_dict(ent["state"]):
            self.err("%s.state" % path, "必须为对象")

    def _obstacles(self, obs, path, width, height):
        if not is_list(obs):
            self.err(path, "必须为数组")
            return
        seen = set()
        for j, o in enumerate(obs):
            p = "%s[%d]" % (path, j)
            if not is_dict(o):
                self.err(p, "必须为对象")
                continue
            oid = o.get("id")
            if not is_str(oid) or oid == "":
                self.err(p, "缺少非空字段 'id'")
            elif oid in seen:
                self.err("%s.id" % p, "障碍物 id %r 重复" % oid)
            else:
                seen.add(oid)
            if "rect" not in o:
                self.err(p, "缺少字段 'rect'")
            else:
                r = o["rect"]
                if not is_list(r) or len(r) != 4 or not all(is_num(v) for v in r):
                    self.err("%s.rect" % p, "必须为 4 个数值 [left, top, right, bottom]")
                else:
                    l, t, r, b = (float(v) for v in r)
                    if l >= r or t >= b:
                        self.err("%s.rect" % p, "必须满足 left<right 且 top<bottom")
                    if l < 0 or t < 0 or r > width or b > height:
                        self.err("%s.rect" % p, "矩形超出场景范围 [0,%s]x[0,%s]" % (width, height))
            if "blocking" in o and not is_bool(o["blocking"]):
                self.err("%s.blocking" % p, "必须为布尔值")

    # ---- timeline ----
    def _timeline(self, shots, path, doc, scenes_list=None):
        if not is_list(shots) or len(shots) == 0:
            self.err(path, "必须为非空数组")
            return
        if scenes_list is None:
            scenes_list = doc.get("scenes", [])
        scenes = self._scene_index(scenes_list)
        seen = set()
        prev_end = -1
        for i, sh in enumerate(shots):
            p = "%s[%d]" % (path, i)
            if not is_dict(sh):
                self.err(p, "必须为对象")
                continue
            sid = sh.get("id")
            if not is_str(sid) or sid == "":
                self.err(p, "缺少非空字段 'id'")
            elif sid in seen:
                self.err("%s.id" % p, "镜头 id %r 重复" % sid)
            else:
                seen.add(sid)
            self._shot(sh, p, scenes, prev_end)
            if is_int(sh.get("start")) and is_int(sh.get("end")):
                prev_end = sh["end"]

    def _scene_index(self, scenes_list):
        idx = {}
        for sc in scenes_list:
            if is_dict(sc) and is_str(sc.get("id")):
                idx[sc["id"]] = sc
        return idx

    def _shot(self, sh, path, scenes, prev_end):
        self._require(sh, path, ["scene", "start", "end", "camera", "events"])
        if "scene" in sh:
            if sh["scene"] not in scenes:
                self.err("%s.scene" % path, "引用的场景 %r 不存在" % sh["scene"])
        start = sh.get("start")
        end = sh.get("end")
        if not is_int(start) or start < 0:
            self.err("%s.start" % path, "必须为 >= 0 的整数")
        if not is_int(end) or end < 0:
            self.err("%s.end" % path, "必须为 >= 0 的整数")
        if is_int(start) and is_int(end):
            if start >= end:
                self.err(path, "必须满足 start < end")
            elif start < prev_end:
                self.err(path, "镜头时间区间与前一镜头重叠（start=%s < 前一 end=%s）" % (start, prev_end))

        scene = scenes.get(sh.get("scene"), {})
        entities = self._entity_index(scene)
        ground_y = scene.get("groundY", DEFAULT_GROUND_Y)
        bounds = self._plain_bounds(scene)
        if "camera" in sh:
            self._camera(sh["camera"], "%s.camera" % path, start, end, entities)
        if "events" in sh:
            self._events(sh["events"], "%s.events" % path, start, end, entities, ground_y, bounds)
        if "media" in sh:
            self._media(sh["media"], "%s.media" % path, start, end)

    def _plain_bounds(self, scene):
        b = scene.get("bounds", {"left": DEFAULT_BOUNDS[0], "right": DEFAULT_BOUNDS[1]})
        if is_dict(b) and is_num(b.get("left")) and is_num(b.get("right")):
            return (float(b["left"]), float(b["right"]))
        return DEFAULT_BOUNDS

    def _entity_index(self, scene):
        idx = {}
        for key in ("actors", "props", "obstacles"):
            for ent in scene.get(key, []):
                if is_dict(ent) and is_str(ent.get("id")):
                    idx[ent["id"]] = (key, ent)
        return idx

    # ---- camera ----
    def _camera(self, cues, path, start, end, entities):
        if not is_list(cues):
            self.err(path, "必须为数组")
            return
        seen = set()
        intervals = []
        for j, c in enumerate(cues):
            p = "%s[%d]" % (path, j)
            if not is_dict(c):
                self.err(p, "必须为对象")
                continue
            cid = c.get("id")
            if not is_str(cid) or cid == "":
                self.err(p, "缺少非空字段 'id'")
            elif cid in seen:
                self.err("%s.id" % p, "cue id %r 重复" % cid)
            else:
                seen.add(cid)
            self._cue_time(c, p, start, end)
            action = c.get("action")
            if action not in CAMERA_ACTIONS:
                self.err("%s.action" % p, "必须为 %s 之一" % (CAMERA_ACTIONS,))
                continue
            if action == "fixed":
                if "position" in c:
                    self._position(c["position"], "%s.position" % p)
                else:
                    self.err(p, "fixed 镜头需要 'position'")
            elif action == "pan":
                for k in ("from", "to"):
                    if k in c:
                        self._position(c[k], "%s.%s" % (p, k))
                    else:
                        self.err(p, "pan 镜头需要 '%s'" % k)
            elif action == "follow":
                if "target" not in c or not is_str(c["target"]):
                    self.err(p, "follow 镜头需要字符串字段 'target'")
                elif c["target"] not in entities or entities[c["target"]][0] != "actors":
                    self.err("%s.target" % p, "跟随目标 %r 不是场景中的角色" % c["target"])
                if "offset" in c:
                    self._position(c["offset"], "%s.offset" % p)
                if "clamp" in c:
                    self._clamp(c["clamp"], "%s.clamp" % p)
            elif action == "close_up":
                if "position" in c:
                    self._position(c["position"], "%s.position" % p)
                else:
                    self.err(p, "close_up 镜头需要 'position'")
                if "zoom" not in c or not is_num(c["zoom"]) or c["zoom"] <= 0:
                    self.err(p, "close_up 镜头需要 zoom > 0")
            if "zoom" in c and (not is_num(c["zoom"]) or c["zoom"] <= 0):
                self.err("%s.zoom" % p, "必须为 > 0 的数值")
            if is_int(c.get("start")) and is_int(c.get("duration")) and c["duration"] > 0:
                intervals.append((c["start"], c["start"] + c["duration"], p))
        self._check_overlap(intervals, "镜头 cue")

    def _clamp(self, cl, path):
        if not is_dict(cl):
            self.err(path, "必须为对象")
            return
        for axis in ("x", "y"):
            if axis in cl:
                v = cl[axis]
                if not is_list(v) or len(v) != 2 or not all(is_num(n) for n in v) or v[0] > v[1]:
                    self.err("%s.%s" % (path, axis), "必须为 [min, max] 两个数值且 min<=max")

    # ---- events ----
    def _events(self, events, path, start, end, entities, ground_y, bounds):
        if not is_list(events):
            self.err(path, "必须为数组")
            return
        seen = set()
        subject_intervals = defaultdict(list)
        all_ids = set()
        for j, e in enumerate(events):
            p = "%s[%d]" % (path, j)
            if not is_dict(e):
                self.err(p, "必须为对象")
                continue
            eid = e.get("id")
            if not is_str(eid) or eid == "":
                self.err(p, "缺少非空字段 'id'")
            elif eid in seen:
                self.err("%s.id" % p, "事件 id %r 重复" % eid)
            else:
                seen.add(eid)
                all_ids.add(eid)
            self._event(e, p, start, end, entities, ground_y, bounds)
            if is_str(e.get("subject")) and is_int(e.get("start")) and is_int(e.get("duration")):
                subject_intervals[e["subject"]].append((e["start"], e["start"] + e["duration"], p))
        # 并行动作规则：同一 subject 不允许重叠帧窗口
        for subject, ivs in subject_intervals.items():
            self._check_overlap(ivs, "subject %r 的事件" % subject)
        # when.after 引用校验
        self._check_when_after(events, all_ids)

    def _event(self, e, path, start, end, entities, ground_y, bounds):
        self._require(e, path, ["subject", "start", "duration", "type"])
        subject = e.get("subject")
        if is_str(subject) and subject not in entities:
            self.err("%s.subject" % path, "对象 %r 不在该镜头的场景中" % subject)
        self._cue_time(e, path, start, end)
        etype = e.get("type")
        if etype not in EVENT_TYPES:
            self.err("%s.type" % path, "必须为 %s 之一" % (EVENT_TYPES,))
            return
        subject_kind = entities.get(subject, (None,))[0] if is_str(subject) else None

        if etype == "move":
            if subject_kind != "actors":
                self.err(path, "move 只能作用于角色（当前 subject 类型为 %s）" % subject_kind)
            if "to" not in e:
                self.err(path, "move 需要 'to'")
            else:
                self._position(e["to"], "%s.to" % path)
                to = e["to"]
                if is_dict(to) and "y" in to and is_num(to["y"]) and to["y"] != ground_y:
                    self.err("%s.to.y" % path,
                             "move 目标 y 必须等于场景 groundY(%s)，当前 %s（v0.1 无垂直位移）" % (ground_y, to["y"]))
                if is_dict(to) and "x" in to and is_num(to["x"]):
                    x = float(to["x"])
                    if x < bounds[0] or x > bounds[1]:
                        self.err("%s.to.x" % path,
                                 "move 目标 x %s 超出活动范围 [%s, %s]" % (x, bounds[0], bounds[1]))
            if is_int(e.get("duration")) and e["duration"] < 1:
                self.err("%s.duration" % path, "move 需要 duration >= 1")
            if "facing" in e:
                self._facing(e["facing"], "%s.facing" % path)
            if "easing" in e and e["easing"] != "linear":
                self.err("%s.easing" % path, "v0.1 仅支持 'linear'")
        elif etype == "interact":
            if subject_kind != "actors":
                self.err(path, "interact 只能作用于角色（当前 subject 类型为 %s）" % subject_kind)
            for k in ("target", "point"):
                if k not in e or not is_str(e[k]):
                    self.err(path, "interact 需要字符串字段 '%s'" % k)
            target = e.get("target")
            if is_str(target):
                if target not in entities:
                    self.err("%s.target" % path, "目标 %r 不在该镜头的场景中" % target)
                elif entities[target][0] != "props":
                    self.err("%s.target" % path, "interact 目标 %r 不是道具" % target)
            if is_int(e.get("duration")) and e["duration"] < 1:
                self.err("%s.duration" % path, "interact 需要 duration >= 1")
            if "kind" in e and e["kind"] not in KINDS:
                self.err("%s.kind" % path, "必须为 %s 之一" % (KINDS,))
            if "pose" in e and (not is_str(e["pose"]) or e["pose"] == ""):
                self.err("%s.pose" % path, "必须为非空字符串")
        elif etype == "set_state":
            if subject_kind not in ("actors", "props", "obstacles"):
                self.err(path, "set_state 作用于未知对象 %r" % subject)
            if "state" not in e or not is_dict(e["state"]) or len(e["state"]) == 0:
                self.err(path, "set_state 需要非空对象 'state'")
            else:
                for k, v in e["state"].items():
                    if not isinstance(v, (str, int, float, bool)):
                        self.err("%s.state.%s" % (path, k), "状态值必须为字符串/数值/布尔")
            if is_int(e.get("duration")) and e["duration"] != 0:
                self.err("%s.duration" % path, "set_state 为瞬时事件，duration 必须为 0")
        if "when" in e:
            self._when(e["when"], "%s.when" % path, entities)

    def _cue_time(self, c, path, start, end):
        if "start" not in c or not is_int(c["start"]) or c["start"] < 0:
            self.err("%s.start" % path, "必须为 >= 0 的整数")
        if "duration" not in c or not is_int(c["duration"]) or c["duration"] < 0:
            self.err("%s.duration" % path, "必须为 >= 0 的整数")
        if is_int(c.get("start")) and is_int(c.get("duration")) and is_int(start) and is_int(end):
            s = c["start"]
            d = c["duration"]
            if s < start or s + d > end:
                self.err(path, "cue 帧区间 [%s, %s) 超出镜头区间 [%s, %s)" % (s, s + d, start, end))

    def _when(self, w, path, entities):
        if not is_dict(w):
            self.err(path, "必须为对象")
            return
        if "after" in w:
            a = w["after"]
            if is_str(a):
                pass
            elif is_list(a) and len(a) > 0 and all(is_str(x) for x in a):
                pass
            else:
                self.err("%s.after" % path, "必须为字符串或非空字符串数组")
        if "state" in w:
            s = w["state"]
            if not is_dict(s):
                self.err("%s.state" % path, "必须为对象")
                return
            for k in ("subject", "field", "equals"):
                if k not in s:
                    self.err("%s.state" % path, "缺少字段 %r" % k)
            if is_str(s.get("subject")) and s["subject"] not in entities:
                self.err("%s.state.subject" % path, "对象 %r 不在该镜头的场景中" % s["subject"])
            if "equals" in s and not isinstance(s["equals"], (str, int, float, bool)):
                self.err("%s.state.equals" % path, "必须为字符串/数值/布尔")

    def _check_when_after(self, events, all_ids):
        for j, e in enumerate(events):
            if not is_dict(e) or "when" not in e:
                continue
            w = e["when"]
            if not is_dict(w) or "after" not in w:
                continue
            refs = w["after"]
            if is_str(refs):
                refs = [refs]
            for r in refs:
                if not is_str(r) or r not in all_ids:
                    self.err("$.events[%d].when.after" % j, "引用的先行事件 %r 不存在（同一镜头内）" % r)

    def _check_overlap(self, intervals, what):
        intervals = sorted(intervals, key=lambda x: (x[0], x[1]))
        for i in range(len(intervals) - 1):
            a0, a1, pa = intervals[i]
            b0, b1, pb = intervals[i + 1]
            if a1 > b0:
                self.err(pa, "%s与 %s 帧区间重叠（[%s,%s) 与 [%s,%s)），不允许" % (what, pb, a0, a1, b0, b1))

    # ---- media ----
    def _media(self, m, path, start, end):
        if not is_dict(m):
            self.err(path, "必须为对象")
            return
        if "audio" in m:
            self._audio(m["audio"], "%s.audio" % path, start, end)
        if "subtitle" in m:
            self._subtitle(m["subtitle"], "%s.subtitle" % path, start, end)

    def _audio(self, cues, path, start, end):
        if not is_list(cues):
            self.err(path, "必须为数组")
            return
        seen = set()
        for j, c in enumerate(cues):
            p = "%s[%d]" % (path, j)
            if not is_dict(c):
                self.err(p, "必须为对象")
                continue
            cid = c.get("id")
            if not is_str(cid) or cid == "":
                self.err(p, "缺少非空字段 'id'")
            elif cid in seen:
                self.err("%s.id" % p, "cue id %r 重复" % cid)
            else:
                seen.add(cid)
            self._cue_time(c, p, start, end)
            if "type" not in c or c["type"] not in AUDIO_TYPES:
                self.err("%s.type" % p, "必须为 %s 之一" % (AUDIO_TYPES,))
            if "src" not in c or not is_str(c["src"]) or c["src"] == "":
                self.err("%s.src" % p, "必须为非空字符串")
            if "volume" in c and (not is_num(c["volume"]) or c["volume"] < 0 or c["volume"] > 1):
                self.err("%s.volume" % p, "必须为 [0,1] 的数值")
            if "text" in c and not is_str(c["text"]):
                self.err("%s.text" % p, "必须为字符串")

    def _subtitle(self, cues, path, start, end):
        if not is_list(cues):
            self.err(path, "必须为数组")
            return
        seen = set()
        for j, c in enumerate(cues):
            p = "%s[%d]" % (path, j)
            if not is_dict(c):
                self.err(p, "必须为对象")
                continue
            cid = c.get("id")
            if not is_str(cid) or cid == "":
                self.err(p, "缺少非空字段 'id'")
            elif cid in seen:
                self.err("%s.id" % p, "cue id %r 重复" % cid)
            else:
                seen.add(cid)
            self._cue_time(c, p, start, end)
            if "text" not in c or not is_str(c["text"]):
                self.err("%s.text" % p, "必须为非空字符串")

    # ---- patch ----
    def _patch(self, doc, source):
        base = doc.get("base")
        base_scenes = []
        if not is_str(base) or base == "":
            self.err("$.base", "必须为非空字符串")
        else:
            base_scenes = self._resolve_base(base, source)
        rep = doc.get("replace")
        if not is_dict(rep):
            self.err("$.replace", "必须为对象")
            return
        allowed = ("project", "scenes", "timeline")
        for key in rep:
            if key not in allowed:
                self.err("$.replace.%s" % key, "不支持的替换分区，仅支持 project/scenes/timeline")
        if "project" in rep:
            self._project(rep["project"], "$.replace.project")
        if "scenes" in rep:
            self._scenes(rep["scenes"], "$.replace.scenes", doc)
        if "timeline" in rep:
            merged = self._merge_scenes(rep.get("scenes", []), base_scenes)
            self._timeline(rep["timeline"], "$.replace.timeline", doc, scenes_list=merged)

    def _merge_scenes(self, replace_scenes, base_scenes):
        by_id = {}
        for sc in base_scenes:
            if is_dict(sc) and is_str(sc.get("id")):
                by_id[sc["id"]] = sc
        for sc in replace_scenes:
            if is_dict(sc) and is_str(sc.get("id")):
                by_id[sc["id"]] = sc
        return list(by_id.values())

    def _resolve_base(self, base, source):
        candidates = [base]
        if source:
            candidates.append(os.path.join(os.path.dirname(os.path.abspath(source)), base))
        found = None
        for c in candidates:
            if os.path.isfile(c):
                found = c
                break
        if found is None:
            self.warn("$.base", "基础文档未找到（%s），合并校验跳过" % base)
            return []
        try:
            with open(found, "r", encoding="utf-8") as f:
                base_doc = json.load(f)
            if not is_dict(base_doc) or base_doc.get("kind") != "document":
                self.err("$.base", "基础文档必须是 kind=document 的导演文档")
                return []
            return base_doc.get("scenes", [])
        except (OSError, ValueError) as e:
            self.err("$.base", "基础文档读取失败: %s" % e)
            return []


def load_catalog(path):
    if not path:
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        print("[WARN] 目录读取失败: %s" % e, file=sys.stderr)
        return {}
    if not is_dict(data):
        print("[WARN] 目录格式无效（应为对象）", file=sys.stderr)
        return {}
    return data


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    path = argv[1]
    catalog = None
    if "--catalog" in argv:
        i = argv.index("--catalog")
        if i + 1 < len(argv):
            catalog = load_catalog(argv[i + 1])
    try:
        with open(path, "r", encoding="utf-8") as f:
            text = f.read()
    except OSError as e:
        print("[ERROR] 无法读取文件 %s: %s" % (path, e))
        return 2
    try:
        doc = json.loads(text)
    except ValueError as e:
        print("[ERROR] JSON 语法错误: %s" % e)
        return 1
    v = Validator(catalog)
    v.validate_document(doc, source=path)
    for w in v.warnings:
        print(w)
    if v.ok:
        print("OK %s" % path)
        return 0
    for e in v.errors:
        print(e)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
