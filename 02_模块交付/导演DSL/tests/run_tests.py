#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AI 导演 DSL v0.1 测试运行器。

约定:
    - examples/*.json      → 必须通过校验（有效示例）
    - tests/valid/*.json   → 必须通过校验
    - tests/invalid/*.json → 必须校验失败

用法:
    python tests/run_tests.py
退出码: 0 = 全部通过；1 = 存在失败。
"""

import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VALIDATOR = os.path.join(ROOT, "validator", "validate.py")
PY = sys.executable


def run_validator(path):
    proc = subprocess.run(
        [PY, VALIDATOR, path],
        capture_output=True,
        text=True,
    )
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def collect(directory):
    if not os.path.isdir(directory):
        return []
    return sorted(
        os.path.join(directory, name)
        for name in os.listdir(directory)
        if name.endswith(".json")
    )


def rel(path):
    return os.path.relpath(path, ROOT)


def main():
    valid = collect(os.path.join(ROOT, "examples")) + collect(os.path.join(ROOT, "tests", "valid"))
    invalid = collect(os.path.join(ROOT, "tests", "invalid"))
    failures = []

    for path in valid:
        code, out = run_validator(path)
        if code != 0:
            failures.append((path, "预期通过但失败"))
            print("FAIL  valid  %s" % rel(path))
            print(out)
        else:
            print("PASS  valid  %s" % rel(path))

    for path in invalid:
        code, out = run_validator(path)
        if code == 0:
            failures.append((path, "预期失败但通过"))
            print("FAIL  invalid %s" % rel(path))
        else:
            print("PASS  invalid %s" % rel(path))

    total = len(valid) + len(invalid)
    passed = total - len(failures)
    print("\n%d/%d 用例通过" % (passed, total))
    if failures:
        print("失败清单:")
        for path, why in failures:
            print("  - %s (%s)" % (rel(path), why))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
