extends RefCounted
## 交付资产加载器：绕过 Godot 导入系统，直接解码 res:// 下的交付 PNG。
##
## 为什么不用 load()/ResourceLoader：
##   I1 试点资产（pilot_scout / button_l / platform_dusk）交付目录里没有 .import，
##   非编辑器运行 load("res://....png") 会拿不到资源。渲染器必须能直接读交付原件，
##   所以这里用 Image.load_from_file + get_region 逐帧切片，再包成 ImageTexture。
##
## 像素保真：
##   - 强制 RGBA8，不做缩放、不做 mipmap、不做 sRGB 转换；
##   - 每个 sheet 帧切成独立的 ImageTexture，避免 AtlasTexture 边缘采样；
##   - 节点侧统一 TEXTURE_FILTER_NEAREST。

var errors: Array = []
var _image_cache: Dictionary = {}
var _sheet_cache: Dictionary = {}


func to_os_path(path: String) -> String:
	if path.begins_with("res://"):
		return ProjectSettings.globalize_path(path)
	return path


func load_image(path: String) -> Image:
	var os_path := to_os_path(path)
	if _image_cache.has(os_path):
		return _image_cache[os_path]
	if not FileAccess.file_exists(os_path):
		errors.append("image missing: " + os_path)
		return null
	var img := Image.load_from_file(os_path)
	if img == null:
		errors.append("image decode failed: " + os_path)
		return null
	img.convert(Image.FORMAT_RGBA8)
	_image_cache[os_path] = img
	return img


func read_json(path: String) -> Variant:
	var os_path := to_os_path(path)
	if not FileAccess.file_exists(os_path):
		errors.append("json missing: " + os_path)
		return null
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(os_path))
	if parsed == null:
		errors.append("json parse failed: " + os_path)
	return parsed


## 把 Aseprite 风格图集切成逐帧 Image（供需要 CPU 侧处理的场合，例如状态着色烘焙）。
func sheet_frame_images(sheet_png: String, sheet_json: String) -> Array:
	var out: Array = []
	var img := load_image(sheet_png)
	if img == null:
		return out
	var doc: Variant = read_json(sheet_json)
	if typeof(doc) != TYPE_DICTIONARY:
		return out
	for entry in doc.get("frames", []):
		var r: Dictionary = entry.get("frame", {})
		var region := Rect2i(int(r.get("x", 0)), int(r.get("y", 0)), int(r.get("w", 0)), int(r.get("h", 0)))
		if region.size.x <= 0 or region.size.y <= 0:
			continue
		out.append(img.get_region(region))
	return out


## 把 Aseprite 风格图集切成逐帧纹理。返回 Array[ImageTexture]，失败返回空数组。
func sheet_frames(sheet_png: String, sheet_json: String) -> Array:
	var cache_key := sheet_png + "|" + sheet_json
	if _sheet_cache.has(cache_key):
		return _sheet_cache[cache_key]
	var out: Array = []
	var img := load_image(sheet_png)
	if img == null:
		return out
	var doc: Variant = read_json(sheet_json)
	if typeof(doc) != TYPE_DICTIONARY:
		return out
	var frames: Array = doc.get("frames", [])
	if frames.is_empty():
		errors.append("sheet has no frames: " + sheet_json)
		return out
	var iw := img.get_width()
	var ih := img.get_height()
	for i in range(frames.size()):
		var entry: Dictionary = frames[i]
		var r: Dictionary = entry.get("frame", {})
		var region := Rect2i(int(r.get("x", 0)), int(r.get("y", 0)), int(r.get("w", 0)), int(r.get("h", 0)))
		if region.size.x <= 0 or region.size.y <= 0:
			errors.append("sheet frame %d has empty rect: %s" % [i, sheet_json])
			return []
		if region.position.x < 0 or region.position.y < 0 \
				or region.position.x + region.size.x > iw \
				or region.position.y + region.size.y > ih:
			errors.append("sheet frame %d rect %s outside %dx%d: %s"
				% [i, str(region), iw, ih, sheet_json])
			return []
		var sub := img.get_region(region)
		out.append(ImageTexture.create_from_image(sub))
	_sheet_cache[cache_key] = out
	return out


## 单帧图集（道具 / 场景）：只取第 0 帧。
func single_texture(sheet_png: String, sheet_json: String) -> Texture2D:
	var frames := sheet_frames(sheet_png, sheet_json)
	if frames.is_empty():
		return null
	return frames[0]
