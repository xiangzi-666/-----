extends Node2D

# 机制探针：只验证「能否在无人工操作的情况下把一帧真实画面抓成 PNG」。
# 不参与正式执行器，驗证完可删。

const OUT_DIR := "res://_probe_out"

var _quad: ColorRect


func _ready() -> void:
	var info := {
		"engine": Engine.get_version_info()["string"],
		"display_driver": DisplayServer.get_name(),
		"adapter": RenderingServer.get_video_adapter_name(),
		"vendor": RenderingServer.get_video_adapter_vendor(),
		"rendering_method": ProjectSettings.get_setting("rendering/renderer/rendering_method", "?"),
		"window": [get_window().size.x, get_window().size.y],
		"viewport": [
			int(get_viewport().get_visible_rect().size.x),
			int(get_viewport().get_visible_rect().size.y),
		],
		"headless": DisplayServer.get_name() == "headless",
	}
	print("PROBE_INFO " + JSON.stringify(info))

	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(OUT_DIR))

	# 2D 色块：颜色可预期，用来判断抓到的到底是不是本帧。
	_quad = ColorRect.new()
	_quad.color = Color(1, 0, 0, 1)
	_quad.position = Vector2(0, 0)
	_quad.size = Vector2(64, 64)
	add_child(_quad)

	# 3D 内容：确认 3D 管线也进入同一张图。
	var cam := Camera3D.new()
	cam.position = Vector3(0, 0, 3)
	add_child(cam)
	var mesh := MeshInstance3D.new()
	mesh.mesh = BoxMesh.new()
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.1, 0.4, 1.0)
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	mesh.material_override = mat
	mesh.position = Vector3(1.2, 0, 0)
	mesh.scale = Vector3(0.6, 0.6, 0.6)
	add_child(mesh)

	await get_tree().process_frame

	_quad.color = Color(1, 0, 0, 1)
	await _shot("red")
	_quad.color = Color(0, 1, 0, 1)
	await _shot("green")
	_quad.color = Color(0, 0, 1, 1)
	await _shot("blue")

	print("PROBE_DONE")
	get_tree().quit(0)


func _shot(tag: String) -> void:
	await get_tree().process_frame
	RenderingServer.force_draw(true)
	await RenderingServer.frame_post_draw

	var tex := get_viewport().get_texture()
	if tex == null:
		print("PROBE_CAPTURE no_texture " + tag)
		return
	var img := tex.get_image()
	if img == null:
		print("PROBE_CAPTURE null image " + tag)
		return
	if img.is_compressed():
		img.decompress()

	var w := img.get_width()
	var h := img.get_height()
	var quad_px := img.get_pixel(32, 32)
	var bg_px := img.get_pixel(w - 8, h - 8)
	var path := "%s/%s.png" % [OUT_DIR, tag]
	var err := img.save_png(path)
	print("PROBE_CAPTURE %s size=%dx%d quad=%s bg=%s save=%d" % [
		tag, w, h, quad_px.to_html(false), bg_px.to_html(false), err,
	])
