extends RefCounted

## PNG 序列写出 + 每帧指纹（文件 SHA256 / 像素 SHA256）。
## 像素指纹是确定性验收的判据：同一输入两次执行必须逐帧一致。

var out_dir: String
var prefix: String
var frames: Array = []
var pixel_format: String = ""
var width: int = 0
var height: int = 0

var _frames_dir: String


func _init(target_dir: String, naming_prefix: String) -> void:
	out_dir = target_dir
	prefix = naming_prefix
	_frames_dir = target_dir.path_join("frames")


func prepare() -> Dictionary:
	var err := DirAccess.make_dir_recursive_absolute(_frames_dir)
	if err != OK and err != ERR_ALREADY_EXISTS:
		return {
			"ok": false,
			"code": "OUTPUT_DIR",
			"message": "无法创建帧目录: %s (err=%d)" % [_frames_dir, err],
		}
	return {"ok": true}


func file_name(frame: int) -> String:
	return "%s%05d.png" % [prefix, frame]


func write(frame: int, image: Image) -> Dictionary:
	width = image.get_width()
	height = image.get_height()
	pixel_format = "RGBA8"
	if image.get_format() != Image.FORMAT_RGBA8:
		image.convert(Image.FORMAT_RGBA8)
		pixel_format = "RGBA8(converted)"

	var name := file_name(frame)
	var path := _frames_dir.path_join(name)
	var err := image.save_png(path)
	if err != OK:
		return {
			"ok": false,
			"code": "PNG_WRITE",
			"message": "第 %d 帧写 PNG 失败: %s (err=%d)" % [frame, path, err],
		}

	var file := FileAccess.open(path, FileAccess.READ)
	if file == null:
		return {
			"ok": false,
			"code": "PNG_READBACK",
			"message": "第 %d 帧回读失败: %s" % [frame, path],
		}
	var bytes := file.get_buffer(file.get_length())
	file.close()

	var record := {
		"index": frame,
		"file": "frames/" + name,
		"bytes": bytes.size(),
		"sha256": _sha256(bytes),
		"pixel_sha256": _sha256(image.get_data()),
		"width": width,
		"height": height,
	}
	frames.append(record)
	return {"ok": true, "bytes": bytes.size(), "record": record}


func manifest() -> Dictionary:
	return {
		"width": width,
		"height": height,
		"pixel_format": pixel_format,
		"count": frames.size(),
		"frames": frames,
	}


static func _sha256(data: PackedByteArray) -> String:
	var ctx := HashingContext.new()
	ctx.start(HashingContext.HASH_SHA256)
	ctx.update(data)
	return ctx.finish().hex_encode()
