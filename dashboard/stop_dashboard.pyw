"""
Caption Studio - Silent Background Stopper
Stops the running Caption Studio server cleanly.
"""
import json
import os
import subprocess
import time
import urllib.request

SERVER_URL = "http://127.0.0.1:8765"


def main() -> None:
    stopped = False
    try:
        req = urllib.request.Request(
            f"{SERVER_URL}/api/server/shutdown",
            data=b"{}",
            headers={"Content-Type": "application/json", "User-Agent": "Stopper"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            if resp.status == 200:
                stopped = True
    except Exception:
        pass

    # Fallback: check if port 8765 is still bound, and terminate python process on 8765
    if os.name == "nt":
        try:
            out = subprocess.check_output("netstat -ano | findstr :8765", shell=True, text=True)
            for line in out.strip().splitlines():
                if "LISTENING" in line:
                    parts = line.strip().split()
                    pid = parts[-1]
                    subprocess.call(f"taskkill /f /pid {pid}", shell=True)
                    stopped = True
        except Exception:
            pass


if __name__ == "__main__":
    main()

