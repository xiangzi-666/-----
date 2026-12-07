# -*- coding: utf-8 -*-
"""规范化中间模型（Show）。

两端（DSL / DirectorPlan+binding）都把输入降级成同一个 Show，
再由 resolver + emitter 统一产出 production-ir/1。
这样"接触解算、轨道、同步点"只有一份实现，两条入口不可能产出两套语义。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

Point = Tuple[int, int]


@dataclass
class Instance:
    """场景里的一个实例（角色或道具）。"""

    id: str
    kind: str                      # "actor" | "prop"
    asset: Any                     # ResolvedAsset
    position: Point
    facing: str
    initial_action: Optional[str] = None      # actor
    initial_state: Optional[str] = None       # prop（描述符 states[].id）
    source_ref: Optional[str] = None          # DSL/plan 中的原始字面量，用于报错定位

    @property
    def descriptor(self) -> Dict[str, Any]:
        return self.asset.descriptor


@dataclass
class Obstacle:
    id: str
    rect: List[int]
    blocking: bool


@dataclass
class Scene:
    id: str
    name: str
    asset: Any
    ground_y: int
    stage: Tuple[int, int]
    walk_bounds: Dict[str, int]
    obstacles: List[Obstacle]
    backdrop: str
    actors: List[Instance] = field(default_factory=list)
    props: List[Instance] = field(default_factory=list)
    source_ref: Optional[str] = None

    def instance(self, instance_id: str) -> Optional[Instance]:
        for inst in self.actors + self.props:
            if inst.id == instance_id:
                return inst
        return None

    def instances(self) -> List[Instance]:
        return list(self.actors) + list(self.props)


@dataclass
class CameraCue:
    id: str
    start: int
    duration: int
    mode: str
    position: Optional[Point] = None
    pfrom: Optional[Point] = None
    pto: Optional[Point] = None
    target: Optional[str] = None
    offset: Optional[Point] = None
    clamp: Optional[Dict[str, List[int]]] = None
    zoom: float = 1
    source_ref: Optional[str] = None

    @property
    def end(self) -> int:
        return self.start + self.duration


@dataclass
class Event:
    """一条已在 DSL/plan 层表达为结构化字段的事件（未解算）。"""

    id: str
    kind: str                      # "move" | "interact" | "set_state"
    subject: str
    start: int                     # when 解析后的起始帧（原始值见 raw_start）
    duration: int
    index: int                     # 文档内顺序，用于同帧"后者生效"
    raw_start: int = 0
    source_ref: str = ""           # 回指源文档节点，如 dsl:timeline[0].events[1]
    when_after: List[str] = field(default_factory=list)
    when_state: Optional[Dict[str, Any]] = None
    # move
    to: Optional[Point] = None
    facing: Optional[str] = None
    # interact
    target: Optional[str] = None
    point: Optional[str] = None
    itype: Optional[str] = None
    pose: Optional[str] = None
    # set_state
    state: Optional[Dict[str, Any]] = None
    # ---- 解算结果 ----
    from_pt: Optional[Point] = None
    action_id: Optional[str] = None
    contact: Optional[int] = None
    stand_x: Optional[int] = None
    point_world: Optional[Point] = None
    contact_point: Optional[Point] = None
    resolved_note: Optional[str] = None

    @property
    def end(self) -> int:
        return self.start + self.duration


@dataclass
class Shot:
    id: str
    scene_id: str
    start: int
    end: int
    intent: Optional[str] = None
    cues: List[CameraCue] = field(default_factory=list)
    events: List[Event] = field(default_factory=list)

    @property
    def duration(self) -> int:
        return self.end - self.start


@dataclass
class Show:
    project_id: str
    title: str
    fps: int
    width: int
    height: int
    frame_count: int
    source_kind: str
    source_path: str
    source_sha256: str
    scenes: List[Scene] = field(default_factory=list)
    shots: List[Shot] = field(default_factory=list)
    # 附加审计信息（不进 IR 的必填字段，但会写进报告的 warnings/notes）
    binding_path: Optional[str] = None
    binding_sha256: Optional[str] = None
    notes: Dict[str, Any] = field(default_factory=dict)

    def scene(self, scene_id: str) -> Optional[Scene]:
        for sc in self.scenes:
            if sc.id == scene_id:
                return sc
        return None


@dataclass
class SubjectState:
    """跨镜头连续的角色/道具状态（DSL §6.0：同一场景的世界在镜头之间延续）。"""

    x: int
    facing: str
    action: Optional[str] = None
    state: Optional[str] = None

    def copy(self) -> "SubjectState":
        return SubjectState(x=self.x, facing=self.facing, action=self.action, state=self.state)
