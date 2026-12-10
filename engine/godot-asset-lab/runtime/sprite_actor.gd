extends Node2D
## SpriteActor —— 通用位图角色执行器（asset-descriptor/1 驱动，不针对任何具体角色）。
##
## 关键约束：
##   * 每个动作独立图集，帧时长来自 descriptor.actions[].clip.frame_durations_frames（整数帧），
##     图集 JSON 里的毫秒不参与时间真值；
##   * 精灵以 foot_anchor 对齐节点原点：centered=false + offset=(-ax,-ay)，
##     因此节点位置 == 脚底世界坐标，浮点/取整都不介入；
##   * 朝向镜像用 flip_h，镜像后把锚点重新贴回原点（offset.x = -(w-1-ax)），
##     不用 scale.x=-1，避免锚点漂移与亚像素采样；
##   * 接触点是锚点相对坐标，朝右基准；镜像时按“像素精确镜像”映射，
##     同时保留契约字面规则（x 取反）供审计比对。

var actor_id := ""
var asset_ref := ""
var desc: Dictionary = {}

var actions: Dictionary = {}      # id -> {total, loop, cum, textures, contact}
var foot_anchor := Vector2i.ZERO
var canvas_size := Vector2i.ZERO
var bounds := {"left": -1, "top": -1, "right": 1, "bottom": 0}
var default_facing := "right"
var mirror_enabled := false
var contact_points: Dictionary = {}

var facing := "right"
var cur_action := ""
var action_start := 0
var pose_key := 0
var pose_tick := 0

var sprite: Sprite2D


func setup(p_id: String, p_ref: String, p_desc: Dictionary, loader) -> Array:
	var errs: Array = []
	actor_id = p_id
	asset_ref = p_ref
	desc = p_desc

	var cv: Dictionary = desc.get("canvas", {})
	canvas_size = Vector2i(int(cv.get("width", 32)), int(cv.get("height", 32)))
	var origin: Dictionary = desc.get("origin", {})
	var local: Array = origin.get("local", [0, 0])
	var fa: Array = desc.get("foot_anchor", local)
	foot_anchor = Vector2i(int(fa[0]), int(fa[1]))
	if foot_anchor != Vector2i(int(local[0]), int(local[1])):
		errs.append("角色 %s: foot_anchor %s != origin.local %s"
			% [p_id, str(foot_anchor), str(local)])

	var f: Dictionary = desc.get("facing", {})
	default_facing = str(f.get("default", "right"))
	mirror_enabled = bool(f.get("mirror", false))
	contact_points = desc.get("contact_points", {})
	var b: Dictionary = desc.get("bounds", {})
	bounds = {
		"left": int(b.get("left", -1)),
		"top": int(b.get("top", -1)),
		"right": int(b.get("right", 1)),
		"bottom": int(b.get("bottom", 0)),
	}

	sprite = Sprite2D.new()
	sprite.name = "Sprite"
	sprite.centered = false
	sprite.texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
	add_child(sprite)

	for a in desc.get("actions", []):
		var aid := str(a.get("id", ""))
		var clip: Dictionary = a.get("clip", {})
		if str(clip.get("mode", "")) != "sheet":
			errs.append("角色 %s 动作 %s: v1 执行器只支持 clip.mode=sheet" % [p_id, aid])
			continue
		var textures: Array = loader.sheet_frames(str(clip.get("sheet_png", "")), str(clip.get("sheet_json", "")))
		if textures.is_empty():
			errs.append("角色 %s 动作 %s: 图集加载失败" % [p_id, aid])
			continue
		var durs: Array = clip.get("frame_durations_frames", [])
		if durs.size() != textures.size():
			errs.append("角色 %s 动作 %s: frame_durations_frames %d 项 != 图集 %d 帧"
				% [p_id, aid, durs.size(), textures.size()])
			continue
		if int(clip.get("frame_count", textures.size())) != textures.size():
			errs.append("角色 %s 动作 %s: clip.frame_count 与图集帧数不一致" % [p_id, aid])
		var cum := PackedInt32Array()
		cum.append(0)
		var acc := 0
		for d in durs:
			acc += int(d)
			cum.append(acc)
		if acc != int(a.get("frames", acc)):
			errs.append("角色 %s 动作 %s: sum(frame_durations_frames)=%d != action.frames=%d"
				% [p_id, aid, acc, int(a.get("frames", 0))])
		actions[aid] = {
			"total": acc,
			"loop": bool(a.get("loop", false)),
			"cum": cum,
			"textures": textures,
			"contact": a.get("contact_frame", null),
		}

	if actions.is_empty():
		errs.append("角色 %s: 没有任何可用动作" % p_id)

	var inst_facing := str(desc.get("facing", {}).get("default", "right"))
	facing = inst_facing
	_apply_orientation()
	return errs


func has_action(action_id: String) -> bool:
	return actions.has(action_id)


func set_action(next: String, at_frame: int) -> void:
	if next == cur_action:
		return
	cur_action = next
	action_start = at_frame


func set_pose(p: Vector2, p_facing: String) -> void:
	position = Vector2(roundi(p.x), roundi(p.y))
	if p_facing != facing:
		facing = p_facing
		_apply_orientation()


## 每帧刷新精灵帧号（整数帧时长表）。actions 为空时静默返回。
func apply(frame: int) -> void:
	if not actions.has(cur_action):
		return
	var a: Dictionary = actions[cur_action]
	var total := int(a["total"])
	if total <= 0:
		return
	var t := frame - action_start
	if bool(a["loop"]):
		t = ((t % total) + total) % total
	else:
		t = clampi(t, 0, total - 1)
	var cum: PackedInt32Array = a["cum"]
	var key := cum.size() - 2
	for i in range(cum.size() - 1):
		if t < cum[i + 1]:
			key = i
			break
	pose_key = key
	pose_tick = t
	sprite.texture = a["textures"][key]


func is_mirrored() -> bool:
	return mirror_enabled and facing != default_facing


## 接触点（锚点相对，像素精确镜像）：朝右 [x,y]，朝左把画布 x 映射为 w-1-x 再减锚点。
func hand_local() -> Variant:
	var key := "hand:" + cur_action
	if not contact_points.has(key):
		return null
	var cp: Array = contact_points[key]
	var mx := int(cp[0])
	var my := int(cp[1])
	if is_mirrored():
		mx = canvas_size.x - 1 - 2 * foot_anchor.x - mx
	return Vector2(mx, my)


## 契约字面规则（facing.mirror:true 时接触点 x 取反），仅用于审计对照。
func hand_local_contract() -> Variant:
	var key := "hand:" + cur_action
	if not contact_points.has(key):
		return null
	var cp: Array = contact_points[key]
	var mx := int(cp[0])
	var my := int(cp[1])
	if is_mirrored():
		mx = -mx
	return Vector2(mx, my)


func contact_frame_of(action_id: String) -> Variant:
	if not actions.has(action_id):
		return null
	return actions[action_id].get("contact", null)


func action_total_frames(action_id: String) -> int:
	if not actions.has(action_id):
		return 0
	return int(actions[action_id]["total"])


func _apply_orientation() -> void:
	if sprite == null:
		return
	var mirrored := is_mirrored()
	sprite.flip_h = mirrored
	var off_x := -float(foot_anchor.x)
	if mirrored:
		off_x = -float(canvas_size.x - 1 - foot_anchor.x)
	sprite.offset = Vector2(off_x, -float(foot_anchor.y))


## 精灵在舞台坐标下的占位矩形（含 bounds），用于障碍物/边界校验。
func stage_rect() -> Rect2:
	return Rect2(
		position.x + float(bounds["left"]),
		position.y + float(bounds["top"]),
		float(bounds["right"] - bounds["left"]),
		float(bounds["bottom"] - bounds["top"]))
