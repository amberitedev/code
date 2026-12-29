"""Proves what our agent does to a world, on a real server before 1.13.
  prove.py <server folder> <plain|old|new> <race|wide|load|kill> <minutes> <agents folder>"""
import json, os, random, re, shutil, signal, subprocess, sys, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import anvil
folder, agent, test, minutes, agents = sys.argv[1:6]; minutes = float(minutes); folder = os.path.abspath(folder); agents = os.path.abspath(agents)
T0 = time.time(); random.seed(f"{folder} {test}")
def log(*a): print(f"{time.time() - T0:7.1f}", *a, flush=True)
R = 7; MARKS = [(x * 16 + 8, 10, z * 16 + 8) for x in range(-R, R + 1) for z in range(-R, R + 1)]
ERRORS = re.compile(r"Exception|copal-run|LOOK|Failed to|Couldn't|corrupt|wrong location|Relocating", re.I)
class Server:
    def __init__(self, agent, look=None):
        run = os.path.join(folder, "run"); shutil.rmtree(run, ignore_errors=True); os.makedirs(run)
        lines = [l.strip() for l in open(os.path.join(folder, "launch.txt")) if l.strip()]; self.java = lines[0]; args = []
        if agent != "plain":
            shutil.copy(os.path.join(agents, agent + ".jar"), os.path.join(run, "copal-run-agent.jar"))
            open(os.path.join(run, "agent.properties"), "w").write("token=proof\nidle-stop-millis=1000000000\nforce-stop-millis=1000000000\noutput-limit=1000000000\ngame=false\n")
            args.append(f"-javaagent:{run}/copal-run-agent.jar={run}")
        if look is not None: args.append(f"-javaagent:{agents}/look.jar={look}")
        self.path = os.path.join(run, "output.log"); self.out = open(self.path, "ab"); self.seen = 0
        self.p = subprocess.Popen([lines[0], *args, *lines[1:]], cwd=folder, stdin=subprocess.PIPE, stdout=self.out, stderr=self.out, text=True, start_new_session=True)
        self.wait(r"Done \(", 300)
    def text(self): return open(self.path, encoding="utf-8", errors="replace").read()
    def tail(self):
        with open(self.path, "rb") as f: f.seek(max(0, os.path.getsize(self.path) - 200000)); return f.read().decode("utf-8", "replace")
    def send(self, *lines): self.p.stdin.write("".join(l + "\n" for l in lines)); self.p.stdin.flush()
    def wait(self, pattern, timeout=120):
        end = time.time() + timeout
        while time.time() < end:
            with open(self.path, encoding="utf-8", errors="replace") as f:
                f.seek(self.seen); t = f.read()
            if m := re.search(pattern, t): self.seen += len(t[:m.end()].encode("utf-8", "replace")); return m
            if self.p.poll() is not None: raise SystemExit(f"the server ended with {self.p.returncode}\n" + self.text()[-3000:])
            time.sleep(.01)
        raise TimeoutError(pattern)
    n = 0
    def sync(self, timeout=180): Server.n += 1; self.send(f"say sync-{Server.n}-"); self.wait(f"sync-{Server.n}-", timeout)
    def stop(self, timeout=90):
        self.send("stop")
        try: return f"exit {self.p.wait(timeout)}"
        except subprocess.TimeoutExpired:
            jstack = os.path.join(os.path.dirname(self.java), "jstack"); s = subprocess.run([jstack, str(self.p.pid)], capture_output=True, text=True, timeout=60).stdout
            io = '"File IO Thread"' in s; main = re.search(r'"Server thread".*?\n\n', s, re.S)
            self.kill(); return f"HUNG, killed after {timeout} s, File IO Thread alive: {io}\n" + (main.group(0)[:900] if main else s[:500])
    def kill(self): os.killpg(self.p.pid, signal.SIGKILL); self.p.wait()
    def problems(self): return [l[:230] for l in self.text().split("\n") if ERRORS.search(l)]
def world(): return os.path.join(folder, "world")
def paint(colour): return [f"setblock {x} {y} {z} wool {colour}" for x, y, z in MARKS]
def on_disk():
    """How often each colour is there, and what cannot be read."""
    all = anvil.chunks(world()); found = {}
    for x, y, z in MARKS:
        level = all.get((x >> 4, z >> 4)); c = "missing" if level is None else "unreadable" if isinstance(level, str) else anvil.wool(level, x, y, z); found[c] = found.get(c, 0) + 1
    return found, {k: v for k, v in all.items() if isinstance(v, str)}, len(all)
def by_plain(colours, score=None):
    """What a server that never saw our agent finds."""
    s = Server("plain"); found = {}
    for c in colours:
        before = s.text().count("Successfully found the block"); s.send(*[f"testforblock {x} {y} {z} wool {c}" for x, y, z in MARKS]); s.sync(); found[c] = s.text().count("Successfully found the block") - before
    if score is not None: s.send("scoreboard players list kept"); s.sync(); found["score"] = bool(re.search(rf"\b{score}\b", s.text().split("sync")[-2]))
    end = s.stop(); return found, end, s.problems()
def fresh():
    shutil.rmtree(world(), ignore_errors=True); shutil.copytree(folder + "-template", world())
def template():
    open(os.path.join(folder, "eula.txt"), "w").write("eula=true\n")
    open(os.path.join(folder, "server.properties"), "w").write(f"server-ip=127.0.0.1\nserver-port={os.environ.get('PORT', 25599)}\nonline-mode=false\nlevel-type=FLAT\nlevel-seed=1\nspawn-protection=0\nview-distance=8\nbroadcast-console-to-ops=false\n")
    shutil.rmtree(world(), ignore_errors=True); s = Server("plain"); s.send("setworldspawn 8 10 8", "gamerule doDaylightCycle false"); s.sync(); log("template", s.stop())
    s = Server("plain"); s.send("scoreboard objectives add n dummy", *paint(0)); s.sync(); log("template again", s.stop()); found, bad, n = on_disk(); log("template has", found, bad, n, "chunks"); assert found == {0: len(MARKS)}, s.text()[-3000:]
    shutil.rmtree(folder + "-template", ignore_errors=True); shutil.copytree(world(), folder + "-template")
DIED = re.compile(r'Exception in thread "File IO Thread"[^\n]*|File IO Thread[^\n]*NoSuchElement[^\n]*')
def race(look):
    """One block and one `save-all flush` at a time, until the chunk writer dies or time is up."""
    fresh(); s = Server(agent, look); [log("  ", p) for p in s.problems()]; end = time.time() + minutes * 60; flushes = 0; died = None; per = 5 if look else 100
    while time.time() < end and not died:
        lines = []
        for _ in range(per): x, y, z = random.choice(MARKS); lines += [f"setblock {x} {y + 1} {z} wool {random.randrange(16)}", "save-all flush"]
        s.send(*lines); s.sync(); flushes += per; died = DIED.search(s.tail())
        time.sleep(random.random() * .03)
    log("RESULT", agent, test, "flushes", flushes, "died" if died else "never died", died.group(0) if died else "")
    # Everything from here on is what any player would do.
    s.send(*paint(5), "save-all"); s.sync(); time.sleep(20); log("RESULT stop:", s.stop()); found, bad, n = on_disk(); log("RESULT blocks set 20 s before stopping, on disk:", found, "unreadable:", bad)
    log("RESULT an unpatched server finds:", *by_plain([5])[:2]); [log("  ", p) for p in s.problems()[:12]]
def stale():
    """Changes every chunk while the one before is still being written, and looks whether the newer one gets there."""
    fresh(); s = Server(agent); s.send("gamerule doMobSpawning false", "kill @e", "save-all flush"); s.sync(); end = time.time() + minutes * 60; rounds = chunks = 0; worst = 0; example = None
    while time.time() < end:
        a, b = 1 + rounds % 7, 8 + rounds % 7; s.send(*paint(a), "save-all"); s.sync(); time.sleep(random.random() * 2); s.send(*paint(b), "save-all"); s.sync(); time.sleep(6)
        found, bad, n = on_disk(); lost = len(MARKS) - found.get(b, 0); rounds += 1; chunks += lost; worst = max(worst, lost); example = example or (lost and (b, found))
    ended = s.stop(); found, bad, n = on_disk(); log("RESULT", agent, "stale: in", rounds, "rounds", chunks, "of", rounds * len(MARKS), "chunks stayed old, at most", worst, "at once", example or "", "| after a normal stop", b, found, bad, ended); log("RESULT an unpatched server finds:", *by_plain([b])[:2])
def load():
    round = 0; end = time.time() + minutes * 60
    while time.time() < end:
        round += 1; fresh(); s = Server(agent); [log("  ", p) for p in s.problems()] if round == 1 else None
        s.send(*[f"summon {'Pig' if '1.8' in folder else 'pig'} {x} 12 {z}" for x, _, z in MARKS[::3]])
        colour = 0
        for i in range(30):
            colour = 1 + i % 15; lines = paint(colour); at = random.randrange(len(lines)); lines.insert(at, "save-all flush"); lines.insert(random.randrange(len(lines)), "save-all"); s.send(*lines, f"scoreboard players set kept n {1000 * round + i}"); time.sleep(random.random() * .3)
        s.sync(); ended = s.stop(); found, bad, n = on_disk(); plain, plain_end, problems = by_plain([colour], 1000 * round + 29)
        good = found == {colour: len(MARKS)} and not bad and plain[colour] == len(MARKS) and plain["score"] and ended == "exit 0"
        log("RESULT", agent, "load round", round, "GOOD" if good else "BAD", ended, found, bad, n, "chunks; unpatched server:", plain, plain_end, problems[:5])
def kill():
    end = time.time() + minutes * 60; total = {}; k = 0
    while time.time() < end:
        k += 1; fresh(); s = Server(agent); s.send(*paint(1), "save-all flush"); s.sync(); s.send(*paint(2), "save-all flush"); time.sleep(random.random() * .25); s.kill()
        found, bad, n = on_disk(); plain, ended, problems = by_plain([1, 2]); whole = plain[1] + plain[2]
        log(agent, "kill", k, "on disk", found, bad, n, "chunks; unpatched server:", plain, ended, problems[:3])
        for key, v in (("kills", 1), ("old", found.get(1, 0)), ("new", found.get(2, 0)), ("neither", len(MARKS) - found.get(1, 0) - found.get(2, 0)), ("unreadable", len(bad)), ("kills with both", int(bool(found.get(1)) and bool(found.get(2)))), ("not found by unpatched", len(MARKS) - whole)): total[key] = total.get(key, 0) + v
    log("RESULT", agent, "kill", json.dumps(total))
template(); {"race": lambda: race(None), "wide": lambda: race(1), "look": lambda: race(0), "load": load, "stale": stale, "kill": kill}[test]()
