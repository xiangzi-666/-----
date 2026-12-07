"""Template registry.

Templates are OUR OWN parametric build scripts drawn with the upstream engine
(Pixel Art Studio's pixelstudio.py). They are clearly labelled
`art_origin = "self_implemented_template"` in every response — the upstream project
ships no generator API, it ships a drawing engine + a cleanup/analysis pipeline.
"""
from __future__ import annotations

from typing import Any, Callable

from . import character, prop, scene

TemplateFn = Callable[[dict[str, Any], Any, str, dict[str, Any]], dict[str, Any]]

TEMPLATES: dict[str, TemplateFn] = {
    "character": character.build,
    "scene": scene.build,
    "prop": prop.build,
}

TEMPLATE_DOCS: dict[str, dict[str, Any]] = {
    "character": character.DOC,
    "scene": scene.DOC,
    "prop": prop.DOC,
}


def get(name: str) -> TemplateFn:
    from ..errors import BadRequest

    if name not in TEMPLATES:
        raise BadRequest(f"未知模板 {name!r}，可选：{sorted(TEMPLATES)}", "UNKNOWN_TEMPLATE")
    return TEMPLATES[name]
