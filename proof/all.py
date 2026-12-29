"""all.py <server folder> <agents>: every test without our agent, with it before the change, and after, side by side."""
import os, shutil, subprocess, sys, threading
folder, agents = sys.argv[1:3]; here = os.path.dirname(os.path.abspath(__file__)); tests = [("look", .3), ("stale", 5), ("wide", 1), ("race", 6), ("load", 3), ("kill", 5)]; failed = []
def one(i, agent):
    mine = f"{folder}-{agent}"; shutil.copytree(folder, mine)
    for test, minutes in tests:
        with open(f"{mine}-{test}.log", "w") as out: code = subprocess.run([sys.executable, here + "/prove.py", mine, agent, test, str(minutes), agents], stdout=out, stderr=out, env={**os.environ, "PORT": str(25600 + i)}).returncode
        text = open(f"{mine}-{test}.log").read(); print(f"==== {os.path.basename(folder)} {agent} {test}: exit {code}\n{text[-7000:]}", flush=True)
        if code: failed.append((agent, test))
threads = [threading.Thread(target=one, args=(i, a)) for i, a in enumerate(("plain", "old", "new"))]; [t.start() for t in threads]; [t.join() for t in threads]; print("FAILED", failed); sys.exit(bool(failed))
