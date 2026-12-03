#!/usr/bin/env python3
"""FreeSurfer GUI v2 — start the local web interface.

    python3 app.py                 # opens http://127.0.0.1:8765 in your browser
    python3 app.py --port 9000
    python3 app.py --no-browser    # e.g. on a lab server, then use an SSH tunnel:
                                   #   ssh -L 8765:127.0.0.1:8765 user@server
"""
import argparse
import sys
import threading
import webbrowser

try:
    import uvicorn
except ImportError:
    sys.exit("Missing packages. Install them with:\n  pip install -r requirements.txt")

from fsgui import __version__, jobs, server


def main() -> None:
    ap = argparse.ArgumentParser(description="FreeSurfer GUI (web interface)")
    ap.add_argument("--host", default="127.0.0.1",
                    help="Address to listen on (default 127.0.0.1, this computer only)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true", help="Do not open a browser window")
    ap.add_argument("--allow-host", action="append", default=[],
                    help="Extra hostname the page may be opened with (e.g. the server's name)")
    args = ap.parse_args()

    server.configure(args.host, args.port, args.allow_host)
    jobs.start_scheduler()
    shown = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    url = f"http://{shown}:{args.port}/"
    print(f"FreeSurfer GUI {__version__} running at {url}  (Ctrl+C to stop; running jobs keep going)")
    if args.host not in ("127.0.0.1", "localhost"):
        print("Warning: listening beyond this computer. Anyone who can reach this port and load the page "
              "can run commands as you. Prefer an SSH tunnel.")
    if not args.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    uvicorn.run(server.app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
