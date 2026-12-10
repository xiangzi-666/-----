extends "res://actor.gd"

func _draw() -> void:
	var lift := body_lift()
	draw_legs()
	block(-10, -16 + lift, 15, 11, "a45156")
	block(-12, -14 + lift, 4, 8, "6d354e")
	block(-7, -26 + lift, 12, 10, "e9b583")
	block(-10, -23 + lift, 19, 3, "752b45")
	block(-7, -29 + lift, 13, 5, "cf695a")
	block(-4, -31 + lift, 7, 2, "ffd28e")
	block(2, -21 + lift, 3, 2, "3b2b41")
	block(-9, -17 + lift, 13, 2, "c47951")
	draw_arm(lift, "ffd28e", "e9b583", "ce7d66")
