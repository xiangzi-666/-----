extends RefCounted

## 场景盘点：把当前场景树整理成 JSON，供导演 Agent 在不下发渲染的前提下「看」场景。
## 只读，不改变任何节点状态。

const MAX_NODES := 2000


static func collect(root: Node, scene_path: String, frame: int) -> Dictionary:
	var nodes: Array = []
	var flag := [false]
	_walk(root, root, nodes, 0, flag)
	return {
		"scene": scene_path,
		"frame": frame,
		"node_count": nodes.size(),
		"truncated": flag[0],
		"nodes": nodes,
	}


static func _walk(node: Node, root: Node, out: Array, depth: int, truncated: Array) -> void:
	if out.size() >= MAX_NODES:
		truncated[0] = true
		return
	var entry := {
		"path": "." if node == root else str(root.get_path_to(node)),
		"name": str(node.name),
		"type": node.get_class(),
		"depth": depth,
	}
	var script: Variant = node.get_script()
	if script != null and script is Script:
		entry["script"] = (script as Script).resource_path

	if node is Node3D:
		entry["position"] = _vec(node.position)
		entry["rotation_deg"] = _vec(node.rotation_degrees)
		entry["scale"] = _vec(node.scale)
		entry["visible"] = node.visible

	if node is MeshInstance3D:
		var mesh: Mesh = node.mesh
		entry["mesh"] = mesh.get_class() if mesh != null else null
		entry["aabb_world"] = _aabb(node.global_transform * node.get_aabb())
		entry["materials"] = _materials(node)

	if node is Camera3D:
		entry["camera"] = {
			"fov": snappedf(node.fov, 0.000001),
			"near": snappedf(node.near, 0.000001),
			"far": snappedf(node.far, 0.000001),
			"current": node.current,
			"projection": node.projection,
		}

	if node is Light3D:
		entry["light"] = {
			"energy": snappedf(node.light_energy, 0.000001),
			"color": node.light_color.to_html(false),
			"shadow": node.shadow_enabled,
			"type": node.get_class(),
		}

	if node is AnimationPlayer:
		var animations := []
		for name in node.get_animation_list():
			var anim: Animation = node.get_animation(str(name))
			animations.append({
				"name": str(name),
				"length": snappedf(anim.length, 0.000001),
				"loop": anim.loop_mode,
				"tracks": anim.get_track_count(),
			})
		entry["animation_player"] = {
			"libraries": node.get_animation_library_list(),
			"animations": animations,
		}

	out.append(entry)
	for child in node.get_children():
		_walk(child, root, out, depth + 1, truncated)


static func _materials(node: MeshInstance3D) -> Array:
	var names := []
	var mesh := node.mesh
	if mesh == null:
		return names
	for i in mesh.get_surface_count():
		var mat := node.get_active_material(i)
		names.append(mat.resource_name if mat != null and not mat.resource_name.is_empty() else null)
	return names


static func _aabb(box: AABB) -> Dictionary:
	return {
		"min": _vec(box.position),
		"max": _vec(box.position + box.size),
	}


static func _vec(v: Vector3) -> Array:
	return [snappedf(v.x, 0.000001), snappedf(v.y, 0.000001), snappedf(v.z, 0.000001)]
