"""
Caption Studio - Silent Background Launcher
Launches the server with pythonw.exe (no console window) and opens the browser automatically.
"""
import os
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

DASHBOARD_DIR = Path(__file__).resolve().parent
SERVER_URL = "http://127.0.0.1:8765"
CHECK_URL = f"{SERVER_URL}/api/stats"


def is_server_running() -> bool:
    try:
        req = urllib.request.Request(CHECK_URL, headers={"User-Agent": "Launcher"})
        with urllib.request.urlopen(req, timeout=0.6) as resp:
            return resp.status == 200
    except Exception:
        return False


def get_pythonw_path() -> str:
    py_dir = Path(sys.executable).parent
    cand = py_dir / "pythonw.exe"
    if cand.exists():
        return str(cand)
    user_cand = Path(r"C:\Users\ramad\AppData\Local\Programs\Python\Python310\pythonw.exe")
    if user_cand.exists():
        return str(user_cand)
    return "pythonw"


def main() -> None:
    if not is_server_running():
        pythonw = get_pythonw_path()
        server_script = str(DASHBOARD_DIR / "server.py")

        creation_flags = 0
        if os.name == "nt":
            creation_flags = 0x00000008 | 0x08000000

        subprocess.Popen(
            [pythonw, server_script],
            cwd=str(DASHBOARD_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creation_flags,
            close_fds=True,
        )

        for _ in range(30):
            time.sleep(0.2)
            if is_server_running():
                break

    webbrowser.open(SERVER_URL)


if __name__ == "__main__":
    main()

