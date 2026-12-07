# -*- coding: utf-8 -*-
"""轨道（track）构造：通道、关键帧、插值。

production-ir/1 的语义：
    - `interp` 描述"从本 key 到下一个 key"的插值方式；
    - 离散通道（action/facing/state.*）一律 step；
    - motion.x 的移动段 linear、段尾 hold；
    - 通道最后一个 key 必须是 hold/step（不能是 linear，否则末段没有落点）。

优先级：显式 key（来自事件）> 派生 key（动作收尾 idle 等）。同一优先级内后写覆盖先写，
对应 DSL §3.4"同帧瞬时事件按数组顺序、后者生效"。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

DISCRETE_CHANNELS = ("action", "facing")


class Channel:
    def __init__(self, name: str):
        self.name = name
        # frame -> [value, interp, explicit]
        self._keys: Dict[int, List[Any]] = {}

    def put(self, frame: int, value: Any, interp: str, explicit: bool = True) -> None:
        cur = self._keys.get(frame)
        if cur is not None:
            if cur[2] and not explicit:
                return                      # 显式 key 不被派生 key 覆盖
            if not cur[2] and explicit:
                self._keys[frame] = [value, interp, True]
                return
            # 同优先级：后写覆盖
            self._keys[frame] = [value, interp, explicit]
            return
        self._keys[frame] = [value, interp, explicit]

    def has_frame(self, frame: int) -> bool:
        return frame in self._keys

    def value_at_or_before(self, frame: int) -> Optional[Any]:
        best = None
        for f in sorted(self._keys):
            if f <= frame:
                best = self._keys[f][0]
            else:
                break
        return best

    def is_empty(self) -> bool:
        return not self._keys

    def to_dict(self) -> Dict[str, Any]:
        frames = sorted(self._keys)
        keys: List[Dict[str, Any]] = []
        for i, f in enumerate(frames):
            value, interp, _ = self._keys[f]
            out_interp = interp
            if i == len(frames) - 1 and out_interp == "linear":
                # 末段没有下一个 key 可插值，回落到 hold（契要求终止 key 为 hold/step）
                out_interp = "hold"
            item: Dict[str, Any] = {"frame": f, "value": value, "interp": out_interp}
            keys.append(item)
        return {"channel": self.name, "keys": keys}


class Track:
    def __init__(self, subject: str, kind: str):
        self.subject = subject
        self.kind = kind
        self._channels: Dict[str, Channel] = {}

    def channel(self, name: str) -> Channel:
        ch = self._channels.get(name)
        if ch is None:
            ch = Channel(name)
            self._channels[name] = ch
        return ch

    def has_channel(self, name: str) -> bool:
        return name in self._channels

    def to_dict(self) -> Dict[str, Any]:
        order = ("motion.x", "motion.y", "action", "facing")
        names = [n for n in order if n in self._channels]
        names += sorted(n for n in self._channels if n not in order)
        channels = [self._channels[n].to_dict() for n in names if not self._channels[n].is_empty()]
        return {"subject": self.subject, "kind": self.kind, "channels": channels}
