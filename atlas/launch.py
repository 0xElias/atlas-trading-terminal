"""Local server launcher for Atlas Terminal 3.0 on http://localhost:8000."""

import threading
import time
import urllib.request
import webbrowser

import uvicorn

URL = 'http://localhost:8000'
STATUS_URL = 'http://127.0.0.1:8000/api/status'


def already_running():
    """Check if Atlas Terminal 3.0 is already responding on localhost:8000."""
    try:
        with urllib.request.urlopen(STATUS_URL, timeout=0.4) as resp:
            return resp.status == 200
    except Exception:
        return False


def open_when_ready():
    """Poll readiness every 50 ms (up to 15 s) and open the browser once ready."""
    for _ in range(300):
        try:
            with urllib.request.urlopen(STATUS_URL, timeout=0.4):
                webbrowser.open(URL)
                return
        except Exception:
            time.sleep(0.05)


def main():
    """Launch Atlas Terminal 3.0 or open the browser if already running."""
    if already_running():
        print(f'Atlas Terminal 3.0 läuft bereits unter {URL} — öffne Browser...')
        webbrowser.open(URL)
        return
    print(f'Starte Atlas Terminal 3.0 unter {URL} ...')
    threading.Thread(target=open_when_ready, daemon=True).start()
    uvicorn.run('atlas.app:app', host='127.0.0.1', port=8000, log_level='warning')


if __name__ == '__main__':
    main()
