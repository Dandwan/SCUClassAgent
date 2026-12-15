#!/usr/bin/env python3
"""
数据结构选课监督脚本（只监测，不做任何选课操作）

规则：
  * 常规每 5 分钟检查一次
  * 一旦发现「符合条件」的组合 → 切到 1 秒一次高频检测 + 弹窗响铃
  * 排除陈延涛老师的课程，且视为「没选他的课」（不占用时间）
  * 检测到掉线自动重新登录，每轮登录最多尝试 4 次

「符合条件」= 计算机学院数据结构类课程，理论课与课程设计同一位老师（配套），
             非全英文，不与当前课表冲突，且两门都有余量。

用法:
  python scripts/watch_ds.py              # 启动监督
  python scripts/watch_ds.py --check      # 只做一次完整检查并打印（不响铃）

环境变量:
  WATCH_INTERVAL   常规检查间隔秒，默认 300
  WATCH_HOT_INTERVAL 命中后的高频间隔秒，默认 1
  WATCH_API        后端地址，默认 http://localhost:8000
  WATCH_LOG        日志文件，默认 /tmp/watch_ds.log
  WATCH_USER / WATCH_PASS  账号密码（默认读 ~/.config/scu-course-tool/watch_credentials.json）
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

import httpx

API = os.getenv("WATCH_API", "http://localhost:8000")
INTERVAL = int(os.getenv("WATCH_INTERVAL", "300"))
HOT_INTERVAL = float(os.getenv("WATCH_HOT_INTERVAL", "1"))
LOG_PATH = os.getenv("WATCH_LOG", "/tmp/watch_ds.log")
CRED_PATH = Path(os.getenv("WATCH_CRED",
                           str(Path.home() / ".config/scu-course-tool/watch_credentials.json")))
ALERT_SH = str(Path(__file__).with_name("alert.sh"))

MAX_LOGIN_ATTEMPTS = 4          # 每轮登录最多尝试次数
EXCLUDE_TEACHERS = {"陈延涛"}
WATCH_COURSES = {               # course_code -> 角色
    "304045030": "理论",        # 数据结构与算法分析
    "304046010": "课设",        # 数据结构与算法分析课程设计
}
HOT_MAX_SECONDS = int(os.getenv("WATCH_HOT_MAX", "600"))
                                # 单次高频盯守的最长时间（秒）
WEEKDAY = {1: "周一", 2: "周二", 3: "周三", 4: "周四", 5: "周五", 6: "周六", 7: "周日"}
SIMULATE_HIT = False   # 测试用：强制认为有余量


# ── 日志 ─────────────────────────────────────────────────────
def log(msg: str) -> None:
    line = f"[{datetime.now():%m-%d %H:%M:%S}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_PATH, "a") as f:
            f.write(line + "\n")
    except OSError:
        pass


# ── 周次 / 冲突 ──────────────────────────────────────────────
def parse_weeks(desc: str) -> set[int]:
    if not desc:
        return set()
    s = desc.replace("周", "").strip()
    odd, even = "单" in s, "双" in s
    s = s.replace("单", "").replace("双", "")
    weeks: set[int] = set()
    for part in s.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            if "-" in part:
                a, b = part.split("-", 1)
                weeks.update(range(int(a), int(b) + 1))
            else:
                weeks.add(int(part))
        except ValueError:
            continue
    if odd:
        weeks = {w for w in weeks if w % 2 == 1}
    if even:
        weeks = {w for w in weeks if w % 2 == 0}
    return weeks


def slots_of(course: dict) -> list[tuple[int, int, int, set[int]]]:
    weeks = parse_weeks(course.get("week_desc", ""))
    return [(s["weekday"], s["start_period"],
             s["start_period"] + s["duration"] - 1, weeks)
            for s in course.get("time_slots", [])]


def conflicts(a: dict, b: dict) -> bool:
    for wa, sa, ea, wka in slots_of(a):
        for wb, sb, eb, wkb in slots_of(b):
            if wa != wb or ea < sb or eb < sa:
                continue
            if wka & wkb or not wka or not wkb:
                return True
    return False


def fmt_time(course: dict) -> str:
    return "、".join(dict.fromkeys(
        f"{WEEKDAY.get(w, w)}{s}-{e}节" for w, s, e, _ in slots_of(course)))


def remaining_of(c: dict) -> int:
    if SIMULATE_HIT:
        return 3
    return c.get("remaining_live", c.get("remaining", 0) or 0)


# ── 登录 ─────────────────────────────────────────────────────
def load_credentials() -> tuple[str, str]:
    user = os.getenv("WATCH_USER")
    pwd = os.getenv("WATCH_PASS")
    if user and pwd:
        return user, pwd
    try:
        data = json.loads(CRED_PATH.read_text())
        return data["username"], data["password"]
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"读取账号密码失败（{CRED_PATH}）: {e}") from e


def ocr_captcha(image: bytes) -> str:
    import ddddocr
    ocr = ddddocr.DdddOcr(show_ad=False)
    return ocr.classification(image)


def do_login(client: httpx.Client) -> bool:
    """走选课工具自己的登录接口；每轮最多 MAX_LOGIN_ATTEMPTS 次"""
    user, pwd = load_credentials()

    for attempt in range(1, MAX_LOGIN_ATTEMPTS + 1):
        try:
            html = client.get("/api/proxy/login-html").json()["html"]
        except Exception as e:  # noqa: BLE001
            log(f"登录第 {attempt}/{MAX_LOGIN_ATTEMPTS} 次：取登录页失败 {e}")
            time.sleep(2)
            continue

        import re
        m = re.search(r'name="tokenValue"[^>]*value="([^"]+)"', html)
        if not m:
            log(f"登录第 {attempt}/{MAX_LOGIN_ATTEMPTS} 次：登录页无 tokenValue，跳过")
            continue
        token = m.group(1)

        try:
            image = client.get("/img/captcha.jpg").content
            code = ocr_captcha(image)
        except Exception as e:  # noqa: BLE001
            log(f"登录第 {attempt}/{MAX_LOGIN_ATTEMPTS} 次：验证码识别失败 {e}")
            continue

        payload = {
            "lang": "zh",
            "tokenValue": token,
            "j_username": user,
            "j_password": pwd,
            "j_captcha": code,
        }
        try:
            ok = client.post("/api/proxy/submit", json=payload).json().get("success")
        except Exception as e:  # noqa: BLE001
            log(f"登录第 {attempt}/{MAX_LOGIN_ATTEMPTS} 次：提交失败 {e}")
            ok = False

        if ok and is_logged_in(client):
            log(f"重新登录成功（第 {attempt} 次，验证码 {code}）")
            return True
        log(f"登录第 {attempt}/{MAX_LOGIN_ATTEMPTS} 次：失败（验证码 {code}）")
        time.sleep(2)

    log(f"本轮登录 {MAX_LOGIN_ATTEMPTS} 次均失败，稍后再试")
    return False


def is_logged_in(client: httpx.Client) -> bool:
    try:
        return bool(client.get("/api/proxy/status").json().get("logged_in"))
    except Exception:  # noqa: BLE001
        return False


def ensure_login(client: httpx.Client) -> bool:
    if is_logged_in(client):
        return True
    log("检测到掉线，开始重新登录")
    return do_login(client)


# ── 检查 ─────────────────────────────────────────────────────
def fetch_candidates(client: httpx.Client) -> dict[str, list[dict]]:
    courses: list[dict] = []
    for page in (1, 2):
        data = client.get("/api/courses",
                          params={"mode": "free", "page_size": 5000,
                                  "page": page, "skip_enrollments": "true"}
                          ).json()["data"]
        courses += data["items"]

    out: dict[str, list[dict]] = {}
    for c in courses:
        role = WATCH_COURSES.get(c["course_code"])
        if not role or "全英文" in c["name"]:
            continue
        if EXCLUDE_TEACHERS & set(c.get("teachers") or []):
            continue
        out.setdefault(role, []).append(c)
    return out


def occupied_slots(client: httpx.Client) -> list[dict]:
    """当前课表（把陈延涛的课视为未选，不占用时间）"""
    sched = client.get("/api/schedule").json()["data"]
    return [c for c in sched if not (EXCLUDE_TEACHERS & set(c.get("teachers") or []))]


def refresh_remaining(client: httpx.Client, sections: list[dict]) -> None:
    if not sections:
        return
    payload = {"courses": [{"course_code": c["course_code"], "seq_code": c["seq_code"]}
                           for c in sections]}
    updates = client.post("/api/courses/refresh-enrollments",
                          json=payload).json()["data"]["updates"]
    live = {(u["course_code"], u["seq_code"]): u["enrolled"] for u in updates}
    for c in sections:
        got = live.get((c["course_code"], c["seq_code"]))
        if got is not None:
            c["remaining_live"] = c["capacity"] - got


def time_ok(course: dict, busy: list[dict]) -> bool:
    return not any(conflicts(course, b) for b in busy)


def plan(candidates: dict[str, list[dict]], busy: list[dict]):
    """返回 (可成立组合, 待观察班次)——待观察=时间没问题、只差余量的班次"""
    theory = candidates.get("理论", [])
    design = candidates.get("课设", [])
    pairs, watch = [], []
    for t in theory:
        if not time_ok(t, busy):
            continue
        for d in design:
            if not time_ok(d, busy):
                continue
            if not (set(t.get("teachers") or []) & set(d.get("teachers") or [])):
                continue
            pairs.append((t, d))
            watch += [t, d]
    # 去重
    uniq = {}
    for c in watch:
        uniq[(c["course_code"], c["seq_code"])] = c
    return pairs, list(uniq.values())


def hits_from(pairs, ) -> list[tuple[dict, dict]]:
    return [(t, d) for t, d in pairs
            if remaining_of(t) > 0 and remaining_of(d) > 0]


def describe(t: dict, d: dict) -> str:
    teacher = "、".join(sorted(set(t.get("teachers") or []) & set(d.get("teachers") or [])))
    return (f"老师：{teacher}\n"
            f"[理论] {t['name']}（{t['course_code']}-{t['seq_code']}）\n"
            f"   {fmt_time(t)}  {t['week_desc']}  {t.get('classroom', '')}\n"
            f"   余量 {remaining_of(t)} / 容量 {t['capacity']}\n"
            f"[课设] {d['name']}（{d['course_code']}-{d['seq_code']}）\n"
            f"   {fmt_time(d)}  {d['week_desc']}  {d.get('classroom', '')}\n"
            f"   余量 {remaining_of(d)} / 容量 {d['capacity']}")


def fingerprint(t: dict, d: dict) -> str:
    return f"{t['course_code']}-{t['seq_code']}|{d['course_code']}-{d['seq_code']}"


_alert_proc: subprocess.Popen | None = None


def alert_running() -> bool:
    return _alert_proc is not None and _alert_proc.poll() is None


def fire_alert(title: str, body: str) -> None:
    """弹窗 + 循环铃声（独立会话，便于整组结束）"""
    global _alert_proc
    env = dict(os.environ, ALERT_MAX_SECONDS=os.getenv("WATCH_RING_MAX", "1800"))
    _alert_proc = subprocess.Popen(
        [ALERT_SH, title, body],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True, env=env,
    )


def stop_alert(reason: str = "") -> None:
    """立刻掐掉弹窗和铃声"""
    global _alert_proc
    if not alert_running():
        _alert_proc = None
        return
    try:
        os.killpg(os.getpgid(_alert_proc.pid), signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass
    _alert_proc = None
    log(f"🔕 已停止弹窗与铃声{'（' + reason + '）' if reason else ''}")


# ── 主循环 ───────────────────────────────────────────────────
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="只检查一次并打印，不响铃")
    ap.add_argument("--simulate-hit", action="store_true",
                    help="测试用：假装出现名额，验证高频检测+响铃链路")
    args = ap.parse_args()

    global SIMULATE_HIT
    if args.simulate_hit:
        SIMULATE_HIT = True

    log("=" * 60)
    log(f"监督启动：常规 {INTERVAL}s / 命中后 {HOT_INTERVAL}s；排除 {','.join(EXCLUDE_TEACHERS)}")

    last_fp: str | None = None
    alerted = False   # 本段「有空位」是否已提醒过（用户关掉后不再反复弹）

    with httpx.Client(base_url=API, timeout=180) as client:
        while True:
            # 1) 保证在线
            if not ensure_login(client):
                if args.check:
                    return 1
                time.sleep(INTERVAL)
                continue

            # 2) 完整检查
            try:
                candidates = fetch_candidates(client)
                busy = occupied_slots(client)
                pairs, watch = plan(candidates, busy)
                refresh_remaining(client, watch)
                hits = hits_from(pairs)
            except Exception as e:  # noqa: BLE001
                log(f"检查失败（稍后重试）: {e}")
                if args.check:
                    return 1
                time.sleep(INTERVAL)
                continue

            if args.check:
                print(f"\n时间可行的配套组合：{len(pairs)} 组，待观察班次 {len(watch)} 个")
                for t, d in pairs:
                    print(f"  - {'/'.join(set(t['teachers']) & set(d['teachers']))}: "
                          f"{fmt_time(t)}(余{remaining_of(t)}) + "
                          f"{fmt_time(d)}(余{remaining_of(d)})")
                print(f"\n符合条件（两门都有余量）：{len(hits)} 组")
                for t, d in hits:
                    print(describe(t, d))
                    print()
                return 0

            # 3) 命中 → 高频检测 + 持续弹窗响铃
            if hits:
                t, d = hits[0]
                last_fp = fingerprint(t, d)
                log("✅ 命中：" + describe(t, d).replace("\n", " | "))

                # 本段机会只提醒一次：用户手动关掉后不再反复弹
                if not alerted:
                    fire_alert("数据结构有空位了！",
                               describe(t, d) + "\n\n（点「知道了」停止铃声）")
                    alerted = True

                deadline = time.time() + HOT_MAX_SECONDS
                offline = False
                while time.time() < deadline:
                    time.sleep(HOT_INTERVAL)

                    if not is_logged_in(client):
                        offline = True
                        break

                    try:
                        refresh_remaining(client, watch)
                    except Exception as e:  # noqa: BLE001
                        log(f"高频检测异常: {e}")
                        break

                    if hits_from(pairs):
                        continue

                    # ── 名额消失 ──
                    if alert_running():
                        # 用户还没关弹窗 → 立刻静默掐掉弹窗和铃声
                        stop_alert("名额已消失")
                        log("⚠️ 名额已消失（弹窗未关），已立刻停止弹窗与铃声")
                    else:
                        # 用户已经关掉过弹窗 → 立刻再弹一次，告知名额没了
                        log("⚠️ 名额已消失（弹窗此前已被关闭），再次弹窗告知")
                        fire_alert("数据结构：课余量已消失",
                                   "刚才出现的名额已经被别人选走了。\n\n"
                                   + describe(t, d)
                                   + "\n\n（点「知道了」关闭）")
                    last_fp = None
                    alerted = False
                    break

                if offline:
                    stop_alert("掉线")
                continue

            last_fp = None
            alerted = False
            log(f"暂无符合条件的组合（待观察班次 {len(watch)} 个）")
            time.sleep(INTERVAL)


if __name__ == "__main__":
    sys.exit(main())
