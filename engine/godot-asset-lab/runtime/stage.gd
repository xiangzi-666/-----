extends Node2D
## 场景装配：背景色 + 场景位图 + 障碍物/活动边界校验。
##
## backdrop.color 画在一块远超舞台的 ColorRect 上，摄像机平移/特写时不会出现空洞；
## 场景位图按 scene 描述符的 top_left 锚点贴在 (0,0)，不做缩放（1x 交付）。

var scene_id := ""
var ground_y := 139
var walk_bounds := {"left": 0, "right": 320}
var obstacles: Array = []
var stage_size := Vector2i(320, 180)

var backdrop: ColorRect
var scene_sprite: Sprite2D


func setup(p_id: String, scene_def: Dictionary, color: String, texture: Texture2D) -> void:
	scene_id = p_id
	ground_y = int(scene_def.get("ground_y", 139))
	walk_bounds = scene_def.get("walk_bounds", {"left": 0, "right": 320})
	obstacles = scene_def.get("obstacles", [])
	var st: Dictionary = scene_def.get("stage", {})
	stage_size = Vector2i(int(st.get("width", 320)), int(st.get("height", 180)))

	backdrop = ColorRect.new()
	backdrop.name = "Backdrop"
	backdrop.color = Color.from_string(color, Color("#000000"))
	backdrop.position = Vector2(-4096, -4096)
	backdrop.size = Vector2(4096 * 2 + stage_size.x, 4096 * 2 + stage_size.y)
	backdrop.z_index = -100
	backdrop.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(backdrop)

	if texture != null:
		scene_sprite = Sprite2D.new()
		scene_sprite.name = "SceneImage"
		scene_sprite.centered = false
		scene_sprite.texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
		scene_sprite.texture = texture
		scene_sprite.position = Vector2.ZERO
		scene_sprite.z_index = -90
		add_child(scene_sprite)


## 活动边界 + 阻挡障碍物校验；返回问题列表（空 = 通过）。
func check_actor(actor_id: String, rect: Rect2) -> Array:
	var problems: Array = []
	if rect.position.x < float(walk_bounds.get("left", 0)):
		problems.append("actor %s 左界 %.0f < walk_bounds.left %d" % [actor_id, rect.position.x, int(walk_bounds.get("left", 0))])
	if rect.position.x + rect.size.x > float(walk_bounds.get("right", 320)):
		problems.append("actor %s 右界 %.0f > walk_bounds.right %d"
			% [actor_id, rect.position.x + rect.size.x, int(walk_bounds.get("right", 320))])
	for ob in obstacles:
		if not bool(ob.get("blocking", false)):
			continue
		var r: Array = ob.get("rect", [0, 0, 0, 0])
		var obox := Rect2(float(r[0]), float(r[1]), float(r[2]) - float(r[0]), float(r[3]) - float(r[1]))
		if obox.intersects(rect):
			problems.append("actor %s 与阻挡障碍 %s 相交 %s" % [actor_id, str(ob.get("id", "")), str(obox)])
	return problems
