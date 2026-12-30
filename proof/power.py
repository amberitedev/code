"""Cuts the power while a real server saves: copies the disk under it at random moments, as it is
without anything Linux still has in memory, and reads each copy as after a restart.
  power.py <server folder> <plain|old|new> <minutes> <agents folder> <mount point>   (needs root)"""
import glob, gzip, json, os, random, re, shutil, signal, struct, subprocess, sys, threading, time, zlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from anvil import nbt
source, agent, minutes, agents, base = sys.argv[1:6]; minutes = float(minutes); agents = os.path.abspath(agents); T0 = time.time()
name = f"{os.path.basename(source)}-{agent}".replace(".", "_"); disk, copy, mnt, mnt2 = (os.path.join(base, f"{name}{e}") for e in (".img", ".copy", "", "-copy"))
def log(*a): print(f"{time.time() - T0:7.1f}", *a, flush=True)
def sh(*c, check=True): r = subprocess.run(c, capture_output=True, text=True); assert not check or r.returncode == 0, (c, r.stdout, r.stderr); return r.stdout.strip()
sh("truncate", "-s", "700M", disk); loop = sh("losetup", "-f", "--show", disk); size = sh("blockdev", "--getsz", loop)
sh("dmsetup", "create", name, "--table", f"0 {size} linear {loop} 0"); sh("mkfs.ext4", "-q", f"/dev/mapper/{name}"); os.makedirs(mnt); os.makedirs(mnt2); sh("mount", f"/dev/mapper/{name}", mnt)
folder = os.path.join(mnt, "s"); shutil.copytree(source, folder, symlinks=True); run = os.path.join(base, name + "-run"); os.makedirs(run)
open(folder + "/eula.txt", "w").write("eula=true\n"); open(folder + "/server.properties", "w").write(f"server-ip=127.0.0.1\nserver-port={os.environ['PORT']}\nonline-mode=false\nlevel-type=flat\nview-distance=3\nsimulation-distance=3\nbroadcast-console-to-ops=false\nsync-chunk-writes=false\n")
lines = [l.strip() for l in open(folder + "/launch.txt") if l.strip()]
class Server:
    def __init__(s, where, agent):
        args = []; shutil.rmtree(run); os.makedirs(run)
        if agent != "plain":
            shutil.copy(f"{agents}/{agent}.jar", f"{run}/copal-run-agent.jar"); open(f"{run}/agent.properties", "w").write("token=proof\nidle-stop-millis=1000000000\nforce-stop-millis=1000000000\noutput-limit=1000000000\ngame=false\n"); open(f"{run}/recorded-p", "w").close(); args = [f"-javaagent:{run}/copal-run-agent.jar=p,{run}"]
        s.path = run + "/output.log"; out = open(s.path, "ab"); s.n = 0
        s.p = subprocess.Popen([lines[0], *args, *lines[1:]], cwd=where, stdin=subprocess.PIPE, stdout=out, stderr=out, text=True, start_new_session=True); s.wait("Done (", 240)
    def text(s): return open(s.path, encoding="utf-8", errors="replace").read()
    def wait(s, what, t=120):
        end = time.time() + t
        while what not in s.text():
            if s.p.poll() is not None or time.time() > end: raise SystemExit(f"no {what}\n" + s.text()[-3000:])
            time.sleep(.02)
    def send(s, *l): s.p.stdin.write("".join(x + "\n" for x in l)); s.p.stdin.flush()
    def sync(s): s.n += 1; s.send(f"say sync-{s.n}-"); s.wait(f"sync-{s.n}-")
    def stop(s): s.send("stop"); return s.p.wait(120)
    def kill(s): os.killpg(s.p.pid, signal.SIGKILL); s.p.wait()
def read(world):
    """How many objectives the scoreboard has, or what is wrong with it, and what else is broken."""
    bad = {}; count = "missing"
    for f in glob.glob(world + "/**/*.dat", recursive=True) + glob.glob(world + "/*.dat"):
        try:
            b = open(f, "rb").read(); d = nbt(gzip.decompress(b) if b[:2] == b"\x1f\x8b" else b)
            if os.path.basename(f) == "scoreboard.dat": count = len(d["data"].get("Objectives", []))
        except Exception as e: bad[os.path.relpath(f, world)] = f"{os.path.getsize(f)} bytes, {type(e).__name__}: {e}"
    return bad.get(next((k for k in bad if k.endswith("scoreboard.dat")), ""), count), bad
FIRST = 1500; add = lambda a, b: [f"scoreboard objectives add x{i * 2654435761 % 2**32:08x} dummy" for i in range(a, b)]
s = Server(folder, agent); log("copal-run says", [l for l in s.text().split("\n") if "copal-run]" in l]); s.send(*add(0, FIRST), "save-all flush"); s.sync(); time.sleep(3); os.sync(); log("before", read(folder + "/world"))
# Any other program that makes sure of its files writes down what the disk looks like at that moment.
busy = True
def other():
    f = open(mnt + "/other", "wb")
    while busy: f.write(b"x" * 100); f.flush(); os.fsync(f.fileno()); time.sleep(.002)
threading.Thread(target=other, daemon=True).start()
total = {"power cuts": 0, "whole": 0, "scoreboard lost": 0, "older than the last save that ended": 0, "other files broken": 0}; end = time.time() + minutes * 60; n = FIRST; what = []
def look(kind, done, after):
    sh("mount", "-o", "loop", copy, mnt2)
    try: count, bad = read(mnt2 + "/s/world")
    finally: sh("umount", mnt2)
    total["power cuts"] += 1; others = [k for k in bad if not k.endswith("scoreboard.dat")]
    if isinstance(count, int):
        total["whole"] += 1
        if count < done: total["older than the last save that ended"] += 1
    else: total["scoreboard lost"] += 1; what.append(count)
    if others: total["other files broken"] += 1; what.append(bad)
while time.time() < end:
    done = n; n += 1; s.send(*add(n - 1, n), "save-all flush"); time.sleep(random.random() * .06)
    sh("dmsetup", "suspend", "--nolockfs", "--noflush", name)
    try: sh("cp", "--sparse=always", disk, copy)
    finally: sh("dmsetup", "resume", name)
    s.sync(); look("power", done, n)
log("RESULT", os.path.basename(source), agent, "power", json.dumps(total), "examples:", [str(w)[:200] for w in what[:4]]); busy = False
log("stopped with", s.stop(), read(folder + "/world"), "left behind:", glob.glob(folder + "/world/**/*.copal-run", recursive=True))
# The same with only the server killed, and then a server that never saw our agent reads it.
kills = {"kills": 0, "whole": 0, "scoreboard lost": 0, "unpatched server disagrees": 0}; end = time.time() + minutes * 60
while time.time() < end:
    s = Server(folder, agent); done = n; s.send(*add(n, n + 1), "save-all flush"); n += 1; time.sleep(random.random() * .05); s.kill(); count, bad = read(folder + "/world"); kills["kills"] += 1
    if isinstance(count, int): kills["whole"] += 1; n = count
    else: kills["scoreboard lost"] += 1; log("killed:", count)
    p = Server(folder, "plain"); p.send("scoreboard objectives list"); p.sync(); t = p.text(); m = re.search(r"(?:Showing|There are) (\d+) objective", t); found = int(m.group(1)) if m else 0
    if found != count: kills["unpatched server disagrees"] += 1; log("read", count, "but the server says", found)
    if not isinstance(count, int): p.send(*add(0, FIRST), "save-all flush"); n = FIRST; p.sync(); time.sleep(1)
    p.stop()
log("RESULT", os.path.basename(source), agent, "kill", json.dumps(kills)); sh("umount", mnt); sh("dmsetup", "remove", name); sh("losetup", "-d", loop)
