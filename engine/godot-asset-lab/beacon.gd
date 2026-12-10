extends Node2D

@export var stand_offset_x := -22
var active := false
var pulse := 0
var lamp_color := Color("ffbf73")

func set_signal(on: bool, frame: int, shade: Color) -> void:
	active = on
	pulse = frame
	lamp_color = shade
	queue_redraw()

func _draw() -> void:
	draw_rect(Rect2(-9, -4, 18, 4), Color("272638"))
	draw_rect(Rect2(-4, -25, 8, 21), Color("4e506a"))
	draw_rect(Rect2(-9, -29, 18, 8), Color("242a40"))
	draw_rect(Rect2(-7, -28, 14, 6), lamp_color if active else Color("5e4e62"))
	draw_rect(Rect2(-8, -18, 5, 4), Color("a8a6ad"))
	if active:
		var gap := 3 + (pulse / 4) % 4
		draw_rect(Rect2(-1, -31 - gap, 2, 3), lamp_color)
		draw_rect(Rect2(-9 - gap, -26, 3, 1), lamp_color)
		draw_rect(Rect2(7 + gap, -26, 3, 1), lamp_color)
