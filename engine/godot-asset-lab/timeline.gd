extends Node2D

const FPS := 30
var frame := 0
var preview_time := 0.0
var interaction_frame := 132
var signal_frame := 150
var signal_color := Color("ffbf73")
var actor: Node2D
var prop: Node2D
var stop_x := 282

func _ready() -> void:
	var config_path := "res://shot.json"
	var assets_path := ""
	var args := OS.get_cmdline_user_args()
	if args.size() in [2, 4] and args[0] == "--shot" and (args.size() == 2 or args[2] == "--assets"):
		config_path = args[1]
		if args.size() == 4:
			assets_path = args[3]
	elif not args.is_empty():
		push_error("Usage: -- --shot <json path> [--assets <selection json path>]")
		get_tree().quit(2)
		return
	var config = JSON.parse_string(FileAccess.get_file_as_string(config_path))
	if not config is Dictionary:
		push_error("Cannot read shot configuration: " + config_path)
		get_tree().quit(2)
		return
	interaction_frame = int(config.get("interactionFrame", 132))
	signal_frame = int(config.get("signalFrame", 150))
	signal_color = Color.from_string(str(config.get("signalColor", "#ffbf73")), Color("ffbf73"))
	if interaction_frame < 90 or interaction_frame > 140 or signal_frame < interaction_frame or signal_frame >= 200:
		push_error("Invalid interaction or signal frame")
		get_tree().quit(2)
		return
	var selection = config.get("assets", {})
	if not assets_path.is_empty():
		selection = JSON.parse_string(FileAccess.get_file_as_string(assets_path))
	if not mount_assets(selection):
		get_tree().quit(2)

func mount_assets(selection: Variant) -> bool:
	var catalog = JSON.parse_string(FileAccess.get_file_as_string("res://assets/catalog.json"))
	if not catalog is Dictionary or not selection is Dictionary:
		push_error("Invalid asset catalog or selection")
		return false
	var chosen := {}
	var defaults := {"actor": "courier@1", "walk": "steady@1", "prop": "beacon@1"}
	for slot in defaults:
		var id = selection.get(slot, defaults[slot])
		if not id is String or not catalog[slot].has(id):
			push_error("Unknown %s asset: %s" % [slot, str(id)])
			return false
		chosen[slot] = id
	var actor_scene := load(catalog.actor[chosen.actor]) as PackedScene
	var prop_scene := load(catalog.prop[chosen.prop]) as PackedScene
	var walk = JSON.parse_string(FileAccess.get_file_as_string(catalog.walk[chosen.walk]))
	if actor_scene == null or prop_scene == null or not valid_walk(walk):
		push_error("Invalid actor, walk, or prop asset")
		return false
	actor = actor_scene.instantiate()
	prop = prop_scene.instantiate()
	actor.walk_clip = walk
	$ActorSlot.add_child(actor)
	$PropSlot.add_child(prop)
	stop_x = int($PropSlot.position.x) + prop.stand_offset_x
	print("ASSET_SELECTION " + JSON.stringify(chosen))
	return true

func valid_walk(clip: Variant) -> bool:
	if not clip is Dictionary or not clip.get("keys") is Array or int(clip.get("holdFrames", 0)) < 1:
		return false
	var keys: Array = clip["keys"]
	if keys.is_empty():
		return false
	for key in keys:
		if not key is Dictionary or not key.has("stride") or not key.has("lift"):
			return false
		if not (key.stride is float or key.stride is int) or not (key.lift is float or key.lift is int):
			return false
	return true

func _process(delta: float) -> void:
	if OS.has_feature("movie"):
		apply_frame(frame)
		frame += 1
	else:
		apply_frame(int(preview_time * FPS) % (10 * FPS))
		preview_time += delta

func apply_frame(index: int) -> void:
	var actor_x := 72
	var pose := "idle"
	var pose_start := 0
	if index >= 45 and index < interaction_frame:
		actor_x = roundi(lerpf(72.0, float(stop_x), float(index - 45) / (interaction_frame - 45)))
		pose = "walk"
		pose_start = 45
	elif index >= interaction_frame and index < 202:
		actor_x = stop_x
		pose = "interact"
		pose_start = interaction_frame
	elif index >= 202:
		actor_x = roundi(lerpf(float(stop_x), 377.0, clampf(float(index - 202) / 59.0, 0.0, 1.0)))
		pose = "walk" if index < 261 else "idle"
		pose_start = 202 if index < 261 else 261
	actor.position.x = actor_x - $ActorSlot.position.x
	actor.set_pose(pose, index - pose_start)
	prop.set_signal(index >= signal_frame, index - signal_frame, signal_color)

	var camera_x := roundi(lerpf(160.0, 178.0, clampf(float(index) / 44.0, 0.0, 1.0)))
	var camera_y := 90
	var zoom := 1
	var shot := "pan"
	if index >= 45 and index < 132:
		camera_x = clampi(actor_x + 70, 178, 334)
		shot = "follow"
	elif index >= 132 and index < 202:
		camera_x = 295
		camera_y = 118
		zoom = 2
		shot = "close_up"
	elif index >= 202:
		camera_x = clampi(actor_x + 52, 334, 397)
		shot = "follow"
	$Camera.position = Vector2(camera_x, camera_y)
	$Camera.zoom = Vector2(zoom, zoom)
	$Camera.force_update_scroll()
	if OS.has_feature("movie") and index in [0, 30, 80, 132, 155, 230, 285, 299]:
		print("FRAME_STATE " + JSON.stringify({
			"frame": index, "actorX": actor_x, "pose": pose, "shot": shot,
			"cameraX": camera_x, "zoom": zoom, "beaconOn": index >= signal_frame
		}))
