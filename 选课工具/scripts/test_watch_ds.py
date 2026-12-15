#!/usr/bin/env python3
"""
watch_ds.py 测试套件

  python scripts/test_watch_ds.py            # 全部测试
  python scripts/test_watch_ds.py --fast     # 跳过会弹窗的场景测试

分四部分：
  A. 纯逻辑单测（周次解析、冲突判定、配套筛选）
  B. 登录重试逻辑单测（假客户端，验证「最多 4 次」）
  C. 安全审计（确认脚本不会调用任何选课/退课接口）
  D. 场景联调（真实弹窗，验证两条时序要求）
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import textwrap
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import watch_ds as w  # noqa: E402

PASS, FAIL = [], []


def check(name: str, cond: bool, detail: str = "") -> None:
    (PASS if cond else FAIL).append(name)
    mark = "✅" if cond else "❌"
    print(f"  {mark} {name}" + (f"  —— {detail}" if detail and not cond else ""))


def section(title: str) -> None:
    print(f"\n=== {title} ===")


# ── A. 纯逻辑 ────────────────────────────────────────────────
def course(weekday, start, dur, weeks, name="X", teachers=("T",), code="304045030",
           seq="01", capacity=80, remaining=5):
    return {
        "course_code": code, "seq_code": seq, "name": name,
        "teachers": list(teachers), "capacity": capacity, "remaining": remaining,
        "week_desc": weeks,
        "time_slots": [{"weekday": weekday, "start_period": start, "duration": dur}],
    }


def test_pure() -> None:
    section("A. 纯逻辑单测")

    check("parse_weeks('1-16周')", w.parse_weeks("1-16周") == set(range(1, 17)))
    check("parse_weeks('6-15周')", w.parse_weeks("6-15周") == set(range(6, 16)))
    check("parse_weeks('3-9周单周')", w.parse_weeks("3-9周单周") == {3, 5, 7, 9})
    check("parse_weeks('1,3,5-6周')", w.parse_weeks("1,3,5-6周") == {1, 3, 5, 6})
    check("parse_weeks('2-17周')", w.parse_weeks("2-17周") == set(range(2, 18)))
    check("parse_weeks('')", w.parse_weeks("") == set())

    # 冲突：真实场景
    pe = course(2, 5, 2, "1-12周", "体育-3网球")
    wang = course(2, 5, 3, "1-16周", "数据结构与算法分析", ("王韬",), seq="06")
    sun = course(4, 10, 3, "1-16周", "数据结构与算法分析", ("孙奕髦",), seq="02")
    lisan = course(4, 5, 3, "1-17周", "离散数学")
    check("周二5-7 撞 周二5-6(1-12周)  → 冲突", w.conflicts(wang, pe) is True)
    check("周四10-12 不撞 周四5-7 离散数学 → 不冲突", w.conflicts(sun, lisan) is False)
    check("周次无交集不算冲突（1-6周 vs 7-16周）",
          w.conflicts(course(1, 5, 3, "1-6周"), course(1, 5, 3, "7-16周")) is False)
    check("单周 vs 双周 同段不算冲突（3-9单 vs 4-10双）",
          w.conflicts(course(3, 1, 2, "3-9周单周"), course(3, 1, 2, "4-10周双周")) is False)

    # 配套筛选
    busy = [pe, lisan, course(3, 1, 2, "1-17周", "概率统计")]
    cands = {
        "理论": [
            course(2, 5, 3, "1-16周", "数据结构与算法分析", ("王韬",), seq="06"),
            course(4, 10, 3, "1-16周", "数据结构与算法分析", ("孙奕髦",), seq="02"),
            course(3, 1, 3, "1-16周", "数据结构与算法分析", ("张卫华",), seq="07"),
        ],
        "课设": [
            course(2, 8, 2, "6-15周", "数据结构与算法分析课程设计", ("王韬",), seq="06",
                   code="304046010"),
            course(2, 8, 2, "6-15周", "数据结构与算法分析课程设计", ("孙奕髦",), seq="07",
                   code="304046010"),
            course(1, 3, 2, "6-15周", "数据结构与算法分析课程设计", ("张卫华",), seq="02",
                   code="304046010"),
        ],
    }
    pairs, watch = w.plan(cands, busy)
    names = sorted({tuple(sorted(set(t["teachers"]) & set(d["teachers"]))) for t, d in pairs})
    check("只有孙奕髦那组时间可行（王韬撞体育、张卫华撞概率）",
          names == [("孙奕髦",)], detail=str(names))
    check("待观察班次 = 2 个", len(watch) == 2, detail=str([c["seq_code"] for c in watch]))

    check("hits_from：两门都有余量才算命中",
          len(w.hits_from(pairs)) == 1)
    pairs2 = [(pairs[0][0], dict(pairs[0][1], remaining_live=0))]
    check("hits_from：课设余量 0 → 不命中", w.hits_from(pairs2) == [])

    check("remaining_of 优先取实时值",
          w.remaining_of({"remaining": 5, "remaining_live": -3}) == -3)


# ── B. 登录重试 ──────────────────────────────────────────────
class FakeResp:
    def __init__(self, payload=None, content=b"fake"):
        self._payload, self.content = payload, content

    def json(self):
        return self._payload

    @property
    def text(self):
        return self._payload if isinstance(self._payload, str) else ""


class FakeClient:
    """按脚本返回登录响应；统计登录提交次数"""

    def __init__(self, submit_results, logged_in_after=1):
        self.submit_results = list(submit_results)
        self.attempts = 0
        self.logged_in_after = logged_in_after
        self.login_html_calls = 0

    def get(self, url, **kw):
        if url == "/api/proxy/login-html":
            self.login_html_calls += 1
            return FakeResp({"html": '<input name="tokenValue" value="tok123">'})
        if url == "/img/captcha.jpg":
            return FakeResp(content=b"img")
        raise AssertionError(f"unexpected GET {url}")

    def post(self, url, **kw):
        assert url == "/api/proxy/submit", f"unexpected POST {url}"
        self.attempts += 1
        return FakeResp({"success": self.submit_results.pop(0)})


def test_login() -> None:
    section("B. 登录重试逻辑")

    real_ocr, real_logged = w.ocr_captcha, w.is_logged_in
    w.ocr_captcha = lambda img: "abcd"
    try:
        # 一直失败 → 恰好 4 次后放弃
        w.is_logged_in = lambda c: False
        fc = FakeClient([False, False, False, False, False, False])
        ok = w.do_login(fc)
        check("连续失败：返回 False", ok is False)
        check("连续失败：恰好尝试 4 次（不超过）", fc.attempts == 4, detail=f"实际 {fc.attempts}")

        # 第 3 次成功
        fc = FakeClient([False, False, True])
        w.is_logged_in = lambda c: True
        ok = w.do_login(fc)
        check("第 3 次成功：返回 True", ok is True)
        check("第 3 次成功：尝试次数 3", fc.attempts == 3, detail=f"实际 {fc.attempts}")

        # 登录页取不到 token → 不提交，仍然最多 4 轮
        class NoTokenClient(FakeClient):
            def get(self, url, **kw):
                if url == "/api/proxy/login-html":
                    self.login_html_calls += 1
                    return FakeResp({"html": "<html>no token</html>"})
                return super().get(url, **kw)

        nc = NoTokenClient([])
        ok = w.do_login(nc)
        check("登录页无 token：返回 False 且不提交", ok is False and nc.attempts == 0)
        check("登录页无 token：仍会尝试 4 轮", nc.login_html_calls == 4,
              detail=f"实际 {nc.login_html_calls}")
    finally:
        w.ocr_captcha, w.is_logged_in = real_ocr, real_logged

    # 掉线 → ensure_login 会去登录
    real_logged = w.is_logged_in
    calls = {"n": 0}

    def fake_logged(c):
        calls["n"] += 1
        return False

    real_do_login = w.do_login
    w.is_logged_in = fake_logged
    w.do_login = lambda c: (calls.__setitem__("login", True) or True)
    try:
        ok = w.ensure_login(object())
        check("检测到掉线 → 触发重新登录", ok is True and calls.get("login") is True)
    finally:
        w.is_logged_in, w.do_login = real_logged, real_do_login


# ── C. 安全审计 ──────────────────────────────────────────────
def test_safety() -> None:
    section("C. 安全审计（不允许任何写操作）")
    src = Path(w.__file__).read_text()
    calls = set(re.findall(r'"(/[a-zA-Z0-9_\-/{}]+)"', src))
    calls |= set(re.findall(r"'(/[a-zA-Z0-9_\-/{}]+)'", src))
    write_like = [c for c in calls
                  if any(k in c for k in ("select", "quit", "drop", "submit/", "confirm"))]
    check("脚本内无选课/退课类接口调用", not write_like, detail=str(write_like))
    allowed = {"/api/proxy/status", "/api/schedule", "/api/courses",
               "/api/courses/refresh-enrollments", "/api/proxy/login-html",
               "/img/captcha.jpg", "/api/proxy/submit"}
    extra = {c for c in calls if c.startswith("/")} - allowed
    check("只调用白名单内的接口", not extra, detail=f"多出 {sorted(extra)}")
    check("登录接口仅用于重登（submit 只出现在 do_login 调用点）",
          src.count('"/api/proxy/submit"') <= 1)
    check("未引用陈延涛以外的排除项被写死", w.EXCLUDE_TEACHERS == {"陈延涛"})


# ── D. 场景联调 ──────────────────────────────────────────────
SCENARIO_RUNNER = textwrap.dedent('''
    import json, os, subprocess, sys, threading, time
    sys.path.insert(0, "scripts")
    sys.argv = ["watch_ds.py", "--simulate-hit"]
    import watch_ds as w

    titles = []
    real_fire = w.fire_alert
    def record(title, body):
        titles.append(title)
        real_fire(title, body)
    w.fire_alert = record

    scenario = sys.argv[0]  # unused
    plan = json.loads(%r)

    def alive():
        return subprocess.run(["pgrep", "-x", "zenity"],
                              capture_output=True).returncode == 0

    def seq():
        for at, action in plan:
            time.sleep(max(0.0, at - time.time() + t0))
            if action == "dismiss":
                subprocess.run(["pkill", "-x", "zenity"]); 
            elif action == "vanish":
                w.SIMULATE_HIT = False
            elif action == "reappear":
                w.SIMULATE_HIT = True
            elif action == "snapshot":
                snapshots.append({"t": round(time.time() - t0, 1), "zenity": alive()})
        time.sleep(1)
        subprocess.run(["pkill", "-x", "zenity"])
        json.dump({"titles": titles, "snapshots": snapshots},
                  open(%r, "w"))
        os._exit(0)

    snapshots = []
    t0 = time.time() + 0.5
    threading.Thread(target=seq, daemon=True).start()
    w.main()
''')


def run_scenario(name: str, plan: list, timeout: int, env_extra: dict) -> dict:
    with tempfile.TemporaryDirectory() as td:
        runner = Path(td) / "runner.py"
        out = Path(td) / "out.json"
        runner.write_text(SCENARIO_RUNNER % (json.dumps(plan), str(out)))
        env = dict(os.environ, WATCH_LOG=str(Path(td) / "log.txt"), **env_extra)
        try:
            subprocess.run([sys.executable, str(runner)],
                           cwd=str(Path(w.__file__).parent.parent),
                           env=env, timeout=timeout,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            print(f"  ⚠️  场景 {name} 超时，清理残留进程")
            subprocess.run(["pkill", "-x", "zenity"], capture_output=True)
            subprocess.run(["pkill", "-x", "paplay"], capture_output=True)
        return json.loads(out.read_text()) if out.exists() else {"titles": [], "snapshots": []}


def test_scenarios(fast: bool) -> None:
    section("D. 场景联调（会真实弹窗响铃）")
    if fast:
        print("  ⏭  已跳过（--fast）")
        return

    base_env = {"WATCH_INTERVAL": "5", "WATCH_HOT_INTERVAL": "1",
                "WATCH_HOT_MAX": "600", "WATCH_RING_MAX": "20"}

    # 场景1：弹窗没关，名额消失 → 立刻停止弹窗和铃声
    r = run_scenario("popup_open", [
        (7, "vanish"),
        (9, "snapshot"),
    ], timeout=40, env_extra=base_env)
    check("场景1｜只提醒一次「有空位」",
          r["titles"] == ["数据结构有空位了！"], detail=str(r["titles"]))
    snap = [s for s in r["snapshots"] if s["t"] >= 8]
    check("场景1｜名额消失后弹窗已消失", snap and snap[0]["zenity"] is False,
          detail=str(r["snapshots"]))

    # 场景2：弹窗被关掉后名额消失 → 立刻再次弹窗；之后新机会再提醒
    r = run_scenario("popup_closed", [
        (6, "dismiss"),
        (12, "vanish"),
        (17, "dismiss"),
        (22, "reappear"),
        (26, "snapshot"),
    ], timeout=60, env_extra=base_env)
    check("场景2｜提醒序列 = 有空位 → 已消失 → 有空位",
          r["titles"] == ["数据结构有空位了！", "数据结构：课余量已消失", "数据结构有空位了！"],
          detail=str(r["titles"]))
    snap = [s for s in r["snapshots"] if s["t"] >= 25]
    check("场景2｜新机会出现后弹窗再次弹出", snap and snap[0]["zenity"] is True,
          detail=str(r["snapshots"]))


# ── 主流程 ───────────────────────────────────────────────────
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fast", action="store_true", help="跳过会弹窗的场景测试")
    args = ap.parse_args()

    print("watch_ds.py 测试套件")
    test_pure()
    test_login()
    test_safety()
    test_scenarios(args.fast)

    print(f"\n{'=' * 46}")
    print(f"通过 {len(PASS)} 项，失败 {len(FAIL)} 项")
    if FAIL:
        for f in FAIL:
            print(f"  ❌ {f}")
        return 1
    print("全部通过 ✅")
    return 0


if __name__ == "__main__":
    sys.exit(main())
