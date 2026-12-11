extends RefCounted
## production-ir/1 运行时模型。
##
## 职责：
##   * 解析并结构性校验 IR（不替代 contracts 的 JSON Schema，只保证渲染器不会读到坏数据）；
##   * 建立 tracks 的逐通道索引，并提供 30fps 整数帧取值（hold / linear / step）；
##   * 提供镜头查找与相机求值（fixed / pan / follow / close_up）。
##
## 帧号约定：tracks.keys / events.start_frame / camera.cues.start_frame 一律是**全局绝对帧号**。
## 契约 sem_production_ir 明确要求 track key 落在所属镜头的 [start_frame, end_frame] 内，
## 因此按绝对帧解释是唯一自洽的读法；若某个镜头的 cue/event/key 全部小于镜头起点，
## 则自动按“镜头相对帧”平移并留下 IR_FRAME_ORIGIN_SHIFTED 警告。

const EXPECTED_IR := "production-ir/1"
const CANVAS := Vector2i(320, 180)
const FPS := 30

var doc: Dictionary = {}
var errors: Array = []
var warnings: Array = []

var project_id := ""
var title := ""
var fps := FPS
var canvas := CANVAS
var frame_count := 0
var total_frames := 0

var assets: Dictionary = {}      # ref -> assetUse
var scenes: Dictionary = {}      # id -> scene
var shots: Array = []
var syncs: Array = []
var _track_index: Array = []     # 每镜头一份 {subject: {channel: keys}}
var _frame_origin: Array = []    # 每镜头一份帧原点（0 或 start_frame）


func load_ir(path: String) -> bool:
	if not FileAccess.file_exists(path):
		errors.append("IR 文件不存在: " + path)
		return false
	var text := FileAccess.get_file_as_string(path)
	var parsed: Variant = JSON.parse_string(text)
	if typeof(parsed) != TYPE_DICTIONARY:
		errors.append("IR 不是 JSON 对象: " + path)
		return false
	doc = parsed
	_parse()
	return errors.is_empty()


func _parse() -> void:
	if str(doc.get("ir", "")) != EXPECTED_IR:
		errors.append("ir 字段必须是 %s，实际 %s" % [EXPECTED_IR, str(doc.get("ir", ""))])
	if int(doc.get("ir_version", 0)) != 1:
		errors.append("ir_version 必须是 1")
	var p: Dictionary = doc.get("project", {})
	project_id = str(p.get("id", ""))
	title = str(p.get("title", ""))
	fps = int(p.get("fps", 0))
	var c: Dictionary = p.get("canvas", {})
	canvas = Vector2i(int(c.get("width", 0)), int(c.get("height", 0)))
	frame_count = int(p.get("frame_count", 0))
	if fps != FPS:
		errors.append("project.fps 必须是 30，实际 %d" % fps)
	if canvas != CANVAS:
		errors.append("project.canvas 必须是 320x180，实际 %s" % str(canvas))

	for use in doc.get("assets", []):
		assets[str(use.get("ref", ""))] = use
	for s in doc.get("scenes", []):
		scenes[str(s.get("id", ""))] = s
	shots = doc.get("shots", [])
	syncs = doc.get("sync", [])

	var tl: Dictionary = doc.get("timeline", {})
	total_frames = int(tl.get("total_frames", 0))
	if total_frames != frame_count:
		errors.append("timeline.total_frames(%d) != project.frame_count(%d)" % [total_frames, frame_count])
	if shots.is_empty():
		errors.append("shots 不能为空")

	var prev := 0
	for i in range(shots.size()):
		var sh: Dictionary = shots[i]
		var st := int(sh.get("start_frame", -1))
		var en := int(sh.get("end_frame", -1))
		if st != prev:
			errors.append("镜头 %s 起点 %d != 上一镜头终点 %d（时间轴不允许空隙/重叠）"
				% [str(sh.get("id", "")), st, prev])
		if en <= st:
			errors.append("镜头 %s end_frame(%d) 必须 > start_frame(%d)" % [str(sh.get("id", "")), en, st])
		prev = en
		var scene_id := str(sh.get("scene_id", ""))
		if not scenes.has(scene_id):
			errors.append("镜头 %s 引用不存在的场景 %s" % [str(sh.get("id", "")), scene_id])
		if sh.get("tracks", []).is_empty():
			errors.append("镜头 %s 没有 tracks" % str(sh.get("id", "")))
	if prev != total_frames:
		errors.append("末镜头 end_frame(%d) != timeline.total_frames(%d)" % [prev, total_frames])

	_build_track_index()
	_validate_instances()


func _build_track_index() -> void:
	_track_index.clear()
	_frame_origin.clear()
	for sh in shots:
		var idx := {}
		var min_frame := 1 << 30
		var max_frame := -1
		for tr in sh.get("tracks", []):
			var subject := str(tr.get("subject", ""))
			var chans := {}
			for ch in tr.get("channels", []):
				var keys: Array = ch.get("keys", [])
				chans[str(ch.get("channel", ""))] = keys
				for k in keys:
					var f := int(k.get("frame", 0))
					min_frame = mini(min_frame, f)
					max_frame = maxi(max_frame, f)
			idx[subject] = chans
		_track_index.append(idx)

		var origin := 0
		var start := int(sh.get("start_frame", 0))
		if start > 0 and max_frame >= 0 and max_frame < start:
			origin = start
			warnings.append("IR_FRAME_ORIGIN_SHIFTED %s: track key 全部 < start_frame，已按镜头相对帧 +%d 解释"
				% [str(sh.get("id", "")), start])
		_frame_origin.append(origin)

		# cue / event 帧同样按镜头原点检查
		var cam_block: Dictionary = sh.get("camera", {})
		var cues: Array = cam_block.get("cues", [])
		for cue in cues:
			var cs := int(cue.get("start_frame", 0))
			var ce := cs + int(cue.get("duration_frames", 0))
			var a := cs + origin
			var b := ce + origin
			if a < start or b > int(sh.get("end_frame", 0)):
				errors.append("camera cue %s [%d,%d) 超出镜头 %s [%d,%d)"
					% [str(cue.get("id", "")), a, b, str(sh.get("id", "")), start, int(sh.get("end_frame", 0))])
		for ev in sh.get("events", []):
			var es := int(ev.get("start_frame", 0)) + origin
			var ee := int(ev.get("end_frame", 0)) + origin
			if es < start or ee > int(sh.get("end_frame", 0)):
				errors.append("event %s [%d,%d) 超出镜头 %s [%d,%d)"
					% [str(ev.get("id", "")), es, ee, str(sh.get("id", "")), start, int(sh.get("end_frame", 0))])

		var seen := {}
		for ev in sh.get("events", []):
			var eid := str(ev.get("id", ""))
			if seen.has(eid):
				errors.append("event id 重复: " + eid)
			seen[eid] = true


func _validate_instances() -> void:
	for sid in scenes.keys():
		var sc: Dictionary = scenes[sid]
		var ground := int(sc.get("ground_y", 0))
		var wb: Dictionary = sc.get("walk_bounds", {})
		for a in sc.get("actors", []):
			var ref := str(a.get("asset_ref", ""))
			if not assets.has(ref):
				errors.append("角色实例 %s 引用未登记资产 %s" % [str(a.get("id", "")), ref])
			elif str(assets[ref].get("kind", "")) != "character":
				errors.append("角色实例 %s 的资产 %s 不是 character" % [str(a.get("id", "")), ref])
			var pos: Dictionary = a.get("position", {})
			if int(pos.get("y", -1)) != ground:
				errors.append("角色 %s 初始 y=%s != ground_y %d" % [str(a.get("id", "")), str(pos.get("y")), ground])
			var x := int(pos.get("x", -1))
			if x < int(wb.get("left", 0)) or x > int(wb.get("right", 0)):
				errors.append("角色 %s 初始 x=%d 超出 walk_bounds" % [str(a.get("id", "")), x])
			var fa: Dictionary = a.get("foot_anchor", {})
			if fa.is_empty():
				errors.append("角色 %s 缺少 foot_anchor" % str(a.get("id", "")))
		for pr in sc.get("props", []):
			var ref := str(pr.get("asset_ref", ""))
			if not assets.has(ref):
				errors.append("道具实例 %s 引用未登记资产 %s" % [str(pr.get("id", "")), ref])
			elif str(assets[ref].get("kind", "")) != "prop":
				errors.append("道具实例 %s 的资产 %s 不是 prop" % [str(pr.get("id", "")), ref])
			if not assets.has(ref) or assets[ref].get("clip", {}).is_empty():
				errors.append("道具实例 %s 的资产 %s 缺少 assets[].clip（道具图集登记）"
					% [str(pr.get("id", "")), ref])


# --------------------------------------------------------------------------
# 查询
# --------------------------------------------------------------------------
func shot_index_for_frame(f: int) -> int:
	for i in range(shots.size()):
		var sh: Dictionary = shots[i]
		if f >= int(sh.get("start_frame", 0)) and f < int(sh.get("end_frame", 0)):
			return i
	return maxi(shots.size() - 1, 0)


func frame_origin(shot_index: int) -> int:
	if shot_index < 0 or shot_index >= _frame_origin.size():
		return 0
	return int(_frame_origin[shot_index])


func channels_of(subject: String, shot_index: int) -> Array:
	if shot_index < 0 or shot_index >= _track_index.size():
		return []
	var idx: Dictionary = _track_index[shot_index]
	if not idx.has(subject):
		return []
	return idx[subject].keys()


func keys_of(subject: String, channel: String, shot_index: int) -> Array:
	if shot_index < 0 or shot_index >= _track_index.size():
		return []
	var idx: Dictionary = _track_index[shot_index]
	if not idx.has(subject):
		return []
	var chans: Dictionary = idx[subject]
	return chans.get(channel, [])


## 取某主体某通道在第 f 帧的值；无该通道返回 null。
func value_at(subject: String, channel: String, frame: int) -> Variant:
	var si := shot_index_for_frame(frame)
	var keys := keys_of(subject, channel, si)
	if keys.is_empty():
		return null
	return eval_keys(keys, frame + frame_origin(si))


static func eval_keys(keys: Array, frame: int) -> Variant:
	if keys.is_empty():
		return null
	var n := keys.size()
	var first := int(keys[0].get("frame", 0))
	var last := int(keys[n - 1].get("frame", 0))
	if frame <= first:
		return keys[0].get("value")
	if frame >= last:
		return keys[n - 1].get("value")
	for i in range(n - 1):
		var f0 := int(keys[i].get("frame", 0))
		var f1 := int(keys[i + 1].get("frame", 0))
		if frame >= f0 and frame < f1:
			var interp := str(keys[i].get("interp", "hold"))
			if interp == "linear" and f1 > f0:
				var v0 := float(keys[i].get("value"))
				var v1 := float(keys[i + 1].get("value"))
				return roundi(v0 + (v1 - v0) * (float(frame - f0) / float(f1 - f0)))
			return keys[i].get("value")
	return keys[n - 1].get("value")


func cue_at(shot_index: int, f: int) -> Dictionary:
	if shot_index < 0 or shot_index >= shots.size():
		return {}
	var cam_block: Dictionary = shots[shot_index].get("camera", {})
	var cues: Array = cam_block.get("cues", [])
	var origin := frame_origin(shot_index)
	for cue in cues:
		var s := int(cue.get("start_frame", 0)) + origin
		var d := int(cue.get("duration_frames", 0))
		if f >= s and f < s + d:
			return cue
	return {}


## 相机求值。返回 {x, y, zoom, mode, cue, clamped}
func eval_camera(cue: Dictionary, f: int, actor_pos: Dictionary, shot_index: int) -> Dictionary:
	var mode := str(cue.get("mode", "fixed"))
	var zoom := float(cue.get("zoom", 1.0))
	if zoom <= 0.0:
		zoom = 1.0
	var origin := frame_origin(shot_index)
	var s := int(cue.get("start_frame", 0)) + origin
	var d := maxi(int(cue.get("duration_frames", 1)), 1)
	var t := 1.0
	if d > 1:
		t = clampf(float(f - s) / float(d - 1), 0.0, 1.0)
	var pos := Vector2(float(canvas.x) * 0.5, float(canvas.y) * 0.5)
	match mode:
		"fixed":
			pos = _pt(cue.get("position", {}), pos)
		"pan":
			var a := _pt(cue.get("from", {}), pos)
			var b := _pt(cue.get("to", {}), pos)
			pos = a.lerp(b, t)
		"follow":
			var target := str(cue.get("target", ""))
			var base: Vector2 = pos
			if actor_pos.has(target):
				base = actor_pos[target]
			pos = base + _pt(cue.get("offset", {}), Vector2.ZERO)
		"close_up":
			pos = _pt(cue.get("position", {}), pos)
		_:
			pos = _pt(cue.get("position", {}), pos)

	var half := Vector2(float(canvas.x) / (2.0 * zoom), float(canvas.y) / (2.0 * zoom))
	var lo := half
	var hi := Vector2(float(canvas.x) - half.x, float(canvas.y) - half.y)
	if cue.has("clamp"):
		var cl: Dictionary = cue["clamp"]
		if cl.has("x"):
			var cx: Array = cl["x"]
			lo.x = float(cx[0])
			hi.x = float(cx[1])
		if cl.has("y"):
			var cy: Array = cl["y"]
			lo.y = float(cy[0])
			hi.y = float(cy[1])
	if lo.x > hi.x:
		lo.x = float(canvas.x) * 0.5
		hi.x = lo.x
	if lo.y > hi.y:
		lo.y = float(canvas.y) * 0.5
		hi.y = lo.y
	var clamped := Vector2(clampf(pos.x, lo.x, hi.x), clampf(pos.y, lo.y, hi.y))
	return {
		"x": roundi(clamped.x),
		"y": roundi(clamped.y),
		"zoom": zoom,
		"mode": mode,
		"cue": str(cue.get("id", "")),
		"clamped": not clamped.is_equal_approx(pos),
	}


func _pt(d: Dictionary, fallback: Vector2) -> Vector2:
	if d.is_empty():
		return fallback
	return Vector2(float(d.get("x", fallback.x)), float(d.get("y", fallback.y)))
