extends Node2D
## IR 驱动动画执行器（production-ir/1 → Godot 2D 场景 → PNG 序列）。
##
## 运行方式：
##   godot --path <project> res://runtime/main_ir.tscn -- --ir <ir.json> --trace <trace.jsonl>
##
## 设计要点：
##   * 一切主体/坐标/动作/事件时机/相机指令都来自 IR，代码里没有任何角色名、场景名或坐标常量；
##   * 位图资产由 asset-descriptor/1 + assets[].clip 提供，运行时直接解码交付 PNG；
##   * 时间轴是 30fps 整数帧：每个渲染帧算一次状态，绝不按浮点秒累积；
##   * 摄像机四种模式（fixed / pan / follow / close_up）统一在 ir_model.eval_camera 求值；
##   * 每帧写一行 trace（JSONL），供外部验证脚本质检脚底误差、接触距离、摄像机与状态。

const IRModel = preload("res://runtime/ir_model.gd")
const AssetLoader = preload("res://runtime/asset_loader.gd")
const SpriteActor = preload("res://runtime/sprite_actor.gd")
const SpriteProp = preload("res://runtime/sprite_prop.gd")
const Stage = preload("res://runtime/stage.gd")

const STATE_VISUALS_PATH := "res://runtime/state_visuals.json"

var model: Variant
var loader: Variant

var stage_nodes: Dictionary = {}   # scene_id -> Stage
var actors: Dictionary = {}        # "scene/actor" -> SpriteActor
var props: Dictionary = {}         # "scene/prop" -> SpriteProp
var descriptors: Dictionary = {}   # ref -> Dictionary
var visual_overrides: Dictionary = {}

var camera: Camera2D
var frame := 0
var preview_time := 0.0
var trace: FileAccess

var summary := {
	"frames_applied": 0,
	"max_foot_error": 0.0,
	"foot_violations": [],
	"bound_violations": [],
	"contacts": [],
	"actions_seen": {},
	"states_seen": {},
	"camera_clamped_frames": [],
	"descriptor_sha_mismatch": [],
}


func _ready() -> void:
	var args := OS.get_cmdline_user_args()
	var ir_path := ""
	var trace_path := ""
	var i := 0
	while i < args.size():
		if args[i] == "--ir" and i + 1 < args.size():
			ir_path = args[i + 1]
			i += 2
		elif args[i] == "--trace" and i + 1 < args.size():
			trace_path = args[i + 1]
			i += 2
		else:
			i += 1

	if ir_path == "":
		push_error("IR_RUNTIME usage: -- --ir <production-ir/1> [--trace <jsonl>]")
		print("IR_RUNTIME_ERROR missing --ir")
		get_tree().quit(2)
		return

	model = IRModel.new()
	if not model.load_ir(ir_path):
		for e in model.errors:
			push_error("IR_INVALID " + str(e))
		print("IR_INVALID_COUNT %d" % model.errors.size())
		get_tree().quit(3)
		return
	for w in model.warnings:
		print("IR_WARNING " + str(w))

	loader = AssetLoader.new()
	_load_visual_overrides()
	var errs: Array = _build_world()
	errs.append_array(loader.errors)
	if not errs.is_empty():
		for e in errs:
			push_error("RUNTIME_SETUP " + str(e))
			print("IR_RUNTIME_ERROR " + str(e))
		print("IR_RUNTIME_ERROR_COUNT %d" % errs.size())
		get_tree().quit(4)
		return

	if trace_path != "":
		trace = FileAccess.open(trace_path, FileAccess.WRITE)
		if trace == null:
			print("IR_RUNTIME_ERROR cannot open trace: " + trace_path)

	print("IR_RUNTIME_READY project=%s frames=%d shots=%d scenes=%d actors=%d props=%d"
		% [model.project_id, model.total_frames, model.shots.size(), model.scenes.size(), actors.size(), props.size()])


func _exit_tree() -> void:
	if trace != null:
		trace.flush()
		trace.close()
		trace = null
	if model != null:
		var doc := {
			"runtime": "ir-runtime/1",
			"project_id": model.project_id,
			"ir_total_frames": model.total_frames,
			"summary": summary,
		}
		print("IR_RUNTIME_SUMMARY " + JSON.stringify(doc))


func _process(delta: float) -> void:
	if OS.has_feature("movie"):
		if frame < model.total_frames:
			_apply(frame)
		frame += 1
	else:
		preview_time += delta
		if model.total_frames > 0:
			_apply(int(preview_time * float(IRModel.FPS)) % model.total_frames)


# --------------------------------------------------------------------------
# 装配
# --------------------------------------------------------------------------
func _build_world() -> Array:
	var errs: Array = []
	camera = Camera2D.new()
	camera.name = "Camera"
	camera.anchor_mode = Camera2D.ANCHOR_MODE_DRAG_CENTER
	camera.position_smoothing_enabled = false
	camera.ignore_rotation = true
	add_child(camera)
	camera.make_current()

	for sid in model.scenes.keys():
		var sc: Dictionary = model.scenes[sid]
		var stage: Variant = Stage.new()
		stage.name = "Stage_" + str(sid).replace("-", "_")
		add_child(stage)
		stage_nodes[sid] = stage

		var bd: Dictionary = sc.get("backdrop", {})
		var tex: Texture2D = null
		var sref := str(bd.get("asset_ref", ""))
		if sref != "" and model.assets.has(sref):
			var use: Dictionary = model.assets[sref]
			var clip: Dictionary = use.get("clip", {})
			if clip.is_empty():
				errs.append("场景资产 %s 缺少 assets[].clip（场景位图登记）" % sref)
			else:
				tex = loader.single_texture(str(clip.get("sheet_png", "")), str(clip.get("sheet_json", "")))
		if str(bd.get("color", "")) == "" and tex == null:
			errs.append("场景 %s 既没有 backdrop.asset_ref 也没有 backdrop.color" % str(sid))
		stage.setup(str(sid), sc, str(bd.get("color", "#000000")), tex)

		for inst in sc.get("actors", []):
			var aid := str(inst.get("id", ""))
			var ref := str(inst.get("asset_ref", ""))
			var desc: Dictionary = _descriptor_for(ref, errs)
			if desc.is_empty():
				continue
			var node: Variant = SpriteActor.new()
			node.name = "Actor_" + aid
			node.z_index = int(inst.get("z_index", 0))
			stage.add_child(node)
			var sub: Array = node.setup(aid, ref, desc, loader)
			errs.append_array(sub)
			var fa: Dictionary = inst.get("foot_anchor", {})
			if int(fa.get("x", -9999)) != int(node.foot_anchor.x) or int(fa.get("y", -9999)) != int(node.foot_anchor.y):
				errs.append("角色 %s: IR foot_anchor %s 与 descriptor.foot_anchor %s 不一致"
					% [aid, str(fa), str(node.foot_anchor)])
			actors[str(sid) + "/" + aid] = node

		for inst in sc.get("props", []):
			var pid := str(inst.get("id", ""))
			var ref2 := str(inst.get("asset_ref", ""))
			var desc2: Dictionary = _descriptor_for(ref2, errs)
			if desc2.is_empty():
				continue
			var node2: Variant = SpriteProp.new()
			node2.name = "Prop_" + pid
			node2.z_index = int(inst.get("z_index", 0))
			stage.add_child(node2)
			var sub2: Array = node2.setup(pid, ref2, desc2, inst, model.assets.get(ref2, {}), loader)
			errs.append_array(sub2)
			if visual_overrides.has(ref2):
				node2.apply_visual_overrides(visual_overrides[ref2])
			props[str(sid) + "/" + pid] = node2
	return errs


func _descriptor_for(ref: String, errs: Array) -> Dictionary:
	if descriptors.has(ref):
		return descriptors[ref]
	if not model.assets.has(ref):
		errs.append("资产 %s 未在 IR assets[] 中登记" % ref)
		return {}
	var use: Dictionary = model.assets[ref]
	var d: Dictionary = use.get("descriptor", {})
	var path := str(d.get("path", ""))
	var declared := str(d.get("sha256", ""))
	if not FileAccess.file_exists(path):
		errs.append("资产描述符不存在: " + path)
		return {}
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	if typeof(parsed) != TYPE_DICTIONARY:
		errs.append("资产描述符无法解析: " + path)
		return {}
	var actual := FileAccess.get_sha256(path).to_lower()
	if declared != "" and actual != declared:
		summary["descriptor_sha_mismatch"].append({"ref": ref, "declared": declared, "actual": actual})
		errs.append("资产 %s 描述符 sha256 与 IR 声明不一致（declared=%s actual=%s）" % [ref, declared, actual])
	descriptors[ref] = parsed
	return parsed


func _load_visual_overrides() -> void:
	visual_overrides = {}
	if not FileAccess.file_exists(STATE_VISUALS_PATH):
		return
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(STATE_VISUALS_PATH))
	if typeof(parsed) != TYPE_DICTIONARY:
		return
	var table: Dictionary = parsed.get("assets", {})
	for ref in table.keys():
		var per_state: Dictionary = table[ref]
		var vis := {}
		for state_id in per_state.keys():
			var spec: Dictionary = per_state[state_id]
			var entry := {"tint": Color.WHITE, "offset_y": 0}
			if spec.has("tint"):
				entry["tint"] = Color.from_string(str(spec["tint"]), Color.WHITE)
			if spec.has("offset_y"):
				entry["offset_y"] = int(spec["offset_y"])
			vis[str(state_id)] = entry
		visual_overrides[str(ref)] = vis


# --------------------------------------------------------------------------
# 逐帧执行
# --------------------------------------------------------------------------
func _apply(f: int) -> void:
	var si: int = model.shot_index_for_frame(f)
	var shot: Dictionary = model.shots[si]
	var scene_id := str(shot.get("scene_id", ""))
	var sc: Dictionary = model.scenes.get(scene_id, {})
	var ground := int(sc.get("ground_y", 0))
	_show_only(scene_id)

	var actor_pos := {}
	var actor_records: Array = []
	for inst in sc.get("actors", []):
		var aid := str(inst.get("id", ""))
		var node: Variant = actors.get(scene_id + "/" + aid)
		if node == null:
			continue
		var pos_inst: Dictionary = inst.get("position", {})
		var vx: Variant = model.value_at(aid, "motion.x", f)
		var vy: Variant = model.value_at(aid, "motion.y", f)
		var x: int = int(pos_inst.get("x", 0)) if vx == null else int(vx)
		var y: int = int(pos_inst.get("y", 0)) if vy == null else int(vy)
		var fv: Variant = model.value_at(aid, "facing", f)
		var face: String = str(inst.get("facing", "right")) if fv == null else str(fv)
		var av: Variant = model.value_at(aid, "action", f)
		var act: String = str(inst.get("initial_action", "")) if av == null else str(av)
		if not node.has_action(act):
			print("IR_RUNTIME_ERROR 角色 %s 没有动作 %s" % [aid, act])
			act = str(inst.get("initial_action", ""))
		node.set_action(act, f)
		node.set_pose(Vector2(x, y), face)
		node.apply(f)
		# sprint-01: IR schema 本就允许 z_index 轨道通道（遮挡排序），此前运行时未消费；
		# 现按帧求值覆盖实例静态 z_index，缺通道时保持原值。
		var zv: Variant = model.value_at(aid, "z_index", f)
		if zv != null:
			node.z_index = int(zv)

		var foot_err: float = absf(node.position.y - float(ground))
		summary["max_foot_error"] = maxf(float(summary["max_foot_error"]), foot_err)
		if foot_err > 0.0:
			summary["foot_violations"].append({"frame": f, "actor": aid, "error": foot_err})
		summary["actions_seen"][act] = true

		var problems: Array = stage_nodes[scene_id].check_actor(aid, node.stage_rect())
		for p in problems:
			summary["bound_violations"].append({"frame": f, "problem": str(p)})

		actor_pos[aid] = node.position
		var rec := {
			"id": aid,
			"x": int(node.position.x),
			"y": int(node.position.y),
			"face": node.facing,
			"mirror": node.is_mirrored(),
			"act": act,
			"start": node.action_start,
			"t": node.pose_tick,
			"key": node.pose_key,
			"z": node.z_index,
			"foot_err": foot_err,
			"bounds": node.bounds,
		}
		var hand: Variant = node.hand_local()
		if hand != null:
			rec["hand"] = [int(node.position.x + hand.x), int(node.position.y + hand.y)]
			var hc: Variant = node.hand_local_contract()
			rec["hand_contract"] = [int(node.position.x + hc.x), int(node.position.y + hc.y)]
		actor_records.append(rec)

	var prop_records: Array = []
	for inst in sc.get("props", []):
		var pid := str(inst.get("id", ""))
		var node2: Variant = props.get(scene_id + "/" + pid)
		if node2 == null:
			continue
		var pos2: Dictionary = inst.get("position", {})
		var px: Variant = model.value_at(pid, "motion.x", f)
		var py: Variant = model.value_at(pid, "motion.y", f)
		var fx: int = int(pos2.get("x", 0)) if px == null else int(px)
		var fy: int = int(pos2.get("y", 0)) if py == null else int(py)
		var pv: Variant = model.value_at(pid, "facing", f)
		var pface: String = str(inst.get("facing", "right")) if pv == null else str(pv)
		node2.set_pose(Vector2(fx, fy), pface)
		# sprint-01: 道具同样支持 z_index 轨道通道（前景遮挡层）。
		var pzv: Variant = model.value_at(pid, "z_index", f)
		if pzv != null:
			node2.z_index = int(pzv)
		var fields := {}
		for ch in model.channels_of(pid, si):
			if str(ch).begins_with("state."):
				fields[str(ch).substr(6)] = model.value_at(pid, str(ch), f)
		node2.apply_state(fields)
		summary["states_seen"][pid + "=" + node2.primary_state] = true
		var prec := {
			"id": pid,
			"x": int(node2.position.x),
			"y": int(node2.position.y),
			"face": node2.facing,
			"state": node2.primary_state,
			"z": node2.z_index,
			"tint": node2.state_tint_hex(),
			"dy": int(node2.depressor.position.y),
		}
		prop_records.append(prec)

	var cue: Dictionary = model.cue_at(si, f)
	var cam: Dictionary = model.eval_camera(cue, f, actor_pos, si)
	camera.position = Vector2(cam["x"], cam["y"])
	camera.zoom = Vector2(cam["zoom"], cam["zoom"])
	camera.force_update_scroll()
	if bool(cam.get("clamped", false)):
		summary["camera_clamped_frames"].append(f)

	var contact: Variant = _contact_probe(si, f, sc, actor_records, prop_records)

	summary["frames_applied"] = int(summary["frames_applied"]) + 1
	if trace != null:
		var rec2 := {
			"f": f,
			"shot": str(shot.get("id", "")),
			"cam": cam,
			"actors": actor_records,
			"props": prop_records,
			"contact": contact,
		}
		trace.store_line(JSON.stringify(rec2))
		if f % 60 == 0:
			trace.flush()


func _contact_probe(si: int, f: int, sc: Dictionary, actor_records: Array, prop_records: Array) -> Variant:
	for ev in model.shots[si].get("events", []):
		if str(ev.get("kind", "")) != "interact":
			continue
		var data: Dictionary = ev.get("interact", {})
		var subject := str(ev.get("subject", ""))
		var action_id := str(data.get("action_id", ""))
		var contact_frame := int(data.get("contact_frame", -1))
		var actor_rec: Variant = null
		for r in actor_records:
			if str(r["id"]) == subject:
				actor_rec = r
				break
		if actor_rec == null or str(actor_rec["act"]) != action_id:
			continue
		var point: Dictionary = data.get("point_world", {})
		var px := float(point.get("x", 0))
		var py := float(point.get("y", 0))
		var hand: Array = actor_rec.get("hand", [0, 0])
		var hx := float(hand[0])
		var hy := float(hand[1])
		var dist := sqrt(pow(hx - px, 2) + pow(hy - py, 2))
		var hand_c: Array = []
		var hand_c_raw: Variant = actor_rec.get("hand_contract", null)
		if hand_c_raw is Array:
			hand_c = hand_c_raw
		else:
			hand_c = hand
		var dist_c := sqrt(pow(float(hand_c[0]) - px, 2) + pow(float(hand_c[1]) - py, 2))
		var out := {
			"event": str(ev.get("id", "")),
			"prop": str(data.get("prop", "")),
			"point": str(data.get("point", "")),
			"action": action_id,
			"contact_frame": contact_frame,
			"at_contact": f == contact_frame,
			"hand": [int(hx), int(hy)],
			"hand_contract": [int(hand_c[0]), int(hand_c[1])],
			"point_world": [int(px), int(py)],
			"dist": dist,
			"dist_contract": dist_c,
			"pose_key": int(actor_rec["key"]),
			"pose_tick": int(actor_rec["t"]),
		}
		if f == contact_frame:
			summary["contacts"].append(out)
		return out
	return null


func _show_only(scene_id: String) -> void:
	for sid in stage_nodes.keys():
		stage_nodes[sid].visible = (str(sid) == scene_id)
