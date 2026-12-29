"""lock.py <servers folder> <server...>: starts a second server on the world of a running one, without our agent. Which of them survives?"""
import json, os, re, shutil, socket, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
root = sys.argv[1]
def free():
    with socket.create_server(("127.0.0.1", 0)) as l: return l.getsockname()[1]
class Server:
    def __init__(s, folder, n):
        s.port = free(); s.path = f"{folder}/second-{n}.txt"; s.out = open(s.path, "wb"); lines = [l.strip() for l in open(folder + "/launch.txt") if l.strip()]
        s.p = subprocess.Popen([*lines, "--port", str(s.port)], cwd=folder, stdin=subprocess.PIPE, stdout=s.out, stderr=s.out, text=True)
    def text(s): return open(s.path, encoding="utf-8", errors="replace").read()
    def done(s): return "Done (" in s.text()
    def say(s, l):
        try: s.p.stdin.write(l + "\n"); s.p.stdin.flush()
        except OSError: pass
    def wait(s, until, t):
        end = time.time() + t
        while time.time() < end and s.p.poll() is None and not until(): time.sleep(.2)
        return until()
def one(name):
    f = os.path.join(root, name); shutil.rmtree(f + "/world", ignore_errors=True); open(f + "/eula.txt", "w").write("eula=true\n"); open(f + "/server.properties", "w").write("server-ip=127.0.0.1\nonline-mode=false\nlevel-type=flat\nview-distance=3\nlevel-name=world\n")
    a = Server(f, 1)
    if not a.wait(a.done, 240): a.p.kill(); return f"{name}: the first never got ready: {a.text()[-600:]!r}"
    time.sleep(3); b = Server(f, 2); at = time.time(); ready = b.wait(b.done, 120); both = 0; end = time.time() + 75
    while time.time() < end and a.p.poll() is None and b.p.poll() is None: a.say("save-all"); time.sleep(1); both += 1
    why = lambda s: [l[-170:] for l in s.text().split("\n") if re.search(r"session|lock|another location|already|abort|BIND", l, re.I)][:3]
    r = f"{name}: the second got ready {ready}, both ran for {both} s after that | first {'runs' if a.p.poll() is None else f'ended {a.p.returncode}'} {why(a)} | second {'runs' if b.p.poll() is None else f'ended {b.p.returncode}'} {why(b)}"
    for s in (a, b): s.p.kill(); s.p.wait()
    return r
for r in ThreadPoolExecutor(2).map(one, sys.argv[2:]): print("LOCK", r, flush=True)
