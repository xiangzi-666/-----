extends Node2D
## SpriteProp —— 通用位图道具执行器（asset-descriptor/1 + assets[].clip 驱动）。
##
## 道具没有 actions[]，图集由 IR 的 assets[].clip 登记（契约允许的字段）；
## 锚点用 descriptor.origin.local（base_center），底座贴地。
##
## 状态可视化：
##   契约 propState 允许可选 tint。若 descriptor 声明了 tint 就用它；否则若该状态是
##   某个 kind=press 交互点的触发状态，则套用“按压表现”（压暗 + 1px 下沉）。
##   着色在 CPU 上烘焙成同尺寸纹理副本（整数运算，可逐像素复现），不走 GPU modulate，
##   避免浮点颜色量化带来的 ±1/255 抖动；仍然只有交付的那一张图，没有新增美术帧。
##   button_l 只有一张 16x24 静态图的缺口在报告里明确记录。

const PRESS_TINT := Color(0.76, 0.82, 0.94)
const PRESS_OFFSET_Y := 1

var prop_id := ""
var asset_ref := ""
var desc: Dictionary = {}

var frame_images: Array = []      # Image（原始交付像素）
var textures: Array = []          # ImageTexture（未着色）
var state_textures: Dictionary = {}  # state_id -> Array[ImageTexture]
var anchor := Vector2i.ZERO
var canvas_size := Vector2i.ZERO
var default_facing := "right"
var mirror_enabled := false
var facing := "right"

var state_ids: Array = []
var state_tints: Dictionary = {}
var interaction_points: Array = []
var state_visuals: Dictionary = {}   # state_id -> {tint:Color, offset_y:int}

var initial_state := ""
var primary_state := ""
var state_fields: Dictionary = {}
var sprite: Sprite2D
var depressor: Node2D


func setup(p_id: String, p_ref: String, p_desc: Dictionary, p_inst: Dictionary, use: Dictionary, loader) -> Array:
	var errs: Array = []
	prop_id = p_id
	asset_ref = p_ref
	desc = p_desc
	initial_state = str(p_inst.get("initial_state", ""))
	primary_state = initial_state

	var cv: Dictionary = desc.get("canvas", {})
	canvas_size = Vector2i(int(cv.get("width", 16)), int(cv.get("height", 24)))
	var origin: Dictionary = desc.get("origin", {})
	var local: Array = origin.get("local", [0, 0])
	anchor = Vector2i(int(local[0]), int(local[1]))

	var f: Dictionary = desc.get("facing", {})
	default_facing = str(f.get("default", "right"))
	mirror_enabled = bool(f.get("mirror", false))
	facing = str(p_inst.get("facing", default_facing))

	var block: Dictionary = desc.get("prop", {})
	interaction_points = block.get("interaction_points", [])
	for st in block.get("states", []):
		var sid := str(st.get("id", ""))
		state_ids.append(sid)
		if st.has("tint"):
			state_tints[sid] = Color.from_string(str(st["tint"]), Color.WHITE)

	var clip: Dictionary = use.get("clip", {})
	if clip.is_empty():
		errs.append("道具 %s: assets[].clip 缺失，无法加载图集" % p_id)
	else:
		frame_images = loader.sheet_frame_images(str(clip.get("sheet_png", "")), str(clip.get("sheet_json", "")))
	if frame_images.is_empty():
		errs.append("道具 %s: 图集加载失败" % p_id)
	else:
		for img in frame_images:
			textures.append(ImageTexture.create_from_image(img))

	if not state_ids.is_empty() and initial_state != "" and not state_ids.has(initial_state):
		errs.append("道具 %s: initial_state %r 不在 descriptor states %s 中" % [p_id, initial_state, str(state_ids)])

	depressor = Node2D.new()
	depressor.name = "Depressor"
	add_child(depressor)
	sprite = Sprite2D.new()
	sprite.name = "Sprite"
	sprite.centered = false
	sprite.texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
	if not textures.is_empty():
		sprite.texture = textures[0]
	depressor.add_child(sprite)

	_apply_orientation()
	_rebuild_visuals()
	return errs


## 由运行时的 state_visuals 表覆盖（可选，按 asset_ref 定制）。
func apply_visual_overrides(table: Dictionary) -> void:
	if table.is_empty():
		return
	for state_id in table.keys():
		state_visuals[state_id] = table[state_id]
	state_textures.clear()
	_apply_state_visual()


func _rebuild_visuals() -> void:
	state_visuals.clear()
	var press_states := {}
	for p in interaction_points:
		if str(p.get("kind", "")) == "press":
			press_states[str(p.get("state", ""))] = true
	for sid in state_ids:
		var vis := {"tint": Color.WHITE, "offset_y": 0}
		if state_tints.has(sid):
			vis["tint"] = state_tints[sid]
		elif press_states.has(sid):
			vis["tint"] = PRESS_TINT
			vis["offset_y"] = PRESS_OFFSET_Y
		state_visuals[sid] = vis
	state_textures.clear()
	_apply_state_visual()


func set_pose(p: Vector2, p_facing: String) -> void:
	position = Vector2(roundi(p.x), roundi(p.y))
	if p_facing != facing:
		facing = p_facing
		_apply_orientation()


## fields 是当前帧所有 state.* 通道的求值结果（字段名 -> 值）。
func apply_state(fields: Dictionary) -> void:
	var changed := false
	for k in fields.keys():
		if not state_fields.has(k) or str(state_fields[k]) != str(fields[k]):
			state_fields[k] = fields[k]
			changed = true
	# 主状态推导：
	#   field == "state"                        -> 主状态 = 该值
	#   field == "signal"                       -> DSL 道具主状态字段，值必须是 descriptor.states[].id
	#   field 本身是 descriptor 声明的状态 id    -> 主状态 = 该字段名（布尔式写法）
	var next := primary_state
	if state_fields.has("state"):
		next = str(state_fields["state"])
	elif state_fields.has("signal") and state_ids.has(str(state_fields["signal"])):
		next = str(state_fields["signal"])
	else:
		for sid in state_ids:
			if state_fields.has(sid) and bool(state_fields[sid]):
				next = str(sid)
	if next != primary_state:
		primary_state = next
		changed = true
	if changed:
		_apply_state_visual()


func _apply_state_visual() -> void:
	if sprite == null or textures.is_empty():
		return
	var vis: Dictionary = state_visuals.get(primary_state, {"tint": Color.WHITE, "offset_y": 0})
	var frames := _state_frames(primary_state)
	if not frames.is_empty():
		sprite.texture = frames[0]
	depressor.position = Vector2(0, int(vis.get("offset_y", 0)))


## 当前主状态的可视化 tint（十六进制，供 trace 记录与外部复算）。
func state_tint_hex() -> String:
	var vis: Dictionary = state_visuals.get(primary_state, {})
	var c: Color = vis.get("tint", Color.WHITE)
	return c.to_html(false)


## 取该状态的帧纹理；非白色 tint 时按整数公式烘焙一份同尺寸副本（只做一次）。
func _state_frames(state_id: String) -> Array:
	if state_textures.has(state_id):
		return state_textures[state_id]
	var vis: Dictionary = state_visuals.get(state_id, {})
	var tint: Color = vis.get("tint", Color.WHITE)
	if tint.r == 1.0 and tint.g == 1.0 and tint.b == 1.0:
		state_textures[state_id] = textures
		return textures
	var tr := int(round(tint.r * 255.0))
	var tg := int(round(tint.g * 255.0))
	var tb := int(round(tint.b * 255.0))
	var baked: Array = []
	for src in frame_images:
		var img: Image = src.duplicate()
		var w := img.get_width()
		var h := img.get_height()
		for y in range(h):
			for x in range(w):
				var c := img.get_pixel(x, y)
				if c.a <= 0.0:
					continue
				var r := int(round(c.r * 255.0))
				var g := int(round(c.g * 255.0))
				var b := int(round(c.b * 255.0))
				# 整数四舍五入： (v*t + 127) / 255（与验证脚本同一公式，逐像素可复现）
				img.set_pixel(x, y, Color8(
					floori(float(r * tr + 127) / 255.0),
					floori(float(g * tg + 127) / 255.0),
					floori(float(b * tb + 127) / 255.0),
					int(round(c.a * 255.0))))
		baked.append(ImageTexture.create_from_image(img))
	state_textures[state_id] = baked
	return baked


func is_mirrored() -> bool:
	return mirror_enabled and facing != default_facing


func _apply_orientation() -> void:
	if sprite == null:
		return
	var mirrored := is_mirrored()
	sprite.flip_h = mirrored
	var off_x := -float(anchor.x)
	if mirrored:
		off_x = -float(canvas_size.x - 1 - anchor.x)
	sprite.offset = Vector2(off_x, -float(anchor.y))


## 交互点世界坐标（契约规则：镜像后 world_offset.x 取反）。
func point_world(point_id: String) -> Variant:
	for p in interaction_points:
		if str(p.get("id", "")) == point_id:
			var off: Array = p.get("world_offset", [0, 0])
			var x := int(off[0])
			if is_mirrored():
				x = -x
			return Vector2(position.x + float(x), position.y + float(off[1]))
	return null


func state_target_of(point_id: String) -> String:
	for p in interaction_points:
		if str(p.get("id", "")) == point_id:
			return str(p.get("state", ""))
	return ""
