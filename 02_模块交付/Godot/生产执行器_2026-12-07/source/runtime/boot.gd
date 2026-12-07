extends Node3D

## Godot 侧执行器入口。
##
## 职责：读任务 → 校验 → 载场景 → 绑定节点 → 按帧求值 → 抓帧写 PNG → 出日志/清单/摘要。
## 全部通过命令行驱动，不依赖编辑器、不依赖人工点击。
##
## 退出码：0 成功 / 2 参数错误 / 3 任务读不了 / 4 任务校验失败 / 5 运行期失败 / 6 输出失败

const TaskSpec := preload("res://runtime/task_spec.gd")
const FrameState := preload("res://runtime/frame_state.gd")
const SceneInspector := preload("res://runtime/scene_inspector.gd")
const RenderWriter := preload("res://runtime/render_writer.gd")
const RuntimeLog := preload("res://runtime/runtime_log.gd")

const EXIT_OK := 0
const EXIT_USAGE := 2
const EXIT_TASK_READ := 3
const EXIT_TASK_INVALID := 4
const EXIT_RUNTIME := 5
const EXIT_OUTPUT := 6

var _log: RuntimeLog = null
var _opts: Dictionary = {}
var _plan: Dictionary = {}
var _state: FrameState = null
var _stage: Node3D = null
var _finished := false
var _summary_written := false
var _warnings: Array = []
var _started_at := ""


func _ready() -> void:
	_started_at = Time.get_datetime_string_from_system(true) + "Z"
	var parsed := _parse_args(OS.get_cmdline_user_args())
	if not bool(parsed.get("ok", false)):
		printerr("ARG_ERROR " + str(parsed.get("message", "")))
		printerr("USAGE: godot --path <project> --scene res://runtime/boot.tscn -- --task <abs.json> --out <abs dir> [--mode render|inspect] [--trace] [--engine-tag <tag>]")
		get_tree().quit(EXIT_USAGE)
		return
	_opts = parsed["opts"]

	_log = RuntimeLog.new()
	if not _log.open(str(_opts["out"])):
		printerr("OUTPUT_ERROR 无法创建输出目录: " + str(_opts["out"]))
		get_tree().quit(EXIT_OUTPUT)
		return

	_log.info("runtime.start", {
		"mode": _opts["mode"],
		"task": _opts["task"],
		"godot": Engine.get_version_info()["string"],
		"display_driver": DisplayServer.get_name(),
		"adapter": RenderingServer.get_video_adapter_name(),
		"os": OS.get_name(),
	})

	if str(_opts["mode"]) == "render" and DisplayServer.get_name() == "headless":
		_fail(EXIT_RUNTIME, "HEADLESS_CANNOT_RENDER", "headless 模式没有渲染设备，无法输出 PNG；渲染请使用窗口模式（不传 --headless）")
		return

	# ---- 读取任务 ----
	var task_path: String = str(_opts["task"])
	if not FileAccess.file_exists(task_path):
		_fail(EXIT_TASK_READ, "TASK_NOT_FOUND", "任务文件不存在: " + task_path)
		return
	var raw := FileAccess.get_file_as_string(task_path)
	var json := JSON.new()
	var parse_error := json.parse(raw)
	if parse_error != OK:
		_fail(EXIT_TASK_READ, "TASK_JSON", "任务 JSON 解析失败（第 %d 行）: %s" % [
			json.get_error_line(), json.get_error_message(),
		])
		return

	# ---- 校验任务 ----
	var spec := TaskSpec.parse(json.data)
	if not bool(spec["ok"]):
		for e in spec["errors"]:
			_log.error(str(e["code"]), str(e["message"]), {"path": str(e["path"])})
		_write_summary(false, {"validation_errors": spec["errors"]})
		_quit(EXIT_TASK_INVALID)
		return
	_plan = spec["plan"]
	_warnings = spec["warnings"]
	for w in _warnings:
		_log.warn(str(w["message"]), {"code": str(w["code"]), "path": str(w["path"])})

	_log.info("plan.accepted", {
		"label": _plan["label"],
		"scene": _plan["scene"],
		"width": _plan["render"]["width"],
		"height": _plan["render"]["height"],
		"fps": _plan["render"]["fps"],
		"frames": int(_plan["render"]["frame_end"]) - int(_plan["render"]["frame_start"]) + 1,
		"ops": (_plan["ops"] as Array).size(),
	})
	_write_json(str(_opts["out"]).path_join("task.used.json"), _plan)

	# ---- 设定渲染尺寸 ----
	var want := Vector2i(int(_plan["render"]["width"]), int(_plan["render"]["height"]))
	if str(_opts["mode"]) == "render":
		var win := get_window()
		win.size = want
		await get_tree().process_frame
		await get_tree().process_frame
		var got := Vector2i(get_viewport().get_visible_rect().size)
		if got != want:
			_fail(EXIT_RUNTIME, "VIEWPORT_SIZE", "视口尺寸与任务不一致: want=%s got=%s" % [str(want), str(got)])
			return
		_log.info("viewport.ready", {"size": [got.x, got.y], "window": [win.size.x, win.size.y]})

	# ---- 载入场景 ----
	var packed := load(str(_plan["scene"])) as PackedScene
	if packed == null:
		_fail(EXIT_RUNTIME, "SCENE_LOAD", "无法把资源当作 PackedScene 加载: " + str(_plan["scene"]))
		return
	_stage = packed.instantiate() as Node3D
	if _stage == null:
		_fail(EXIT_RUNTIME, "SCENE_ROOT", "场景根节点不是 Node3D，无法执行 3D 指令: " + str(_plan["scene"]))
		return
	_stage.name = "Stage"
	add_child(_stage)
	await get_tree().process_frame

	# ---- 绑定节点 ----
	_state = FrameState.new()
	var bind_errors := _state.bind(_stage, _plan)
	if not bind_errors.is_empty():
		for e in bind_errors:
			_log.error(str(e["code"]), str(e["message"]), {"path": str(e["path"])})
		_write_summary(false, {"bind_errors": bind_errors})
		_quit(EXIT_TASK_INVALID)
		return

	# ---- inspect_scene 快照 ----
	var inspector_errors := _write_inspect_ops()

	# ---- inspect 模式 ----
	if str(_opts["mode"]) == "inspect":
		if not inspector_errors.is_empty():
			_write_summary(false, {"inspect_errors": inspector_errors})
			_quit(EXIT_OUTPUT)
			return
		var frame := int(_plan["render"]["frame_start"])
		_state.apply(frame)
		var snapshot := SceneInspector.collect(_stage, str(_plan["scene"]), frame)
		_write_json(str(_opts["out"]).path_join("scene.json"), snapshot)
		_log.info("inspect.done", {"nodes": snapshot["node_count"], "frame": frame})
		_write_summary(true, {
			"scene_json": "scene.json",
			"node_count": snapshot["node_count"],
		})
		_quit(EXIT_OK)
		return

	# ---- 渲染 ----
	await _render_all(inspector_errors)


func _render_all(inspect_errors: Array) -> void:
	var render: Dictionary = _plan["render"]
	var writer := RenderWriter.new(str(_opts["out"]), str(render["prefix"]))
	var prep := writer.prepare()
	if not bool(prep.get("ok", false)):
		_fail(EXIT_OUTPUT, str(prep["code"]), str(prep["message"]))
		return

	var total: int = int(render["frame_end"]) - int(render["frame_start"]) + 1
	var trace_file: FileAccess = null
	if bool(_opts["trace"]):
		trace_file = FileAccess.open(str(_opts["out"]).path_join("state_trace.jsonl"), FileAccess.WRITE)

	_log.info("render.begin", {"total": total, "fps": render["fps"], "trace": bool(_opts["trace"])})
	var started := Time.get_ticks_msec()

	for i in total:
		var frame: int = int(render["frame_start"]) + i
		var row := _state.apply(frame)
		if trace_file != null:
			trace_file.store_line(JSON.stringify(row))

		RenderingServer.force_draw(true)
		await RenderingServer.frame_post_draw

		var texture := get_viewport().get_texture()
		if texture == null:
			_fail(EXIT_OUTPUT, "CAPTURE_TEXTURE", "第 %d 帧拿不到视口纹理" % frame, {"partial": writer.manifest()})
			return
		var image := texture.get_image()
		if image == null:
			_fail(EXIT_OUTPUT, "CAPTURE_IMAGE", "第 %d 帧视口纹理转 Image 失败" % frame, {"partial": writer.manifest()})
			return

		var result := writer.write(frame, image)
		if not bool(result.get("ok", false)):
			_fail(EXIT_OUTPUT, str(result["code"]), str(result["message"]), {"partial": writer.manifest()})
			return
		_log.progress(i + 1, total, frame, int(result["bytes"]))

	if trace_file != null:
		trace_file.flush()
		trace_file.close()

	var elapsed := Time.get_ticks_msec() - started
	var manifest := writer.manifest()
	_write_json(str(_opts["out"]).path_join("manifest.json"), manifest)
	_log.info("render.done", {
		"frames": manifest["count"],
		"elapsed_ms": elapsed,
		"fps_effective": snappedf(float(manifest["count"]) * 1000.0 / maxf(1.0, float(elapsed)), 0.01),
	})
	_write_summary(true, {
		"manifest": "manifest.json",
		"frames_written": manifest["count"],
		"elapsed_ms": elapsed,
		"resolution": [manifest["width"], manifest["height"]],
		"fps": render["fps"],
		"frame_start": render["frame_start"],
		"frame_end": render["frame_end"],
		"inspect_errors": inspect_errors,
	})
	_quit(EXIT_OK)


func _write_inspect_ops() -> Array:
	var errors: Array = []
	for op in _plan["ops"]:
		if str(op["op"]) != "inspect_scene":
			continue
		var frame := int(op["frame"])
		_state.apply(frame)
		var snapshot := SceneInspector.collect(_stage, str(_plan["scene"]), frame)
		var target := str(_opts["out"]).path_join(str(op["file"]))
		if not _write_json(target, snapshot):
			errors.append({"code": "INSPECT_WRITE", "message": "写场景快照失败: " + target})
		else:
			_log.info("inspect.snapshot", {"file": str(op["file"]), "frame": frame, "nodes": snapshot["node_count"]})
	return errors


func _parse_args(args: PackedStringArray) -> Dictionary:
	var opts := {"task": "", "out": "", "mode": "render", "trace": false, "engine_tag": ""}
	var i := 0
	while i < args.size():
		var arg := args[i]
		match arg:
			"--task":
				if i + 1 >= args.size():
					return {"ok": false, "message": "--task 缺少值"}
				opts["task"] = args[i + 1]
				i += 2
			"--out":
				if i + 1 >= args.size():
					return {"ok": false, "message": "--out 缺少值"}
				opts["out"] = args[i + 1]
				i += 2
			"--mode":
				if i + 1 >= args.size():
					return {"ok": false, "message": "--mode 缺少值"}
				opts["mode"] = args[i + 1]
				i += 2
			"--engine-tag":
				if i + 1 >= args.size():
					return {"ok": false, "message": "--engine-tag 缺少值"}
				opts["engine_tag"] = args[i + 1]
				i += 2
			"--trace":
				opts["trace"] = true
				i += 1
			_:
				return {"ok": false, "message": "未知参数: " + arg}

	if str(opts["task"]).is_empty():
		return {"ok": false, "message": "必须提供 --task"}
	if str(opts["out"]).is_empty():
		return {"ok": false, "message": "必须提供 --out"}
	if not ["render", "inspect"].has(str(opts["mode"])):
		return {"ok": false, "message": "--mode 只能是 render 或 inspect"}
	return {"ok": true, "opts": opts}


func _fail(exit_code: int, code: String, message: String, extra: Dictionary = {}) -> void:
	if _log != null:
		_log.error(code, message)
	var payload := {"error": {"code": code, "message": message}}
	for key in extra:
		payload[key] = extra[key]
	_write_summary(false, payload)
	_quit(exit_code)


func _write_summary(ok: bool, extra: Dictionary) -> void:
	if _summary_written:
		return
	_summary_written = true
	var summary := {
		"ok": ok,
		"mode": str(_opts.get("mode", "")),
		"label": str(_plan.get("label", "")),
		"scene": str(_plan.get("scene", "")),
		"task_path": str(_opts.get("task", "")),
		"engine_tag": str(_opts.get("engine_tag", "")),
		"render": _plan.get("render", {}),
		"runtime": {
			"godot": Engine.get_version_info()["string"],
			"display_driver": DisplayServer.get_name(),
			"adapter": RenderingServer.get_video_adapter_name(),
			"os": OS.get_name(),
			"started_at": _started_at,
			"elapsed_ms": _log.elapsed_ms() if _log != null else 0,
		},
		"warnings": _warnings,
		"errors": _log.errors if _log != null else [],
	}
	for key in extra:
		summary[key] = extra[key]
	_write_json(str(_opts["out"]).path_join("summary.json"), summary)
	print("RUNTIME_SUMMARY " + JSON.stringify(summary))


func _write_json(path: String, data: Variant) -> bool:
	var file := FileAccess.open(path, FileAccess.WRITE)
	if file == null:
		printerr("WRITE_FAILED " + path)
		return false
	file.store_string(JSON.stringify(data, "  "))
	file.flush()
	file.close()
	return true


func _quit(code: int) -> void:
	if _finished:
		return
	_finished = true
	if _log != null:
		_log.close()
	get_tree().quit(code)
