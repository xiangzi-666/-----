extends Node

## AssetDelivery — runtime access to assets delivered by asset-service.
##
## The Windows importer writes res://assets/delivered/catalog.json and immutable
## per-version directories (v1, v2, ...).  Nothing here is generated as .tres, so the
## loader survives Godot resource-format changes and always picks the version that the
## catalog declares as current.
##
## Usage:
##   var tex := AssetDelivery.get_texture("character/hero_knight")
##   var frames := AssetDelivery.get_sprite_frames("character/hero_knight")
##   var sprite := AssetDelivery.make_animated_sprite("action/knight_walk")
##
## Version pinning: pass version = 1, 2, ... to read an older immutable version.

const CATALOG_PATH := "res://assets/delivered/catalog.json"

var catalog: Dictionary = {}
var loaded := false
var last_error := ""

var _frames_cache: Dictionary = {}


func _ready() -> void:
	reload()


func reload() -> bool:
	loaded = false
	catalog = {}
	last_error = ""
	_frames_cache.clear()
	if not FileAccess.file_exists(CATALOG_PATH):
		last_error = "catalog not found: %s（尚未执行 Windows 导入器）" % CATALOG_PATH
		return false
	var text := FileAccess.get_file_as_string(CATALOG_PATH)
	var data: Variant = JSON.parse_string(text)
	if typeof(data) != TYPE_DICTIONARY:
		last_error = "catalog is not a JSON object"
		push_error("AssetDelivery: " + last_error)
		return false
	var assets: Variant = data.get("assets", null)
	if typeof(assets) != TYPE_DICTIONARY:
		last_error = "catalog.assets missing"
		push_error("AssetDelivery: " + last_error)
		return false
	catalog = data
	loaded = true
	return true


func list_assets() -> PackedStringArray:
	var out := PackedStringArray()
	var assets: Dictionary = catalog.get("assets", {})
	for key in assets.keys():
		out.append(str(key))
	out.sort()
	return out


func has_asset(asset_id: String) -> bool:
	return not get_entry(asset_id).is_empty()


## Returns a merged entry: version fields + id/category/name/version/versions_available.
## version <= 0 means "current".
func get_entry(asset_id: String, version: int = 0) -> Dictionary:
	if not loaded and not reload():
		return {}
	var assets: Dictionary = catalog.get("assets", {})
	if not assets.has(asset_id):
		return {}
	var rec: Dictionary = assets[asset_id]
	var versions: Dictionary = rec.get("versions", {})
	if versions.is_empty():
		return {}
	var v := version
	if v <= 0:
		v = int(rec.get("current", 0))
	var key := str(v)
	if not versions.has(key):
		return {}
	var entry: Dictionary = versions[key].duplicate(true)
	entry["id"] = asset_id
	entry["category"] = rec.get("category", "")
	entry["name"] = rec.get("name", "")
	entry["display_name"] = rec.get("display_name", "")
	entry["tags"] = rec.get("tags", [])
	entry["version"] = v
	var available: Array = []
	for k in versions.keys():
		available.append(int(k))
	available.sort()
	entry["versions_available"] = available
	return entry


func get_texture(asset_id: String, version: int = 0) -> Texture2D:
	var entry := get_entry(asset_id, version)
	if entry.is_empty():
		return null
	var path := _str_or_empty(entry.get("primary"))
	if path.is_empty() or not ResourceLoader.exists(path):
		push_warning("AssetDelivery: texture missing %s" % path)
		return null
	return load(path) as Texture2D


## Builds SpriteFrames from the Aseprite-compatible sheet JSON that asset-service emits.
## Animation "default" holds every frame; each frameTag becomes an extra animation.
func get_sprite_frames(asset_id: String, version: int = 0) -> SpriteFrames:
	var entry := get_entry(asset_id, version)
	if entry.is_empty():
		return null
	var key := "%s@%d" % [asset_id, int(entry.get("version", 0))]
	if _frames_cache.has(key):
		return _frames_cache[key]
	var sheet_png := _str_or_empty(entry.get("sheet_png"))
	var sheet_json := _str_or_empty(entry.get("sheet_json"))
	if sheet_png.is_empty() or sheet_json.is_empty():
		return null
	if not ResourceLoader.exists(sheet_png) or not FileAccess.file_exists(sheet_json):
		push_warning("AssetDelivery: sheet missing for %s" % asset_id)
		return null
	var frames := _build_sprite_frames(sheet_png, sheet_json)
	if frames != null:
		_frames_cache[key] = frames
	return frames


func _build_sprite_frames(sheet_png: String, sheet_json: String) -> SpriteFrames:
	var tex := load(sheet_png) as Texture2D
	if tex == null:
		return null
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(sheet_json))
	if typeof(parsed) != TYPE_DICTIONARY:
		push_error("AssetDelivery: invalid sheet JSON %s" % sheet_json)
		return null
	var raw_frames: Variant = parsed.get("frames", [])
	if typeof(raw_frames) != TYPE_ARRAY or raw_frames.is_empty():
		return null
	var durations: Array[float] = []
	var rects: Array[Rect2] = []
	for f in raw_frames:
		if typeof(f) != TYPE_DICTIONARY:
			continue
		var r: Dictionary = f.get("frame", {})
		rects.append(Rect2(float(r.get("x", 0)), float(r.get("y", 0)),
				float(r.get("w", 0)), float(r.get("h", 0))))
		durations.append(maxf(float(f.get("duration", 100)) / 1000.0, 0.001))
	if rects.is_empty():
		return null

	var sf := SpriteFrames.new()
	if sf.has_animation("default"):
		sf.remove_animation("default")
	sf.add_animation("default")
	sf.set_animation_loop("default", true)
	sf.set_animation_speed("default", 1.0)
	for i in rects.size():
		sf.add_frame("default", _atlas(tex, rects[i]), durations[i])

	var meta: Variant = parsed.get("meta", {})
	var tags: Variant = meta.get("frameTags", []) if typeof(meta) == TYPE_DICTIONARY else []
	if typeof(tags) == TYPE_ARRAY:
		for tag in tags:
			if typeof(tag) != TYPE_DICTIONARY:
				continue
			var anim := str(tag.get("name", ""))
			if anim.is_empty() or anim == "default":
				continue
			if sf.has_animation(anim):
				continue
			sf.add_animation(anim)
			sf.set_animation_loop(anim, true)
			sf.set_animation_speed(anim, 1.0)
			var from_i: int = maxi(int(tag.get("from", 0)), 0)
			var to_i: int = mini(int(tag.get("to", rects.size() - 1)), rects.size() - 1)
			for i in range(from_i, to_i + 1):
				sf.add_frame(anim, _atlas(tex, rects[i]), durations[i])
	return sf


func _atlas(tex: Texture2D, region: Rect2) -> AtlasTexture:
	var at := AtlasTexture.new()
	at.atlas = tex
	at.region = region
	at.filter_clip = false
	return at


func make_animated_sprite(asset_id: String, autoplay: String = "default",
		version: int = 0) -> AnimatedSprite2D:
	var frames := get_sprite_frames(asset_id, version)
	if frames == null:
		return null
	var sprite := AnimatedSprite2D.new()
	sprite.name = asset_id.get_file()
	sprite.sprite_frames = frames
	sprite.texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
	if autoplay != "" and frames.has_animation(autoplay):
		sprite.autoplay = autoplay
		sprite.play(autoplay)
	return sprite


func make_sprite(asset_id: String, version: int = 0) -> Sprite2D:
	var tex := get_texture(asset_id, version)
	if tex == null:
		return null
	var sprite := Sprite2D.new()
	sprite.name = asset_id.get_file()
	sprite.texture = tex
	sprite.texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
	return sprite


func _str_or_empty(value: Variant) -> String:
	if value == null:
		return ""
	return str(value)
