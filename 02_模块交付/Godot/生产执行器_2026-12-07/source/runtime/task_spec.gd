extends RefCounted

## 临时测试指令的解析与校验。
##
## 注意：这是本阶段用于打通执行链路的「临时测试指令」，不是正式导演 DSL。
## 字段故意保持扁平、可被逐条翻译成未来接口：
##   place_object / animate_object / play_action / control_camera / inspect_scene
## 正式 DSL 落地时应由上层（导演 Agent）负责编译，运行时不感知 DSL 语义。

const FORMAT := "director.runtime.test-task"
const VERSION := 1

const MAX_FRAMES := 20000
const MIN_SIZE := 16
const MAX_SIZE := 7680
const MIN_FPS := 1.0
const MAX_FPS := 240.0
const MAX_OPS := 512
const MAX_FRAME_INDEX := 1000000

const EASINGS := ["linear", "smoothstep", "ease_in", "ease_out", "ease_in_out", "step"]
const OP_KINDS := ["place_object", "spawn_object", "animate_object", "control_camera", "play_action", "inspect_scene"]

const TOP_KEYS := ["format", "version", "label", "scene", "render", "ops", "note"]
const RENDER_KEYS := ["width", "height", "fps", "frame_start", "frame_end", "prefix"]
const OP_KEYS := {
	"place_object": ["op", "node", "position", "rotation_deg", "scale"],
	"spawn_object": ["op", "name", "parent", "shape", "size", "color", "position", "rotation_deg", "scale"],
	"animate_object": [
		"op", "node", "property", "from", "to", "start_frame", "end_frame", "easing",
	],
	"control_camera": [
		"op", "node", "mode", "position", "position_from", "position_to",
		"target", "target_from", "target_to",
		"rotation_deg", "rotation_deg_from", "rotation_deg_to",
		"fov", "fov_from", "fov_to",
		"start_frame", "end_frame", "easing",
	],
	"play_action": ["op", "node", "animation", "start_frame", "speed", "loop", "offset"],
	"inspect_scene": ["op", "file", "frame"],
}


static func parse(data: Variant) -> Dictionary:
	var errors: Array = []
	var warnings: Array = []

	if typeof(data) != TYPE_DICTIONARY:
		return _result(false, errors, warnings, {})

	var doc: Dictionary = data
	_unknown_keys(doc, TOP_KEYS, "$", errors)

	if str(doc.get("format", "")) != FORMAT:
		_err(errors, "FORMAT", "$.format", "format 必须是 \"%s\"（实际: %s）" % [
			FORMAT, str(doc.get("format", "<缺失>")),
		])
	if _as_int(doc.get("version", null)) != VERSION:
		_err(errors, "VERSION", "$.version", "version 必须是 %d" % VERSION)

	var label := str(doc.get("label", "task"))
	if label.strip_edges().is_empty():
		_err(errors, "LABEL_EMPTY", "$.label", "label 不能为空")
	elif not _is_safe_token(label):
		_err(errors, "LABEL_CHARS", "$.label", "label 只允许字母、数字、点、下划线、短横线: %s" % label)

	var scene := str(doc.get("scene", ""))
	if scene.is_empty():
		_err(errors, "SCENE_MISSING", "$.scene", "必须提供 scene")
	elif not (scene.begins_with("res://") or scene.begins_with("uid://")):
		_err(errors, "SCENE_SCHEME", "$.scene", "scene 必须是 res:// 或 uid:// 资源路径: %s" % scene)
	elif not ResourceLoader.exists(scene):
		_err(errors, "SCENE_NOT_FOUND", "$.scene", "工程内找不到场景资源: %s" % scene)

	var render := _parse_render(doc.get("render", null), errors)
	var ops: Array = []
	var raw_ops: Variant = doc.get("ops", [])
	if typeof(raw_ops) != TYPE_ARRAY:
		_err(errors, "OPS_TYPE", "$.ops", "ops 必须是数组")
	else:
		var list: Array = raw_ops
		if list.size() > MAX_OPS:
			_err(errors, "OPS_TOO_MANY", "$.ops", "ops 最多 %d 条，实际 %d 条" % [MAX_OPS, list.size()])
		for i in list.size():
			var op := _parse_op(list[i], i, render, errors, warnings)
			if not op.is_empty():
				ops.append(op)

	# 同一相机只允许一条镜头指令，避免两套关键帧互相覆盖。
	var camera_nodes := {}
	for op in ops:
		if op.op == "control_camera":
			if camera_nodes.has(op.node):
				_err(errors, "CAMERA_CONFLICT", "$.ops", "同一个相机节点出现多条 control_camera: %s" % op.node)
			camera_nodes[op.node] = true

	var plan := {
		"format": FORMAT,
		"version": VERSION,
		"label": label,
		"scene": scene,
		"render": render,
		"ops": ops,
	}
	return _result(errors.is_empty(), errors, warnings, plan)


static func _parse_render(raw: Variant, errors: Array) -> Dictionary:
	var out := {
		"width": 640,
		"height": 360,
		"fps": 30.0,
		"frame_start": 0,
		"frame_end": 59,
		"prefix": "frame_",
	}
	if typeof(raw) != TYPE_DICTIONARY:
		_err(errors, "RENDER_MISSING", "$.render", "必须提供 render 对象")
		return out
	var r: Dictionary = raw
	_unknown_keys(r, RENDER_KEYS, "$.render", errors)

	out.width = _need_int(r, "width", "$.render.width", errors, MIN_SIZE, MAX_SIZE, -1)
	out.height = _need_int(r, "height", "$.render.height", errors, MIN_SIZE, MAX_SIZE, -1)
	out.fps = _need_float(r, "fps", "$.render.fps", errors, MIN_FPS, MAX_FPS, -1.0)
	out.frame_start = _need_int(r, "frame_start", "$.render.frame_start", errors, 0, MAX_FRAME_INDEX, 0)
	out.frame_end = _need_int(r, "frame_end", "$.render.frame_end", errors, 0, MAX_FRAME_INDEX, 59)

	var prefix := str(r.get("prefix", "frame_"))
	if not _is_safe_token(prefix):
		_err(errors, "PREFIX_CHARS", "$.render.prefix", "prefix 只允许字母、数字、下划线、短横线: %s" % prefix)
	out.prefix = prefix

	if out.frame_end < out.frame_start:
		_err(errors, "FRAME_RANGE", "$.render.frame_end", "frame_end(%d) 不能小于 frame_start(%d)" % [
			out.frame_end, out.frame_start,
		])
	elif out.frame_end - out.frame_start + 1 > MAX_FRAMES:
		_err(errors, "FRAME_COUNT", "$.render", "单次渲染最多 %d 帧，请求 %d 帧" % [
			MAX_FRAMES, out.frame_end - out.frame_start + 1,
		])
	return out


static func _parse_op(raw: Variant, index: int, render: Dictionary, errors: Array, warnings: Array) -> Dictionary:
	var at := "$.ops[%d]" % index
	if typeof(raw) != TYPE_DICTIONARY:
		_err(errors, "OP_TYPE", at, "每条指令必须是对象")
		return {}
	var src: Dictionary = raw
	var kind := str(src.get("op", ""))
	if kind.is_empty():
		_err(errors, "OP_KIND", at, "缺少 op 字段")
		return {}
	if not OP_KINDS.has(kind):
		_err(errors, "OP_UNKNOWN", at + ".op", "未知指令 %s（可用: %s）" % [kind, ", ".join(OP_KINDS)])
		return {}
	_unknown_keys(src, OP_KEYS[kind], at, errors)

	var op := {"op": kind}
	if kind == "inspect_scene":
		var file := str(src.get("file", "scene.json"))
		if not file.ends_with(".json") or file.contains("/") or file.contains("\\"):
			_err(errors, "INSPECT_FILE", at + ".file", "inspect_scene.file 必须是输出目录内的 .json 文件名: %s" % file)
		op["file"] = file
		op["frame"] = _as_int(src.get("frame", render.frame_start))
		return op

	# spawn_object 用 name/parent 定位，不用 node
	var node := str(src.get("node", ""))
	if kind != "spawn_object":
		if node.is_empty():
			_err(errors, "NODE_MISSING", at + ".node", "必须提供 node 路径")
			return {}
		if node.begins_with("/") or node.contains(".."):
			_err(errors, "NODE_PATH", at + ".node", "node 必须是相对于场景根节点的路径（不能以 / 开头、不能包含 ..）: %s" % node)
			return {}
		op["node"] = node

	match kind:
		"spawn_object":
			var spawn_name := str(src.get("name", ""))
			if not _is_node_name(spawn_name):
				_err(errors, "SPAWN_NAME", at + ".name", "name 只允许字母、数字、下划线、短横线（1..48 字符）: %s" % spawn_name)
			op["name"] = spawn_name
			var parent := str(src.get("parent", "."))
			if parent.begins_with("/") or parent.contains(".."):
				_err(errors, "SPAWN_PARENT", at + ".parent", "parent 必须是场景内相对路径: %s" % parent)
			op["parent"] = parent
			op["shape"] = _need_choice(src, "shape", at, ["box", "sphere", "capsule"], "box", errors)
			var size := [1.0, 1.0, 1.0]
			if src.has("size"):
				size = _need_vec3(src, "size", at + ".size", errors)
			for i in 3:
				if float(size[i]) <= 0.0:
					_err(errors, "SPAWN_SIZE", at + ".size", "size 三个分量必须大于 0: %s" % str(size))
					break
			op["size"] = size
			var color := [0.80, 0.80, 0.82]
			if src.has("color"):
				var raw_color: Variant = src["color"]
				if typeof(raw_color) == TYPE_STRING:
					var text := str(raw_color)
					var parsed := Color.from_string(text, Color(-1, -1, -1))
					if parsed.r < 0.0:
						_err(errors, "SPAWN_COLOR", at + ".color", "颜色字符串无法解析: %s" % text)
					else:
						color = [parsed.r, parsed.g, parsed.b]
				else:
					color = _need_vec3(src, "color", at + ".color", errors)
					for i in 3:
						if float(color[i]) < 0.0 or float(color[i]) > 1.0:
							_err(errors, "SPAWN_COLOR", at + ".color", "颜色分量必须在 0..1: %s" % str(color))
							break
			op["color"] = color
			for key in ["position", "rotation_deg", "scale"]:
				if src.has(key):
					op[key] = _need_vec3(src, key, at + "." + key, errors)
		"place_object":
			if not (src.has("position") or src.has("rotation_deg") or src.has("scale")):
				_err(errors, "PLACE_EMPTY", at, "place_object 至少需要 position / rotation_deg / scale 之一")
			for key in ["position", "rotation_deg", "scale"]:
				if src.has(key):
					op[key] = _need_vec3(src, key, at + "." + key, errors)
		"animate_object":
			var prop := str(src.get("property", ""))
			if not ["position", "rotation_deg", "scale"].has(prop):
				_err(errors, "ANIM_PROPERTY", at + ".property", "property 必须是 position / rotation_deg / scale 之一: %s" % prop)
			op["property"] = prop
			op["from"] = _need_vec3(src, "from", at + ".from", errors)
			op["to"] = _need_vec3(src, "to", at + ".to", errors)
			op["start_frame"] = _range_int(src, "start_frame", at, render, errors, render.frame_start)
			op["end_frame"] = _range_int(src, "end_frame", at, render, errors, render.frame_end)
			op["easing"] = _need_choice(src, "easing", at, EASINGS, "smoothstep", errors)
			if op.end_frame < op.start_frame:
				_err(errors, "ANIM_RANGE", at, "end_frame(%d) 不能小于 start_frame(%d)" % [op.end_frame, op.start_frame])
			elif op.end_frame < render.frame_start or op.start_frame > render.frame_end:
				warnings.append({
					"code": "ANIM_OUT_OF_RANGE",
					"path": at,
					"message": "动画区间 [%d,%d] 与渲染区间 [%d,%d] 没有交集" % [
						op.start_frame, op.end_frame, render.frame_start, render.frame_end,
					],
				})
		"control_camera":
			var mode := _need_choice(src, "mode", at, ["pose", "look_at"], "look_at", errors)
			op["mode"] = mode
			var has_position := src.has("position") or (src.has("position_from") and src.has("position_to"))
			if not has_position:
				_err(errors, "CAMERA_POSITION", at, "control_camera 需要 position，或 position_from + position_to")
			for key in ["position", "target", "rotation_deg"]:
				if src.has(key):
					op[key] = _need_vec3(src, key, at + "." + key, errors)
			for key in ["position_from", "position_to", "target_from", "target_to", "rotation_deg_from", "rotation_deg_to"]:
				if src.has(key):
					op[key] = _need_vec3(src, key, at + "." + key, errors)
			if mode == "look_at":
				var has_target := src.has("target") or (src.has("target_from") and src.has("target_to"))
				if not has_target:
					_err(errors, "CAMERA_TARGET", at, "look_at 模式需要 target，或 target_from + target_to")
			else:
				var has_rot := src.has("rotation_deg") or (src.has("rotation_deg_from") and src.has("rotation_deg_to"))
				if not has_rot:
					_err(errors, "CAMERA_ROTATION", at, "pose 模式需要 rotation_deg，或 rotation_deg_from + rotation_deg_to")
			for pair in [["position_from", "position_to"], ["target_from", "target_to"], ["rotation_deg_from", "rotation_deg_to"], ["fov_from", "fov_to"]]:
				if src.has(pair[0]) != src.has(pair[1]):
					_err(errors, "CAMERA_PAIR", at, "%s 与 %s 必须同时提供" % [pair[0], pair[1]])
			if src.has("fov"):
				op["fov"] = _need_float(src, "fov", at + ".fov", errors, 1.0, 179.0, 70.0)
			if src.has("fov_from"):
				op["fov_from"] = _need_float(src, "fov_from", at + ".fov_from", errors, 1.0, 179.0, 70.0)
				op["fov_to"] = _need_float(src, "fov_to", at + ".fov_to", errors, 1.0, 179.0, 70.0)
			op["start_frame"] = _range_int(src, "start_frame", at, render, errors, render.frame_start)
			op["end_frame"] = _range_int(src, "end_frame", at, render, errors, render.frame_end)
			op["easing"] = _need_choice(src, "easing", at, EASINGS, "smoothstep", errors)
			if op.end_frame < op.start_frame:
				_err(errors, "CAMERA_RANGE", at, "end_frame(%d) 不能小于 start_frame(%d)" % [op.end_frame, op.start_frame])
		"play_action":
			var anim := str(src.get("animation", ""))
			if anim.is_empty():
				_err(errors, "ACTION_NAME", at + ".animation", "必须提供 animation 名称")
			op["animation"] = anim
			op["start_frame"] = _range_int(src, "start_frame", at, render, errors, render.frame_start)
			op["speed"] = _need_float(src, "speed", at + ".speed", errors, 0.01, 100.0, 1.0)
			op["loop"] = bool(src.get("loop", true))
			op["offset"] = _need_float(src, "offset", at + ".offset", errors, -1000.0, 1000.0, 0.0)
	return op


static func _range_int(src: Dictionary, key: String, at: String, _render: Dictionary, errors: Array, fallback: int) -> int:
	var raw: Variant = src.get(key, fallback)
	if not _is_int_like(raw):
		_err(errors, "FIELD_TYPE", at + "." + key, "%s 必须是整数: %s" % [key, str(raw)])
		return fallback
	var value := _as_int(raw)
	if value < 0 or value > MAX_FRAME_INDEX:
		_err(errors, "FRAME_INDEX", at + "." + key, "%s 必须在 0..%d 之间: %s" % [key, MAX_FRAME_INDEX, str(raw)])
		return fallback
	return value


static func _need_int(src: Dictionary, key: String, at: String, errors: Array, lo: int, hi: int, fallback: int) -> int:
	if not src.has(key):
		_err(errors, "FIELD_MISSING", at, "缺少必填字段 %s" % key)
		return fallback
	var raw: Variant = src[key]
	if not _is_int_like(raw):
		_err(errors, "FIELD_TYPE", at, "%s 必须是整数: %s" % [key, str(raw)])
		return fallback
	var value := _as_int(raw)
	if value < lo or value > hi:
		_err(errors, "FIELD_RANGE", at, "%s 必须在 %d..%d 之间: %d" % [key, lo, hi, value])
		return fallback
	return value


static func _need_float(src: Dictionary, key: String, at: String, errors: Array, lo: float, hi: float, fallback: float) -> float:
	if not src.has(key):
		if fallback < 0.0:
			_err(errors, "FIELD_MISSING", at, "缺少必填字段 %s" % key)
		return fallback
	var raw: Variant = src[key]
	if not (typeof(raw) == TYPE_INT or typeof(raw) == TYPE_FLOAT):
		_err(errors, "FIELD_TYPE", at, "%s 必须是数字: %s" % [key, str(raw)])
		return fallback
	var value := float(raw)
	if is_nan(value) or is_inf(value) or value < lo or value > hi:
		_err(errors, "FIELD_RANGE", at, "%s 必须在 %.3f..%.3f 之间: %s" % [key, lo, hi, str(raw)])
		return fallback
	return value


static func _need_vec3(src: Dictionary, key: String, at: String, errors: Array) -> Array:
	var raw: Variant = src.get(key, null)
	if typeof(raw) != TYPE_ARRAY or raw.size() != 3:
		_err(errors, "VEC3", at, "%s 必须是 [x, y, z] 三个数字: %s" % [key, str(raw)])
		return [0.0, 0.0, 0.0]
	var out: Array = []
	for i in 3:
		var v: Variant = raw[i]
		if not (typeof(v) == TYPE_INT or typeof(v) == TYPE_FLOAT):
			_err(errors, "VEC3", at, "%s[%d] 不是数字: %s" % [key, i, str(v)])
			return [0.0, 0.0, 0.0]
		var f := float(v)
		if is_nan(f) or is_inf(f):
			_err(errors, "VEC3", at, "%s[%d] 不是有限数" % [key, i])
			return [0.0, 0.0, 0.0]
		out.append(f)
	return out


static func _need_choice(src: Dictionary, key: String, at: String, choices: Array, fallback: String, errors: Array) -> String:
	var value := str(src.get(key, fallback))
	if not choices.has(value):
		_err(errors, "FIELD_CHOICE", at + "." + key, "%s 必须是 %s 之一: %s" % [key, ", ".join(choices), value])
		return fallback
	return value


static func _unknown_keys(src: Dictionary, allowed: Array, at: String, errors: Array) -> void:
	for key in src:
		if not allowed.has(str(key)):
			_err(errors, "UNKNOWN_FIELD", at, "未知字段 %s" % str(key))


static func _as_int(raw: Variant) -> int:
	if typeof(raw) == TYPE_INT:
		return int(raw)
	if typeof(raw) == TYPE_FLOAT:
		return int(roundf(float(raw)))
	if typeof(raw) == TYPE_STRING and str(raw).is_valid_int():
		return int(str(raw))
	return 0


static func _is_int_like(raw: Variant) -> bool:
	if typeof(raw) == TYPE_INT:
		return true
	if typeof(raw) == TYPE_FLOAT:
		return absf(float(raw) - roundf(float(raw))) < 0.000001
	if typeof(raw) == TYPE_STRING:
		return str(raw).is_valid_int()
	return false


static func _is_safe_token(text: String) -> bool:
	if text.is_empty() or text.length() > 64:
		return false
	for i in text.length():
		var c := text.substr(i, 1)
		var ok := (c >= "a" and c <= "z") or (c >= "A" and c <= "Z") or (c >= "0" and c <= "9") or c == "_" or c == "-" or c == "."
		if not ok:
			return false
	return true


## Godot 节点名不允许 . : @ / 等字符，这里只放行字母、数字、下划线、短横线。
static func _is_node_name(text: String) -> bool:
	if text.is_empty() or text.length() > 48:
		return false
	for i in text.length():
		var c := text.substr(i, 1)
		var ok := (c >= "a" and c <= "z") or (c >= "A" and c <= "Z") or (c >= "0" and c <= "9") or c == "_" or c == "-"
		if not ok:
			return false
	return true


static func _err(errors: Array, code: String, path: String, message: String) -> void:
	errors.append({"code": code, "path": path, "message": message})


static func _result(ok: bool, errors: Array, warnings: Array, plan: Dictionary) -> Dictionary:
	return {"ok": ok, "errors": errors, "warnings": warnings, "plan": plan}
