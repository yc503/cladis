#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""cladis 启动器 —— `npm start` 或 `python tools/launch.py`

┌─ 想调桌面上出现几只桌宠，改下面这行 ────────────────────────────────┐
│  DEFAULT_PETS = 1        # 1 ~ 12，默认 1 只                        │
└─────────────────────────────────────────────────────────────────────┘
临时改数量（不改文件）：
    python tools/launch.py --pets 3      或   --pets=5
    npm start -- --pets 3
    环境变量：CLADIS_PET_COUNT=4

其他可用参数：
    --look normal|calm|off|eager   注视追踪灵敏度（默认 normal = Qoder 原版行为）
    --restart                      先把已经在跑的那只请退出（同一 .userdata 的实例），再按当前参数启动
    --quit                         只停掉已经在跑的那只，不启动新的（--stop 同义）
    其余参数原样透传给 Electron

停掉桌面上正在跑的实例：
    python tools/launch.py --quit

本脚本做三件事，保证应用在各种环境下都能起来：
  1. 清掉 ELECTRON_RUN_AS_NODE —— 父进程如果是 Electron 应用（某些 IDE / 宿主），
     这个变量会继承下来，electron 会以纯 Node 模式运行，拿不到 app / protocol / BrowserWindow。
  2. 用户数据目录固定为项目内 .userdata（可用 CLADIS_USER_DATA 覆盖）。
     这既避免污染 %APPDATA%，也让 Electron 的单实例锁真正生效 —— 否则每换一次
     用户数据目录就等于多一把锁，桌面上会同时冒出好几只桌宠。
  3. 启动失败时降级重试：默认 → --no-sandbox（受限 / 沙箱环境里 Chromium 沙箱常被拒绝）。
     每次尝试观察 6 秒，存活即视为成功。

--restart / --quit 都是靠 --cladis-quit 参数让已有实例自己退出，不去猜测或强杀进程名，
所以不会误伤同名的其它程序（比如 Qoder CN 自带的那只桌宠）。

只依赖 Python 标准库，Python 3.8+ 即可。
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

# ────────────────────────────── 桌宠数量（改这里） ──────────────────────────────
DEFAULT_PETS = 12
MAX_PETS = 12
# ────────────────────────────────────────────────────────────────────────────────

SETTLE_SECONDS = 6.0
PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOCAL_USER_DATA = PROJECT_ROOT / ".userdata"

EXIT_OK = 0
EXIT_FAILED = 1


def configure_stdio() -> None:
    """Windows 控制台默认不是 UTF-8，中文日志会乱码或抛异常。"""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            try:
                reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
            except (ValueError, OSError):
                pass


_ELECTRON_CACHE: Path | None = None


def _find_electron_binary(electron_dir: Path, dist_dir: Path) -> Path | None:
    path_txt = electron_dir / "path.txt"
    if path_txt.is_file():
        relative = path_txt.read_text(encoding="utf-8", errors="replace").strip()
        if relative:
            candidate = dist_dir / relative
            if candidate.is_file():
                return candidate

    for name in ("electron.exe", "electron", "Electron"):
        candidate = dist_dir / name
        if candidate.is_file():
            return candidate
    return None


def _electron_mirror_from_npmrc() -> str | None:
    """从项目 .npmrc 里读 electron_mirror，补下载时手动把它转成环境变量。

    直接跑 `node node_modules/electron/install.js` 时 npm 不会帮忙注入 npm_config_* ，
    不转这一步的话补下载会走官方源（国内很慢）。
    """
    npmrc = PROJECT_ROOT / ".npmrc"
    if not npmrc.is_file():
        return None
    for line in npmrc.read_text(encoding="utf-8", errors="replace").splitlines():
        entry = line.strip()
        if entry.startswith("electron_mirror="):
            value = entry.split("=", 1)[1].strip()
            return value or None
    return None


def _redownload_electron(electron_dir: Path) -> bool:
    """dist/ 是空的时候补一次官方安装脚本。

    npm 在新版本里会拦截依赖包的 install scripts（allow-scripts），
    electron 的 postinstall 被拦住时 node_modules/electron/dist 就是空的，
    这时 `npm install` 看着是成功的，但跑不起来。这里直接用 node 补上。
    """
    installer = electron_dir / "install.js"
    if not installer.is_file():
        return False
    node = shutil.which("node") or shutil.which("node.exe")
    if node is None:
        return False

    env = dict(os.environ)
    mirror = _electron_mirror_from_npmrc()
    if mirror:
        env.setdefault("ELECTRON_MIRROR", mirror)

    print(
        "[cladis] node_modules/electron 里没有可执行文件，尝试补下载（node install.js）…\n"
        + (f"[cladis] 走镜像：{mirror}\n" if mirror else "")
        + "[cladis] 首次可能需要一两分钟。",
        file=sys.stderr,
    )
    try:
        result = subprocess.run([node, str(installer)], cwd=str(electron_dir), env=env, timeout=900)
    except (OSError, subprocess.SubprocessError) as error:
        print(f"[cladis] 补下载失败：{error}", file=sys.stderr)
        return False
    return result.returncode == 0


def resolve_electron() -> Path:
    """从 node_modules/electron 里找出 Electron 可执行文件；缺失时尝试补下载一次。"""
    global _ELECTRON_CACHE
    if _ELECTRON_CACHE is not None and _ELECTRON_CACHE.is_file():
        return _ELECTRON_CACHE

    electron_dir = PROJECT_ROOT / "node_modules" / "electron"
    dist_dir = electron_dir / "dist"

    found = _find_electron_binary(electron_dir, dist_dir)
    if found is None and _redownload_electron(electron_dir):
        found = _find_electron_binary(electron_dir, dist_dir)

    if found is not None:
        _ELECTRON_CACHE = found
        return found

    print(
        f"[cladis] 找不到 Electron 可执行文件（{dist_dir}）。\n"
        f"[cladis] 先装依赖：npm install\n"
        f"[cladis] 仓库自带的 .npmrc 已经把 npm 和 Electron 二进制都指向 npmmirror 镜像，直接装即可。\n"
        f"[cladis] 如果 npm install 报过 allow-scripts 之类拦截 install script 的警告，"
        f"再手动补一次：node node_modules/electron/install.js",
        file=sys.stderr,
    )
    raise SystemExit(EXIT_FAILED)


def parse_args(argv: list[str]) -> tuple[int | None, bool, bool, list[str]]:
    """拆出 --pets/--count、--restart 与 --quit，其余参数原样透传。"""
    rest: list[str] = []
    pets: int | None = None
    restart = False
    quit_only = False
    index = 0
    while index < len(argv):
        arg = argv[index]
        inline = re.match(r"^--(?:pets|count)=(\d+)$", arg)
        if inline:
            pets = int(inline.group(1))
            index += 1
            continue
        if arg in ("--pets", "--count"):
            value = argv[index + 1] if index + 1 < len(argv) else None
            if value is not None and value.lstrip("-").isdigit():
                pets = int(value)
                index += 2
            else:
                print(f"[cladis] {arg} 后面需要一个 1–{MAX_PETS} 的数字，已忽略", file=sys.stderr)
                index += 1
            continue
        if arg == "--restart":
            restart = True
            index += 1
            continue
        if arg in ("--quit", "--stop"):
            quit_only = True
            index += 1
            continue
        rest.append(arg)
        index += 1
    return pets, restart, quit_only, rest


def clamp_pets(value: int) -> int:
    return max(1, min(MAX_PETS, int(value)))


def build_env() -> dict[str, str]:
    env = dict(os.environ)
    env.pop("ELECTRON_RUN_AS_NODE", None)
    return env


def count_pet_windows() -> int:
    """数一数桌面上有几个「Qoder Desktop Pet」窗口（纯 ctypes，不依赖第三方库）。

    注意：Qoder CN 自己那只桌宠的窗口标题也是这个，所以数量可能比本项目启动的多 1。
    """
    if os.name != "nt":
        return -1
    import ctypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    user32.EnumWindows.argtypes = [WNDENUMPROC, ctypes.c_void_p]
    user32.GetWindowTextLengthW.argtypes = [ctypes.c_void_p]
    user32.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]

    found = 0

    def visit(hwnd, _lparam):
        nonlocal found
        length = user32.GetWindowTextLengthW(hwnd)
        if length > 0:
            buffer = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buffer, length + 1)
            if "Qoder Desktop Pet" in buffer.value:
                found += 1
        return True

    try:
        user32.EnumWindows(WNDENUMPROC(visit), None)
    except OSError:
        return -1
    return found


def request_existing_shutdown(user_data: Path, env: dict[str, str]) -> None:
    """请已经在跑的那只退出。

    用 --cladis-quit 握手而不是去杀进程：单实例锁会让新进程把参数转达给已有实例，
    已有实例收到后 app.quit()。既不会误伤同名的其它程序（比如 Qoder CN 自带的桌宠），
    也不用去猜进程名。
    """
    electron = resolve_electron()
    # 两个要点：
    #  1. 必须带上 app 路径。不带路径时 Electron 会去跑内置的 default_app，
    #     我们的 main.js 根本不执行，也就不会请求单实例锁、更不会把 --cladis-quit 转达给已有实例。
    #  2. 必须和主流程用同样的 --no-sandbox 降级策略。受限环境里不带这个开关的 Electron 会在
    #     初始化沙箱时直接异常退出（实测退出码 2147483651 / 0x80000003），连应用代码都跑不到。
    # 握手参数放在 app 路径之后，作为应用参数传递。
    plans = [
        ["--no-sandbox", f"--user-data-dir={user_data}", str(PROJECT_ROOT), "--cladis-quit"],
        [f"--user-data-dir={user_data}", str(PROJECT_ROOT), "--cladis-quit"],
    ]
    for position, args in enumerate(plans):
        try:
            child = subprocess.Popen([str(electron), *args], cwd=str(PROJECT_ROOT), env=env)
        except OSError as error:
            print(f"[cladis] 退出握手进程无法启动：{error}", file=sys.stderr)
            return
        try:
            code = child.wait(timeout=8)
        except subprocess.TimeoutExpired:
            child.terminate()
            code = None
        if code == 0:
            break
        if position + 1 < len(plans):
            shown = code if code is not None else "超时"
            print(f"[cladis] 提示：退出握手进程退出码 {shown}，换一组参数再试一次", file=sys.stderr)
    # 给已有实例留出走完 quit 流程、释放单实例锁的时间
    time.sleep(2.5)


def attempt(plan_label: str, no_sandbox: bool, user_data: Path, rest: list[str], env: dict[str, str]):
    """启动一次并观察 SETTLE_SECONDS：仍存活即成功，否则返回退出码以便降级重试。"""
    args: list[str] = []
    if no_sandbox:
        args.append("--no-sandbox")
    args.append(f"--user-data-dir={user_data}")
    args.append(str(PROJECT_ROOT))
    args.extend(rest)

    electron = resolve_electron()
    try:
        child = subprocess.Popen([str(electron), *args], cwd=str(PROJECT_ROOT), env=env)
    except OSError as error:
        return False, None, EXIT_FAILED, str(error)

    try:
        code = child.wait(timeout=SETTLE_SECONDS)
    except subprocess.TimeoutExpired:
        return True, child, None, None
    return False, None, code if code is not None else EXIT_FAILED, None


def try_launch(user_data: Path, passthrough: list[str], env: dict[str, str]):
    """按降级链启动一次，返回 (child, status, last_code)。

    status:
      alive    —— 进程活过了观察期，就是它了
      handoff  —— 进程干净退出（exit 0）：Electron 自身交接，或被同一 .userdata 的已有实例接管
      failed   —— 真的起不来（非 0 退出码）
    """
    last_code = EXIT_FAILED
    for position, (label, no_sandbox) in enumerate([("默认参数", False), ("--no-sandbox", True)]):
        if position > 0:
            print(f"[cladis] 默认参数下 Electron 没能存活，改用 {label}（沙箱受限环境的常规回退）", file=sys.stderr)
        ok, child, code, message = attempt(label, no_sandbox, user_data, passthrough, env)
        if ok:
            return child, "alive", None
        if message:
            print(f"[cladis] 启动出错：{message}", file=sys.stderr)
        if code == 0:
            return None, "handoff", 0
        last_code = code if code is not None else EXIT_FAILED
    return None, "failed", last_code


def wait_for_existing_exit(before: int, timeout_seconds: float = 10.0) -> bool:
    """等已有实例真的把窗口收掉（窗口计数下降），而不是干等固定时间。"""
    if before <= 0:
        time.sleep(2.5)
        return True
    deadline = time.time() + timeout_seconds
    while time.time() < deadline:
        if count_pet_windows() < before:
            return True
        time.sleep(0.4)
    return False


def main(argv: list[str]) -> int:
    configure_stdio()

    pets, restart, quit_only, rest = parse_args(argv)
    from_env = os.environ.get("CLADIS_PET_COUNT", "")
    if pets is None and from_env.isdigit() and int(from_env) >= 1:
        pets = int(from_env)
    pet_count = clamp_pets(pets if pets is not None else DEFAULT_PETS)

    env = build_env()
    # 数量既走环境变量也走命令行，两条路主进程都认（argv 还便于后续 second-instance 读取）
    env["CLADIS_PET_COUNT"] = str(pet_count)
    passthrough = [f"--pets={pet_count}", *rest]

    user_data = Path(os.environ.get("CLADIS_USER_DATA") or LOCAL_USER_DATA)
    try:
        user_data.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        print(f"[cladis] 无法创建用户数据目录 {user_data}：{error}", file=sys.stderr)
        return EXIT_FAILED

    if quit_only:
        before = count_pet_windows()
        print(f"[cladis] --quit：请已经在跑的那只退出（用户数据目录: {user_data}）…")
        request_existing_shutdown(user_data, env)
        if wait_for_existing_exit(before, timeout_seconds=4.0):
            left = count_pet_windows()
            print(f"[cladis] 已停掉。桌面上现在还有 {max(0, left)} 个「Qoder Desktop Pet」窗口")
            print("[cladis] （如果还有，通常是 Qoder CN 自带的那只桌宠，本工具不会去动它）。")
        else:
            print("[cladis] 没有等到它退出 —— 可能本来就没有实例在跑。")
        return EXIT_OK

    print(f"[cladis] 桌宠数量: {pet_count}（改 tools/launch.py 里的 DEFAULT_PETS，或 --pets N，范围 1–{MAX_PETS}）")
    print(f"[cladis] 用户数据目录: {user_data}")

    if restart:
        before = count_pet_windows()
        print("[cladis] --restart：请求已经在跑的那只退出…")
        request_existing_shutdown(user_data, env)
        if not wait_for_existing_exit(before):
            print("[cladis] 警告：已有实例看起来还没退干净，仍然继续启动（失败会自动重试）", file=sys.stderr)

    # --restart 时给几轮机会：已有实例释放单实例锁可能要一会儿，第一轮被接管不代表起不来
    rounds = 3 if restart else 1
    child = None
    status = "failed"
    last_code = EXIT_FAILED
    for round_index in range(rounds):
        child, status, last_code = try_launch(user_data, passthrough, env)
        if status != "handoff":
            break
        if round_index + 1 < rounds:
            print(
                f"[cladis] 这次启动被已有实例接管（它还没退干净），2 秒后重试"
                f"（{round_index + 1}/{rounds}）…",
                file=sys.stderr,
            )
            time.sleep(2.0)

    if status == "failed":
        print(f"[cladis] 启动失败，最后退出码 {last_code}", file=sys.stderr)
        return last_code

    if status == "handoff":
        time.sleep(2.5)  # 留出窗口创建的时间，再数一次
        windows = count_pet_windows()
        print("[cladis] 启动进程干净退出（exit 0）—— 这是 Electron 自身的进程交接，")
        print("[cladis] 或者被同一 .userdata 已在运行的实例接管，都不是崩溃，桌宠已经被拉起来了。")
        if windows > 0:
            print(f"[cladis] 桌面上当前有 {windows} 个「Qoder Desktop Pet」窗口（可能包含 Qoder CN 自带的那只）。")
        print("[cladis] 想按新的数量 / 参数重启：python tools/launch.py --restart")
        return EXIT_OK

    # 跟随子进程结束（也避免某些宿主在父进程退出时连带结束桌宠）
    assert child is not None
    try:
        return child.wait()
    except KeyboardInterrupt:
        child.terminate()
        return child.wait()


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
