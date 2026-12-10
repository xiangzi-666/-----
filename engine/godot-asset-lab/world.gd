extends Node2D

func block(x: int, y: int, w: int, h: int, shade: String) -> void:
	draw_rect(Rect2(x, y, w, h), Color(shade))

func _draw() -> void:
	block(0, 0, 560, 180, "131b38")
	block(0, 76, 560, 63, "192442")
	block(0, 101, 560, 38, "202e46")
	for i in range(43):
		var x := (i * 137 + 18) % 552
		var y := 8 + (i * i * 29 + i * 7) % 76
		block(x, y, 2 if i % 6 == 0 else 1, 1, "adb6cc" if i % 6 == 0 else "596785")
	block(87, 26, 16, 16, "d7d9cc")
	block(91, 22, 8, 24, "d7d9cc")
	block(99, 24, 7, 11, "131b38")
	for x in range(3, 555, 31):
		var height := 14 + (x * 13 % 26)
		block(x + 8, 138 - height, 3, height, "29394a")
		for tier in range(4):
			block(x + tier * 2, 124 - height + tier * 8, 19 - tier * 4, 8, "29394a")
	block(0, 139, 560, 41, "252538")
	block(0, 139, 560, 3, "58617a")
	block(0, 151, 560, 3, "323348")
	for x in range(7, 552, 13):
		block(x, 144 + x % 25, 4 + x % 7, 1, "3a3a50")
	# Station wall, stepped roof, and lit window.
	block(339, 100, 83, 39, "424a60")
	block(332, 97, 97, 5, "20253b")
	block(336, 93, 89, 4, "313c55")
	block(347, 88, 67, 5, "424a60")
	block(369, 78, 22, 10, "313c55")
	block(345, 111, 24, 16, "22273a")
	block(347, 113, 20, 12, "e5ad74")
	block(356, 112, 2, 14, "424a60")
	block(391, 108, 18, 31, "22273a")
	block(394, 111, 12, 28, "30374e")
	block(402, 124, 2, 2, "e5ad74")
