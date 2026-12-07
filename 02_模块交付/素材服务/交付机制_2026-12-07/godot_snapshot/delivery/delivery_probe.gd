extends Node

## Headless self-check for delivered assets.
## Run:
##   godot --headless --path <project> res://delivery/delivery_probe.tscn
## Optional: -- --asset character/hero_knight

func _ready() -> void:
	var only := ""
	var args := OS.get_cmdline_user_args()
	for i in args.size():
		if args[i] == "--asset" and i + 1 < args.size():
			only = args[i + 1]

	var result := {"ok": true, "catalog": false, "assets": [], "errors": []}
	if not AssetDelivery.reload():
		result["ok"] = false
		result["errors"].append(AssetDelivery.last_error)
		_finish(result)
		return
	result["catalog"] = true

	var ids := AssetDelivery.list_assets()
	if ids.is_empty():
		result["ok"] = false
		result["errors"].append("catalog has no assets")

	for id in ids:
		if only != "" and id != only:
			continue
		var entry := AssetDelivery.get_entry(id)
		var item := {"id": id, "version": int(entry.get("version", 0)), "ok": true}
		var tex := AssetDelivery.get_texture(id)
		if tex == null:
			item["ok"] = false
			result["errors"].append("texture missing: " + id)
		else:
			item["size"] = [tex.get_width(), tex.get_height()]
		var sheet_json_variant: Variant = entry.get("sheet_json")
		var sheet_json := "" if sheet_json_variant == null else str(sheet_json_variant)
		if not sheet_json.is_empty():
			var frames := AssetDelivery.get_sprite_frames(id)
			if frames == null:
				item["ok"] = false
				result["errors"].append("sprite_frames missing: " + id)
			else:
				var count := frames.get_frame_count("default")
				item["frames"] = count
				item["animations"] = frames.get_animation_names()
				var expected := int(entry.get("frames", 0))
				if count < 1 or (expected > 0 and count != expected):
					item["ok"] = false
					result["errors"].append("frame count %d != expected %d for %s" % [count, expected, id])
		if not item["ok"]:
			result["ok"] = false
		result["assets"].append(item)

	if result["assets"].is_empty():
		result["ok"] = false
		result["errors"].append("no asset matched probe filter")
	_finish(result)


func _finish(result: Dictionary) -> void:
	print("DELIVERY_PROBE " + JSON.stringify(result))
	get_tree().quit(0 if result["ok"] else 1)
