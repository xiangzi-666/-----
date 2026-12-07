extends RefCounted

## 逐帧状态求值器。
##
## 设计要点：每一帧都从「场景初始变换」重新算起，再用关键帧覆盖，
## 因此不存在跨帧累积误差，同样的输入必然得到同样的第 N 帧。
## 指令只声明目标状态，不依赖真实时间、物理或 _process 顺序。

const EPS := 0.000001

var _root: Node = null
var _fps: float = 30.0
var _base: Dictionary = {}       # path -> {position, rotation_deg, scale}
var _nodes: Dictionary = {}      # path -> Node3D
var _place_ops: Array = []
var _tracks: Array = []
var _actions: Array = []
var _camera: Dictionary = {}


func bind(root: Node, plan: Dictionary) -> Array:
	_root = root
	_fps = float(plan.render.fps)
	var errors: Array = []

	# 0. 先创建对象，后面的指令才可能引用到它们
	for op in plan.ops:
		if str(op["op"]) != "spawn_object":
			continue
		var spawn_error := _spawn(op)
		if not spawn_error.is_empty():
			errors.append({
				"code": "SPAWN_FAILED",
				"path": str(op.get("name", "")),
				"message": spawn_error,
			})

	for op in plan.ops:
		var kind: String = op.op
		if kind == "inspect_scene" or kind == "spawn_object":
			continue
		var path: String = op.node
		var node := root.get_node_or_null(NodePath(path))
		if node == null:
			errors.append({
				"code": "NODE_NOT_FOUND",
				"path": path,
				"message": "场景中找不到节点: %s" % path,
			})
			continue

		var resolved: Dictionary = op.duplicate(true)
		resolved["_node"] = node

		match kind:
			"place_object", "animate_object":
				if not (node is Node3D):
					errors.append({
						"code": "NODE_NOT_3D",
						"path": path,
						"message": "%s 需要 3D 节点，实际是 %s" % [path, node.get_class()],
					})
					continue
				_track_node(path, node)
				if kind == "place_object":
					_place_ops.append(resolved)
				else:
					_tracks.append(resolved)
			"control_camera":
				if not (node is Camera3D):
					errors.append({
						"code": "NODE_NOT_CAMERA",
						"path": path,
						"message": "%s 不是 Camera3D，实际是 %s" % [path, node.get_class()],
					})
					continue
				_track_node(path, node)
				resolved["_node"] = node
				_camera = resolved
			"play_action":
				if not (node is AnimationPlayer):
					errors.append({
						"code": "NODE_NOT_ANIMATION_PLAYER",
						"path": path,
						"message": "%s 不是 AnimationPlayer，实际是 %s" % [path, node.get_class()],
					})
					continue
				var anim: String = op.animation
				if not node.has_animation(anim):
					errors.append({
						"code": "ANIMATION_NOT_FOUND",
						"path": path,
						"message": "%s 中没有动画 %s（现有: %s）" % [path, anim, ", ".join(node.get_animation_list())],
					})
					continue
				# 播放器挂起后由 seek 精确驱动，避免真实时间参与。
				node.play(anim)
				node.pause()
				node.seek(0.0, true)
				resolved["_animated"] = _collect_animated(node, anim)
				_actions.append(resolved)

	return errors


func apply(frame: int) -> Dictionary:
	# 1. 还原基础变换
	for path in _base:
		var node: Node3D = _nodes[path]
		var base: Dictionary = _base[path]
		node.position = base.position
		node.rotation_degrees = base.rotation_deg
		node.scale = base.scale

	# 2. 静态摆放
	for op in _place_ops:
		var node: Node3D = op._node
		if op.has("position"):
			node.position = _vec3(op.position)
		if op.has("rotation_deg"):
			node.rotation_degrees = _vec3(op.rotation_deg)
		if op.has("scale"):
			node.scale = _vec3(op.scale)

	# 3. 关键帧轨道
	for op in _tracks:
		var node: Node3D = op._node
		var alpha := _alpha(frame, int(op.start_frame), int(op.end_frame), str(op.easing))
		var a := _vec3(op.from)
		var b := _vec3(op.to)
		match str(op.property):
			"position":
				node.position = a.lerp(b, alpha)
			"rotation_deg":
				node.rotation_degrees = a.lerp(b, alpha)
			"scale":
				node.scale = a.lerp(b, alpha)

	# 4. 镜头
	if not _camera.is_empty():
		_apply_camera(frame)

	# 5. 动画片段：放在最后，覆盖前面写过的属性
	for op in _actions:
		_apply_action(op, frame)

	return _trace(frame)


## 运行时创建一个基础体对象。只支持 box / sphere / capsule，够打通链路即可。
func _spawn(op: Dictionary) -> String:
	var parent_path := str(op.parent)
	var parent: Node = _root if parent_path == "." else _root.get_node_or_null(NodePath(parent_path))
	if parent == null:
		return "父节点不存在: " + parent_path
	if not (parent is Node3D):
		return "父节点不是 3D 节点: " + parent_path

	var node_name := str(op.name)
	if parent.has_node(NodePath(node_name)):
		return "同名节点已存在: %s/%s" % [parent_path, node_name]

	var size := _vec3(op.size)
	var mesh: PrimitiveMesh
	match str(op.shape):
		"sphere":
			var sphere := SphereMesh.new()
			sphere.radius = maxf(size.x, 0.01) * 0.5
			sphere.height = maxf(size.y, 0.01)
			mesh = sphere
		"capsule":
			var capsule := CapsuleMesh.new()
			capsule.radius = maxf(size.x, 0.01) * 0.5
			capsule.height = maxf(size.y, 0.01)
			mesh = capsule
		_:
			var box := BoxMesh.new()
			box.size = size
			mesh = box

	var color := _vec3(op.color)
	var material := StandardMaterial3D.new()
	material.albedo_color = Color(color.x, color.y, color.z, 1.0)
	material.roughness = 0.55
	mesh.material = material

	var instance := MeshInstance3D.new()
	instance.name = node_name
	instance.mesh = mesh
	if op.has("position"):
		instance.position = _vec3(op.position)
	if op.has("rotation_deg"):
		instance.rotation_degrees = _vec3(op.rotation_deg)
	if op.has("scale"):
		instance.scale = _vec3(op.scale)
	parent.add_child(instance)
	return ""


func _track_node(path: String, node: Node3D) -> void:
	if _base.has(path):
		return
	_nodes[path] = node
	_base[path] = {
		"position": node.position,
		"rotation_deg": node.rotation_degrees,
		"scale": node.scale,
	}


## 找出某段动画实际驱动的 3D 节点，供状态轨迹记录（不影响执行）。
func _collect_animated(player: AnimationPlayer, anim_name: String) -> Array:
	var out: Array = []
	var anim_root := player.get_node_or_null(player.root_node)
	if anim_root == null:
		return out
	var animation: Animation = player.get_animation(anim_name)
	for i in animation.get_track_count():
		var names := animation.track_get_path(i).get_concatenated_names()
		if names.is_empty() or _has_animated(out, names):
			continue
		var target := anim_root.get_node_or_null(NodePath(names))
		if target is Node3D:
			out.append({"path": names, "node": target})
	return out


static func _has_animated(list: Array, path: String) -> bool:
	for entry in list:
		if str(entry["path"]) == path:
			return true
	return false


func _apply_camera(frame: int) -> void:
	var cam: Camera3D = _camera._node
	var alpha := _alpha(frame, int(_camera.start_frame), int(_camera.end_frame), str(_camera.easing))
	var position := _vec_at(_camera, "position", alpha)

	if str(_camera.mode) == "look_at":
		var target := _vec_at(_camera, "target", alpha)
		cam.global_position = position
		var direction := target - position
		if direction.length() < EPS:
			direction = Vector3.FORWARD
		var up := Vector3.UP
		if absf(direction.normalized().dot(Vector3.UP)) > 0.999:
			up = Vector3.BACK
		cam.look_at(target, up)
	else:
		var rotation := _vec_at(_camera, "rotation_deg", alpha)
		cam.global_position = position
		cam.rotation_degrees = rotation

	if _camera.has("fov"):
		cam.fov = float(_camera.fov)
	elif _camera.has("fov_from"):
		cam.fov = lerpf(float(_camera.fov_from), float(_camera.fov_to), alpha)


func _apply_action(op: Dictionary, frame: int) -> void:
	var player: AnimationPlayer = op._node
	var length: float = player.get_animation(str(op.animation)).length
	var t := (float(frame) - float(op.start_frame)) / _fps * float(op.speed) + float(op.offset)
	if length > 0.0:
		if bool(op.loop):
			t = fmod(t, length)
			if t < 0.0:
				t += length
		else:
			t = clampf(t, 0.0, length)
	player.seek(t, true)


func _vec_at(op: Dictionary, key: String, alpha: float) -> Vector3:
	var from_key := key + "_from"
	var to_key := key + "_to"
	if op.has(from_key) and op.has(to_key):
		return _vec3(op[from_key]).lerp(_vec3(op[to_key]), alpha)
	if op.has(from_key):
		return _vec3(op[from_key])
	if op.has(key):
		return _vec3(op[key])
	return Vector3.ZERO


static func _vec3(value: Variant) -> Vector3:
	if value is Array and value.size() == 3:
		return Vector3(float(value[0]), float(value[1]), float(value[2]))
	if value is Vector3:
		return value
	return Vector3.ZERO


static func _alpha(frame: int, start: int, end: int, easing: String) -> float:
	if end <= start:
		return 1.0 if frame >= end else 0.0
	var t := clampf(float(frame - start) / float(end - start), 0.0, 1.0)
	match easing:
		"linear":
			return t
		"ease_in":
			return t * t
		"ease_out":
			return 1.0 - (1.0 - t) * (1.0 - t)
		"ease_in_out":
			return 3.0 * t * t - 2.0 * t * t * t
		"step":
			return 1.0 if t >= 1.0 else 0.0
		_:
			return t * t * (3.0 - 2.0 * t)


func _trace(frame: int) -> Dictionary:
	var nodes := {}
	for path in _nodes:
		var node: Node3D = _nodes[path]
		nodes[path] = {
			"position": _round_vec(node.position),
			"rotation_deg": _round_vec(node.rotation_degrees),
			"scale": _round_vec(node.scale),
		}
	var camera := {}
	if not _camera.is_empty():
		var cam: Camera3D = _camera._node
		camera = {
			"path": str(_camera.node),
			"position": _round_vec(cam.global_position),
			"rotation_deg": _round_vec(cam.global_rotation_degrees),
			"fov": snappedf(cam.fov, 0.000001),
		}
	var actions := {}
	for op in _actions:
		var player: AnimationPlayer = op._node
		actions[str(op.node)] = {
			"animation": str(op.animation),
			"time": snappedf(player.current_animation_position, 0.000001),
		}

	var animated := {}
	for op in _actions:
		for entry in op._animated:
			var animated_node: Node3D = entry["node"]
			animated[str(entry["path"])] = {
				"position": _round_vec(animated_node.position),
				"rotation_deg": _round_vec(animated_node.rotation_degrees),
				"scale": _round_vec(animated_node.scale),
			}

	var trace := {"frame": frame, "nodes": nodes, "camera": camera, "actions": actions}
	if not animated.is_empty():
		trace["animated"] = animated
	return trace


static func _round_vec(v: Vector3) -> Array:
	return [snappedf(v.x, EPS), snappedf(v.y, EPS), snappedf(v.z, EPS)]
