"""Cuts the power some seconds after a save, then starts the server again from what is on the disk:
does the world still have its settings, and the player what they carried?
  old.py <server folder> <protocol> <minutes> <base folder> <plain|agent jar> <number>   (needs root)"""
import glob, gzip, json, os, random, re, shutil, signal, socket, struct, subprocess, sys, threading, time
source, protocol, minutes, base = sys.argv[1], int(sys.argv[2]), float(sys.argv[3]), sys.argv[4]; agent, copyno = sys.argv[5:7]; T0 = time.time(); random.seed(source + copyno)
name = os.path.basename(source).replace(".", "_") + ("-plain" if agent == "plain" else "-new") + copyno; disk, copy, mnt, mnt2 = (os.path.join(base, f"{name}{e}") for e in (".img", ".copy", "", "-copy")); again = os.path.join(base, name + "-again"); PORT = int(os.environ["PORT"])
def log(*a): print(f"{time.time() - T0:7.1f}", *a, flush=True)
def sh(*c, check=True): r = subprocess.run(c, capture_output=True, text=True); assert not check or r.returncode == 0, (c, r.stdout, r.stderr); return r.stdout.strip()
sh("truncate", "-s", "700M", disk); loop = sh("losetup", "-f", "--show", disk); sh("dmsetup", "create", name, "--table", f"0 {sh('blockdev', '--getsz', loop)} linear {loop} 0"); sh("mkfs.ext4", "-q", f"/dev/mapper/{name}"); os.makedirs(mnt); os.makedirs(mnt2); sh("mount", f"/dev/mapper/{name}", mnt)
folder = mnt + "/s"; shutil.copytree(source, folder, symlinks=True); lines = [l.strip() for l in open(source + "/launch.txt") if l.strip()]
open(folder + "/eula.txt", "w").write("eula=true\n"); open(folder + "/server.properties", "w").write(f"server-ip=127.0.0.1\nserver-port={PORT}\nonline-mode=false\nlevel-type=flat\nview-distance=3\nspawn-protection=0\nspawn-monsters=false\ngamemode=0\n")
class Server:
    def __init__(s, where, agent="plain"):
        s.path = base + f"/{name}.log"; out = open(s.path, "wb"); s.n = 0
        args = []
        if agent != "plain":
            run = where + "/run"; shutil.rmtree(run, ignore_errors=True); os.makedirs(run); shutil.copy(agent, run + "/copal-run-agent.jar"); open(run + "/agent.properties", "w").write("token=proof\nidle-stop-millis=1000000000\nforce-stop-millis=1000000000\noutput-limit=1000000000\ngame=false\n"); open(run + "/recorded-p", "w").close(); args = [f"-javaagent:{run}/copal-run-agent.jar=p,{run}"]
        s.p = subprocess.Popen([lines[0], *args, *lines[1:]], cwd=where, stdin=subprocess.PIPE, stdout=out, stderr=out, text=True, start_new_session=True); s.wait(r"Done \(", 240)
    def text(s): return open(s.path, encoding="utf-8", errors="replace").read()
    def wait(s, what, t=60):
        end = time.time() + t
        while not re.search(what, s.text()):
            if s.p.poll() is not None or time.time() > end: raise SystemExit(f"no {what}\n" + s.text()[-3000:])
            time.sleep(.02)
    def ask(s, *l): s.n += 1; at = len(s.text()); s.p.stdin.write("".join(x + "\n" for x in l) + f"say sync-{s.n}-\n"); s.p.stdin.flush(); s.wait(f"sync-{s.n}-"); return s.text()[at:]
    def kill(s): os.killpg(s.p.pid, signal.SIGKILL); s.p.wait()
def v(n):
    o = b""
    while n > 127: o += bytes([n & 127 | 128]); n >>= 7
    return o + bytes([n])
pack = lambda id, b: v(len(b) + 1) + bytes([id]) + b; text = lambda t: v(len(t)) + t.encode()
def join(s):
    s.n += 1; at = len(re.findall(r"Steve\[/", s.text())); c = socket.create_connection(("127.0.0.1", PORT)); c.sendall(pack(0, v(protocol) + text("localhost") + struct.pack(">H", PORT) + v(2)) + pack(0, text("Steve"))); threading.Thread(target=drain, args=(c,), daemon=True).start(); end = time.time() + 15
    while len(re.findall(r"Steve\[/", s.text())) == at: assert time.time() < end, s.text()[-1500:]; time.sleep(.05)
    time.sleep(.3); return c
def drain(c):
    try:
        while c.recv(65536): pass
    except OSError: pass
new = protocol > 340
def carries(s):
    """How many different things Steve carries, of the ones we gave."""
    if new: t = s.ask("data get entity Steve Inventory"); return sum(f'"minecraft:{i}"' in t for i in ITEMS)
    return sum("Found Steve" in s.ask(f'testfor Steve {{Inventory:[{{id:"minecraft:{i}"}}]}}') for i in ITEMS)
ITEMS = ["diamond", "emerald", "gold_ingot"]; total = {}; said = set()
def add(k): total[k] = total.get(k, 0) + 1
def size(p): return os.path.getsize(p) if os.path.exists(p) else None
end = time.time() + minutes * 60; first = True
while time.time() < end:
    # Each round: they have everything, and all of it has long been on disk. Then one ordinary save, and the power goes.
    s = Server(folder, agent); said.update(l.split("]: ")[-1][:200] for l in s.text().split("\n") if "copal-run]" in l); c = join(s); s.ask("clear Steve", *[f"give Steve minecraft:{i} 5" for i in ITEMS], "gamerule mobGriefing false", "save-all flush" if protocol > 47 else "save-all"); seed = re.search(r"Seed: \[?(-?\d+)", s.ask("seed")).group(1)
    assert carries(s) == 3, s.text()[-2500:]; time.sleep(1); os.sync(); saves = random.choice((1, 2)); wait = random.choice((1, 4, 4, 8, 8, 15, 15, 25))
    for i in range(saves): s.ask("save-all"); time.sleep(3 if i + 1 < saves else 0)
    time.sleep(wait); sh("dmsetup", "suspend", "--nolockfs", "--noflush", name)
    try: sh("cp", "--sparse=always", disk, copy)
    finally: sh("dmsetup", "resume", name)
    c.close(); s.kill(); sh("mount", "-o", "loop", copy, mnt2); w = mnt2 + "/s/world"; sizes = {"level.dat": size(w + "/level.dat"), "level.dat_old": size(w + "/level.dat_old"), "player": [size(p) for p in glob.glob(w + "/playerdata/*.dat")]}
    shutil.rmtree(again, ignore_errors=True); shutil.copytree(mnt2 + "/s", again, symlinks=True); sh("umount", mnt2)
    s = Server(again); same = seed in s.ask("seed"); rule = "false" in s.ask("gamerule mobGriefing").split("sync")[0]; c = join(s); has = carries(s); warn = [l[:160] for l in s.text().split("\n") if re.search(r"Exception|Failed|corrupt", l)][:3]; c.close(); s.kill()
    k = f"{wait:2} s after save"; add(f"{k}: rounds"); add("rounds")
    if sizes["level.dat"] == 0: add(f"{k}: level.dat empty"); add("level.dat empty")
    if not same or not rule: add("WORLD SETTINGS LOST")
    if has < 3: add(f"{k}: INVENTORY LOST"); add("INVENTORY LOST")
    log(saves, "saves,", k, sizes, "| same seed", same, "rule kept", rule, "items", has, warn)
log("RESULT", name, "the agent says", said, json.dumps(dict(sorted(total.items())))); sh("umount", mnt, check=False); sh("dmsetup", "remove", name, check=False)
