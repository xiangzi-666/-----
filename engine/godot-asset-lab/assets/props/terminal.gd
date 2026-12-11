extends "res://beacon.gd"

func _draw() -> void:
	draw_rect(Rect2(-10, -3, 22, 3), Color("272638"))
	draw_rect(Rect2(-4, -23, 13, 20), Color("605b81"))
	draw_rect(Rect2(-8, -31, 21, 13), Color("8977a3"))
	draw_rect(Rect2(-6, -29, 17, 9), Color("302847"))
	draw_rect(Rect2(-8, -17, 5, 4), Color("baacc7"))
	if active:
		draw_rect(Rect2(-4, -27, 13, 5), lamp_color)
		var width := 2 + (pulse / 4) % 9
		draw_rect(Rect2(-3, -25, width, 1), Color("302847"))
		draw_rect(Rect2(0, -36, 5, 2), lamp_color)
