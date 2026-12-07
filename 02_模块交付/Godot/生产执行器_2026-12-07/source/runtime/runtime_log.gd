extends RefCounted

## 结构化日志：runtime.log 全量、errors.log 仅问题、stdout 打机器可读标记。
## 所有时间戳使用 UTC，便于跨机器对账。

var dir: String = ""
var errors: Array = []

var _log: FileAccess = null
var _err: FileAccess = null
var _started_ms: int = 0
var _last_progress_pct: int = -1


func open(out_dir: String) -> bool:
	dir = out_dir
	var mk := DirAccess.make_dir_recursive_absolute(out_dir)
	if mk != OK and mk != ERR_ALREADY_EXISTS:
		printerr("RUNTIME_LOG_MKDIR_FAILED %s err=%d" % [out_dir, mk])
		return false
	_log = FileAccess.open(out_dir.path_join("runtime.log"), FileAccess.WRITE)
	_err = FileAccess.open(out_dir.path_join("errors.log"), FileAccess.WRITE)
	_started_ms = Time.get_ticks_msec()
	if _log == null or _err == null:
		printerr("RUNTIME_LOG_OPEN_FAILED %s" % out_dir)
		return false
	return true


func info(msg: String, fields: Dictionary = {}) -> void:
	_write("INFO", msg, fields)


func warn(msg: String, fields: Dictionary = {}) -> void:
	_write("WARN", msg, fields)


func error(code: String, msg: String, fields: Dictionary = {}) -> void:
	var entry := {"code": code, "message": msg, "fields": fields}
	errors.append(entry)
	_write("ERROR", msg, fields, code)
	push_error("[%s] %s" % [code, msg])


## 进度写进日志文件，同时向 stdout 输出一行机器可读的 RUNTIME_PROGRESS。
func progress(done: int, total: int, frame: int, png_bytes: int) -> void:
	var pct := 100 if total <= 0 else int(floor(float(done) * 100.0 / float(total)))
	var step := 100 if total <= 20 else 5
	var is_edge := done == 1 or done == total
	if not is_edge and pct < _last_progress_pct + step:
		return
	_last_progress_pct = pct
	var payload := {
		"frame": frame,
		"done": done,
		"total": total,
		"pct": pct,
		"png_bytes": png_bytes,
	}
	_write("PROGRESS", "frame %d/%d" % [done, total], payload)
	print("RUNTIME_PROGRESS " + JSON.stringify(payload))


func elapsed_ms() -> int:
	return Time.get_ticks_msec() - _started_ms


func close() -> void:
	if _log != null:
		_log.flush()
		_log.close()
		_log = null
	if _err != null:
		_err.flush()
		_err.close()
		_err = null


func _write(level: String, msg: String, fields: Dictionary, code: String = "") -> void:
	var parts: Array[String] = []
	for key in fields:
		parts.append("%s=%s" % [key, _format_value(fields[key])])
	var tail := "" if parts.is_empty() else " " + " ".join(parts)
	var line := "%s %-8s %s%s" % [
		Time.get_datetime_string_from_system(true) + "Z", level, msg, tail,
	]
	if _log != null:
		_log.store_line(line)
	if _err != null and level == "ERROR":
		_err.store_line(line)
	if level == "ERROR":
		var tag := "RUNTIME_ERROR" if code.is_empty() else "RUNTIME_ERROR " + code
		print("%s %s%s" % [tag, msg, tail])
	elif level == "WARN":
		print("RUNTIME_WARN %s%s" % [msg, tail])


func _format_value(value: Variant) -> String:
	if value is String:
		return value if not value.contains(" ") else "\"" + value + "\""
	if value is Array or value is Dictionary:
		return JSON.stringify(value)
	return str(value)
