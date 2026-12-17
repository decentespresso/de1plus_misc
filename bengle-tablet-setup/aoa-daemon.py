#!/usr/bin/env python3
"""Stay connected to the tablet as a USB keyboard + mouse, keep its screen awake, take commands.

    python3 aoa-daemon.py &                 # start; keeps the screen on (Shift every 8 s)
    echo "key up" > /tmp/aoa-cmd            # same commands as aoa-hid.py, one per line
    echo "rmove 960 600" > /tmp/aoa-cmd
    echo "quit" > /tmp/aoa-cmd

Each command line is run in order; results go to stdout (the daemon's log).
"""
import os, sys, time, select, importlib.util, threading

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("aoa", os.path.join(HERE, "aoa-hid.py"))
aoa = importlib.util.module_from_spec(spec); spec.loader.exec_module(aoa)

FIFO = "/tmp/aoa-cmd"
KEEPALIVE = 8.0

lock = threading.Lock()
stop = False


def connect():
    # The tablet re-enumerates on USB at times (end of setup, USB mode changes, reboots):
    # wait for it to come back and register the keyboard + mouse again.
    while True:
        try:
            tab = aoa.Tablet(); tab.register(); return tab
        except (Exception, SystemExit) as e:   # Tablet() exits when no Samsung is plugged in: keep waiting
            print(time.strftime("%X"), "waiting for tablet:", e or "not plugged in", flush=True); time.sleep(2)


t = connect()


def reconnect():
    global t
    try: t.unregister()
    except Exception: pass
    time.sleep(1); t = connect()
    print(time.strftime("%X"), "reconnected", flush=True)


def keepalive():
    while not stop:
        time.sleep(KEEPALIVE)
        with lock:
            try:
                t.wake()
            except Exception as e:
                print(time.strftime("%X"), "keepalive failed:", e, flush=True); reconnect()


if os.path.exists(FIFO):
    os.remove(FIFO)
os.mkfifo(FIFO)
threading.Thread(target=keepalive, daemon=True).start()
print(time.strftime("%X"), "ready: AOA", t.version, "- send commands to", FIFO, flush=True)

try:
    while not stop:
        with open(FIFO) as f:                    # blocks until a writer opens it
            for line in f:
                line = line.strip()
                if not line:
                    continue
                if line == "quit":
                    stop = True; break
                with lock:
                    for attempt in (1, 2):
                        try:
                            cur = []
                            for tok in line.split() + [","]:
                                if tok == ",":
                                    if cur:
                                        aoa.run(t, cur); cur = []
                                else:
                                    cur.append(tok)
                            print(time.strftime("%X"), "ok:", line, flush=True); break
                        except SystemExit as e:        # aoa.run exits on a bad command: report, keep going
                            print(time.strftime("%X"), "bad command:", line, flush=True); break
                        except Exception as e:
                            print(time.strftime("%X"), "error:", line, "->", e, flush=True)
                            if attempt == 1: reconnect()
finally:
    stop = True
    try: t.unregister()
    except Exception: pass
    os.remove(FIFO)
    print(time.strftime("%X"), "stopped", flush=True)
