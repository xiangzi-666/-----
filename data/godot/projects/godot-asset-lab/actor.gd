extends Node2D

var pose := "idle"
var pose_frame := 0
var walk_clip: Dictionary

func set_pose(next_pose: String, frame: int) -> void:
	pose = next_pose
	pose_frame = frame
	queue_redraw()

func block(x: int, y: int, w: int, h: int, shade: String) -> void:
	draw_rect(Rect2(x, y, w, h), Color(shade))

func body_lift() -> int:
	if pose == "walk":
		return int(walk_key().lift)
	return -1 if pose == "idle" and pose_frame % 40 >= 35 else 0

func walk_key() -> Dictionary:
	var key := floori(float(pose_frame) / int(walk_clip.holdFrames))
	var keys: Array = walk_clip["keys"]
	return keys[key % keys.size()]

func draw_legs() -> void:
	var stride := int(walk_key().stride) if pose == "walk" else 0
	block(-9, -1, 18, 2, "1b1b31")
	block(-6 - stride, -5, 4, 5, "212138")
	block(2 + stride, -5, 4, 5, "354157")

func draw_arm(lift: int, hand: String, sleeve: String, cuff: String) -> void:
	if pose == "interact":
		var reach := mini(9, pose_frame / 3)
		block(3, -13, 6 + reach, 4, sleeve)
		block(7 + reach, -14, 3, 5, hand)
	else:
		block(4, -14 + lift, 4, 7, cuff)

func _draw() -> void:
	var lift := body_lift()
	draw_legs()
	block(-7, -16 + lift, 13, 11, "3d92a0")
	block(-9, -14 + lift, 4, 8, "225d73")
	block(-6, -26 + lift, 13, 10, "b1dbce")
	block(-4, -28 + lift, 9, 2, "d1eee1")
	block(0, -23 + lift, 8, 5, "22394d")
	block(5, -22 + lift, 2, 2, "ffe0a0")
	block(-4, -17 + lift, 11, 2, "e5ad74")
	draw_arm(lift, "e5ad74", "b1dbce", "8ec3b7")
