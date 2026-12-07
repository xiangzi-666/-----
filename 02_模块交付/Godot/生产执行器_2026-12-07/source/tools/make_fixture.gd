extends Node3D

## 夹具生成器：用脚本构建 fixtures/stage_demo.tscn，全程不打开编辑器。
## 生成物是标准 PackedScene，可被运行时按普通场景加载。
## 重跑会覆盖同名文件，保证夹具可复现。

const OUT_SCENE := "res://fixtures/stage_demo.tscn"


func _ready() -> void:
	var root := Node3D.new()
	root.name = "Stage"

	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = Color(0.062, 0.072, 0.098)
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color(0.46, 0.52, 0.62)
	env.ambient_light_energy = 0.72
	env.tonemap_mode = Environment.TONE_MAPPER_LINEAR
	env.glow_enabled = false
	env.ssao_enabled = false
	env.ssil_enabled = false
	env.sdfgi_enabled = false
	env.fog_enabled = false
	env.adjustment_enabled = false

	var world_env := WorldEnvironment.new()
	world_env.name = "WorldEnvironment"
	world_env.environment = env
	_attach(root, world_env, root)

	var sun := DirectionalLight3D.new()
	sun.name = "KeyLight"
	sun.rotation_degrees = Vector3(-52, -38, 0)
	sun.light_color = Color(1.0, 0.96, 0.90)
	sun.light_energy = 1.7
	sun.shadow_enabled = true
	sun.directional_shadow_max_distance = 40.0
	_attach(root, sun, root)

	var fill := OmniLight3D.new()
	fill.name = "FillLight"
	fill.position = Vector3(3.2, 3.0, 3.4)
	fill.light_color = Color(0.55, 0.72, 1.0)
	fill.light_energy = 1.1
	fill.omni_range = 14.0
	fill.shadow_enabled = false
	_attach(root, fill, root)

	# --- 地面与背景 ---
	var ground := MeshInstance3D.new()
	ground.name = "Ground"
	var ground_mesh := BoxMesh.new()
	ground_mesh.size = Vector3(40.0, 0.2, 40.0)
	ground_mesh.material = _material(Color(0.19, 0.20, 0.235), 0.85, 0.0)
	ground.mesh = ground_mesh
	ground.position = Vector3(0, -0.1, 0)
	_attach(root, ground, root)

	var backdrop := MeshInstance3D.new()
	backdrop.name = "Backdrop"
	var backdrop_mesh := BoxMesh.new()
	backdrop_mesh.size = Vector3(40.0, 16.0, 0.3)
	backdrop_mesh.material = _material(Color(0.13, 0.145, 0.18), 0.95, 0.0)
	backdrop.mesh = backdrop_mesh
	backdrop.position = Vector3(0, 8.0, -9.0)
	_attach(root, backdrop, root)

	# --- 角色 ---
	var actor := MeshInstance3D.new()
	actor.name = "Actor"
	var actor_mesh := CapsuleMesh.new()
	actor_mesh.radius = 0.36
	actor_mesh.height = 1.5
	actor_mesh.material = _material(Color(0.96, 0.56, 0.16), 0.42, 0.05)
	actor.mesh = actor_mesh
	actor.position = Vector3(-2.6, 0.75, 0.4)
	_attach(root, actor, root)

	# --- 道具（用旋转轨道验证角度插值） ---
	var prop := MeshInstance3D.new()
	prop.name = "Prop"
	var prop_mesh := BoxMesh.new()
	prop_mesh.size = Vector3(0.9, 0.9, 0.9)
	prop_mesh.material = _material(Color(0.18, 0.72, 0.74), 0.30, 0.15)
	prop.mesh = prop_mesh
	prop.position = Vector3(2.2, 0.45, 0.2)
	prop.rotation_degrees = Vector3(0, 20, 0)
	_attach(root, prop, root)

	# --- 光球（由 AnimationPlayer 驱动） ---
	var orb := MeshInstance3D.new()
	orb.name = "Orb"
	var orb_mesh := SphereMesh.new()
	orb_mesh.radius = 0.3
	orb_mesh.height = 0.6
	var orb_material := _material(Color(1.0, 0.86, 0.42), 0.35, 0.0)
	orb_material.emission_enabled = true
	orb_material.emission = Color(1.0, 0.78, 0.32)
	orb_material.emission_energy_multiplier = 2.6
	orb_mesh.material = orb_material
	orb.mesh = orb_mesh
	orb.position = Vector3(0.2, 1.6, -1.6)
	_attach(root, orb, root)

	# --- 相机 ---
	var camera := Camera3D.new()
	camera.name = "Camera3D"
	camera.fov = 45.0
	camera.near = 0.05
	camera.far = 200.0
	camera.position = Vector3(0, 2.8, 7.8)
	camera.basis = _look_basis(camera.position, Vector3(0, 0.85, 0))
	_attach(root, camera, root)

	# --- 动画：bob（位移） + spin（旋转） ---
	var player := AnimationPlayer.new()
	player.name = "OrbAnim"
	var library := AnimationLibrary.new()
	library.add_animation("bob", _bob_animation())
	library.add_animation("spin", _spin_animation())
	player.add_animation_library("", library)
	_attach(root, player, root)

	var dir_error := DirAccess.make_dir_recursive_absolute(
		ProjectSettings.globalize_path("res://fixtures")
	)
	if dir_error != OK and dir_error != ERR_ALREADY_EXISTS:
		printerr("FIXTURE_MKDIR_FAILED %d" % dir_error)
		get_tree().quit(1)
		return

	var packed := PackedScene.new()
	var pack_error := packed.pack(root)
	if pack_error != OK:
		printerr("FIXTURE_PACK_FAILED %d" % pack_error)
		get_tree().quit(1)
		return
	var save_error := ResourceSaver.save(packed, OUT_SCENE)
	if save_error != OK:
		printerr("FIXTURE_SAVE_FAILED %d" % save_error)
		get_tree().quit(1)
		return

	var reloaded := load(OUT_SCENE) as PackedScene
	var count := 0
	if reloaded != null:
		var instance := reloaded.instantiate()
		count = _count_nodes(instance)
		instance.free()

	print("FIXTURE_OK %s nodes=%d" % [OUT_SCENE, count])
	get_tree().quit(0 if reloaded != null else 1)


func _attach(parent: Node, child: Node, owner: Node) -> void:
	parent.add_child(child)
	child.owner = owner


func _material(color: Color, roughness: float, metallic: float) -> StandardMaterial3D:
	var mat := StandardMaterial3D.new()
	mat.albedo_color = color
	mat.roughness = roughness
	mat.metallic = metallic
	return mat


## 由「相机指向目标」直接算基向量，避免依赖节点是否已在场景树里。
func _look_basis(from: Vector3, to: Vector3) -> Basis:
	var z := (from - to).normalized()
	var x := Vector3.UP.cross(z).normalized()
	var y := z.cross(x).normalized()
	return Basis(x, y, z)


func _bob_animation() -> Animation:
	var anim := Animation.new()
	anim.length = 1.0
	anim.loop_mode = Animation.LOOP_LINEAR
	var track := anim.add_track(Animation.TYPE_VALUE)
	anim.track_set_path(track, NodePath("Orb:position"))
	anim.value_track_set_update_mode(track, Animation.UPDATE_CONTINUOUS)
	anim.track_insert_key(track, 0.0, Vector3(0.2, 1.60, -1.6))
	anim.track_insert_key(track, 0.5, Vector3(0.2, 2.20, -1.6))
	anim.track_insert_key(track, 1.0, Vector3(0.2, 1.60, -1.6))

	var squash := anim.add_track(Animation.TYPE_VALUE)
	anim.track_set_path(squash, NodePath("Orb:scale"))
	anim.value_track_set_update_mode(squash, Animation.UPDATE_CONTINUOUS)
	anim.track_insert_key(squash, 0.0, Vector3(1, 1, 1))
	anim.track_insert_key(squash, 0.5, Vector3(1.12, 0.88, 1.12))
	anim.track_insert_key(squash, 1.0, Vector3(1, 1, 1))
	return anim


func _spin_animation() -> Animation:
	var anim := Animation.new()
	anim.length = 2.0
	anim.loop_mode = Animation.LOOP_LINEAR
	var track := anim.add_track(Animation.TYPE_VALUE)
	anim.track_set_path(track, NodePath("Orb:rotation_degrees"))
	anim.value_track_set_update_mode(track, Animation.UPDATE_CONTINUOUS)
	anim.track_insert_key(track, 0.0, Vector3(0, 0, 0))
	anim.track_insert_key(track, 2.0, Vector3(0, 360, 0))
	return anim


func _count_nodes(node: Node) -> int:
	var total := 1
	for child in node.get_children():
		total += _count_nodes(child)
	return total


