"""relay.py <java home> <work folder>: proves the relay. On Windows the server is in an AppContainer."""
import ctypes, hashlib, os, re, shutil, socket, struct, subprocess, sys, threading, time
java, work = sys.argv[1:3]; work = os.path.abspath(work); WIN = os.name == "nt"; exe = os.path.join(java, "bin", "java.exe" if WIN else "java")
def log(*a): print(*a, flush=True)
def sh(*c): r = subprocess.run(c, capture_output=True, text=True); return (r.stdout + r.stderr).strip()
def sandboxed(args, cwd, out):
    """Starts it in an AppContainer that may use the internet and the local network, as copal-sandbox does."""
    import msvcrt; from ctypes import wintypes as w
    k, u, a = (ctypes.WinDLL(n, use_last_error=True) for n in ("kernel32", "userenv", "advapi32")); P = ctypes.c_void_p
    class SA(ctypes.Structure): _fields_ = [("Sid", P), ("Attributes", w.DWORD)]
    class SC(ctypes.Structure): _fields_ = [("Sid", P), ("Caps", ctypes.POINTER(SA)), ("n", w.DWORD), ("r", w.DWORD)]
    class SI(ctypes.Structure): _fields_ = [("cb", w.DWORD), ("a", P), ("b", P), ("c", P), ("d", w.DWORD * 7), ("flags", w.DWORD), ("show", w.WORD), ("e", w.WORD), ("f", P), ("i", w.HANDLE), ("o", w.HANDLE), ("err", w.HANDLE), ("attrs", P)]
    class PI(ctypes.Structure): _fields_ = [("p", w.HANDLE), ("t", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]
    a.ConvertStringSidToSidW.argtypes = [w.LPCWSTR, ctypes.POINTER(P)]
    def sid(t): s = P(); assert a.ConvertStringSidToSidW(t, ctypes.byref(s)); return s
    caps = (SA * 3)(*[SA(sid(t), 4) for t in ("S-1-15-3-1", "S-1-15-3-2", "S-1-15-3-3")]); sc = SC(sid(SID), caps, 3, 0)
    size = ctypes.c_size_t(); k.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size)); buf = ctypes.create_string_buffer(size.value); assert k.InitializeProcThreadAttributeList(buf, 1, 0, ctypes.byref(size))
    k.UpdateProcThreadAttribute.argtypes = [P, w.DWORD, ctypes.c_size_t, P, ctypes.c_size_t, P, P]; assert k.UpdateProcThreadAttribute(buf, 0, 0x20009, ctypes.byref(sc), ctypes.sizeof(sc), None, None)
    si = SI(); si.cb = ctypes.sizeof(si); si.flags = 0x100; hs = [msvcrt.get_osfhandle(NUL.fileno()), msvcrt.get_osfhandle(out.fileno()), msvcrt.get_osfhandle(out.fileno())]; [os.set_handle_inheritable(h, True) for h in set(hs)]; si.i, si.o, si.err = hs; si.attrs = ctypes.cast(buf, P); pi = PI()
    env = "".join(f"{n}={v}\0" for n, v in {**os.environ, "TEMP": cwd, "TMP": cwd}.items()) + "\0"
    k.CreateProcessW.argtypes = [w.LPCWSTR, w.LPWSTR, P, P, w.BOOL, w.DWORD, P, w.LPCWSTR, P, P]
    if not k.CreateProcessW(args[0], ctypes.create_unicode_buffer(subprocess.list2cmdline(args)), None, None, True, 0x80400, ctypes.create_unicode_buffer(env), cwd, ctypes.byref(si), ctypes.byref(pi)): raise ctypes.WinError(ctypes.get_last_error())
    return pi.p, lambda: (k.TerminateProcess(pi.p, 1), k.WaitForSingleObject(pi.p, 10000))
class Started:
    def __init__(s, args, cwd):
        s.path = os.path.join(cwd, "out.txt"); f = open(s.path, "wb")
        if WIN: _, s.kill = sandboxed(args, cwd, f)
        else: p = subprocess.Popen(args, cwd=cwd, stdout=f, stderr=f, stdin=subprocess.DEVNULL); s.kill = lambda: (p.kill(), p.wait())
    def text(s): return open(s.path, encoding="utf-8", errors="replace").read()
    def wait(s, what, t):
        end = time.time() + t
        while not re.search(what, s.text()):
            if time.time() > end: return False
            time.sleep(.05)
        return True
def made_up(real):
    """The same address in 127.0.0.0/8 for the same player each time, and never 127.0.0.x, which programs use."""
    h = int.from_bytes(hashlib.sha256(b"secret of this server" + socket.inet_aton(real)).digest()[:4], "big"); return f"127.{1 + h % 255}.{h >> 8 & 255}.{1 + (h >> 16 & 255) % 254}"
class Relay:
    """Holds the public port, and hands each player to a connection that the server's side opened."""
    def __init__(s, mc, voice):
        s.l = socket.create_server(("127.0.0.1", 0)); s.port = s.l.getsockname()[1]; s.mc, s.voice, s.wait, s.n, s.flows, s.control, s.up = mc, voice, {}, 0, {}, None, threading.Event()
        threading.Thread(target=s.inside, daemon=True).start()
    def inside(s):
        while True:
            c, _ = s.l.accept(); c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            if not s.control: s.control = c; s.up.set(); continue
            line = b""
            while not line.endswith(b"\n"): line += c.recv(1)
            q = s.wait.pop(int(line)); q[1] = c; q[0].set()
    def player(s, real):
        """A connection as if it came in on the public port from `real`."""
        s.n += 1; q = s.wait[s.n] = [threading.Event(), None]; s.control.sendall(f"tcp {s.n} {made_up(real)} {s.mc}\n".encode()); assert q[0].wait(10), "nobody dialled"; return q[1]
    def talker(s, real):
        u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.bind(("127.0.0.1", 0)); u.settimeout(5); s.control.sendall(f"udp {u.getsockname()[1]} {made_up(real)} {s.voice}\n".encode()); _, who = u.recvfrom(9); u.connect(who); return u
WHO = None
class PipeEnd:
    """One player through two named pipes that only this sandbox and we may open."""
    def __init__(s, *names):
        k = ctypes.WinDLL("kernel32", use_last_error=True); a = ctypes.WinDLL("advapi32", use_last_error=True); P = ctypes.c_void_p; import msvcrt, queue
        class SEC(ctypes.Structure): _fields_ = [("n", ctypes.c_uint32), ("sd", P), ("inherit", ctypes.c_int)]
        sd = P(); assert a.ConvertStringSecurityDescriptorToSecurityDescriptorW(f"D:P(A;;GRGW;;;{WHO or SID})(A;;GA;;;OW)(A;;GA;;;BA)S:(ML;;NW;;;LW)", 1, ctypes.byref(sd), None), ctypes.get_last_error()
        sec = SEC(ctypes.sizeof(SEC), sd, 0); k.CreateNamedPipeW.restype = P; k.CreateNamedPipeW.argtypes = [ctypes.c_wchar_p] + [ctypes.c_uint32] * 6 + [P]; k.ConnectNamedPipe.argtypes = [P, P]; s.k, s.f, s.q, s.t, s.left = k, [], queue.Queue(64), 20, b""
        for n, mode in zip(names, (2, 1)):
            h = k.CreateNamedPipeW("\\\\.\\pipe\\" + n, mode | 0x80000, 8, 1, 1 << 20, 1 << 20, 0, ctypes.byref(sec)); assert h != P(-1).value, ctypes.get_last_error(); s.f.append(h)
        s.fd = [msvcrt.open_osfhandle(h, 0) for h in s.f]
    def accept(s):
        for h in s.f: s.k.ConnectNamedPipe(h, None)
        if len(s.fd) > 1: threading.Thread(target=s.pull, daemon=True).start()
        return s
    def pull(s):
        try:
            while (b := os.read(s.fd[1], 65536)): s.q.put(b)
        except OSError: pass
        s.q.put(b"")
    def sendall(s, b):
        while b: b = b[os.write(s.fd[0], b[:1 << 20]):]
    def settimeout(s, t): s.t = t
    def setsockopt(s, *a): pass
    def close(s): os.close(s.fd[0])
    def recv(s, n):
        import queue
        if not s.left:
            try: s.left = s.q.get(timeout=s.t)
            except queue.Empty: raise TimeoutError
        b, s.left = s.left[:n], s.left[n:]; return b
class PipeRelay:
    def __init__(s, mc): s.name = f"relay-proof-{os.getpid()}-{time.time_ns()}"; s.mc, s.n, s.up, s.port = mc, 0, threading.Event(), "pipe:" + s.name; s.control = PipeEnd(s.name + "-control"); threading.Thread(target=lambda: (s.control.accept(), s.up.set()), daemon=True).start()
    def player(s, real): s.n += 1; e = PipeEnd(f"{s.name}-{s.n}-in", f"{s.name}-{s.n}-out"); s.control.sendall(f"tcp {s.n} {made_up(real)} {s.mc}\n".encode()); return e.accept()
def free():
    with socket.create_server(("127.0.0.1", 0)) as l: return l.getsockname()[1]
def v(n):
    o = b""
    while n > 127: o += bytes([n & 127 | 128]); n >>= 7
    return o + bytes([n])
text = lambda t: v(len(t)) + t.encode(); pack = lambda id, b: v(len(b) + 1) + bytes([id]) + b
def join(c, name): c.settimeout(20); c.sendall(pack(0, v(763) + text("localhost") + struct.pack(">H", 25565) + v(2)) + pack(0, text(name) + b"\0"))
def heard(c, seconds=2):
    c.settimeout(seconds); b = b""
    try:
        while (p := c.recv(65536)): b += p
    except (TimeoutError, OSError): pass
    return b
def real_server(kind, make):
    log(f"\n== a real server, {kind}"); mc = free(); server = os.path.join(work, "server"); shutil.rmtree(server + "/world", ignore_errors=True); [os.remove(server + f"/{x}.json") for x in ("banned-ips", "usercache") if os.path.exists(server + f"/{x}.json")]; r = make(mc)
    open(server + "/eula.txt", "w").write("eula=true\n"); open(server + "/server.properties", "w").write(f"server-ip=127.0.0.1\nserver-port={mc}\nonline-mode=false\nlevel-type=flat\nview-distance=3\nsimulation-distance=3\nenable-rcon=true\nrcon.port={(rcon := free())}\nrcon.password=proof\n")
    p = Started([exe, "-Xmx1G", f"-javaagent:{work}/tunnel.jar={r.port}", "-jar", os.path.join(work, "server.jar"), "nogui"], server); ready = p.wait(r"Done \(", 240); log("ready", ready, "dialled out", r.up.is_set())
    if not ready: log(p.text()[-3000:]); p.kill(); return
    try: socket.create_connection(("127.0.0.1", mc), 3).close(); log("from outside, straight to its port: works")
    except OSError as e: log("from outside, straight to its port:", e)
    one, two = "203.0.113.5", "198.51.100.9"; log("made up:", made_up(one), made_up(two))
    a = r.player(one); join(a, "One"); b = r.player(two); join(b, "Two"); log("both joined:", p.wait(r"One\[/.*logged in", 15) and p.wait(r"Two\[/.*logged in", 15)); [log("  ", l) for l in p.text().split("\n") if "logged in" in l]
    def rcon_run(cmd):
        s = r.mc; r.mc = rcon; c = r.player("127.0.0.1"); r.mc = s; c.settimeout(10)
        def ask(kind, t): b = struct.pack("<ii", 7, kind) + t.encode() + b"\0\0"; c.sendall(struct.pack("<i", len(b)) + b); n, = struct.unpack("<i", c.recv(4)); return c.recv(n)[8:-2].decode()
        ask(3, "proof"); return ask(2, cmd)
    log("ban:", rcon_run(f"ban-ip {made_up(one)}")); time.sleep(1); log("One is still in:", bool(re.search(r"\bOne\b", rcon_run("list"))), "|", rcon_run("list"))
    a = r.player(one); join(a, "Three"); log("the same address again, another name:", heard(a)[:140]); b2 = r.player(two); join(b2, "Four"); log("another address joins:", p.wait(r"Four\[/.*logged in", 15)); log("real addresses in the output:", [x for x in (one, two) if x in p.text()])
    def many(how, connect):
        bad = 0; took = []
        for i in range(40):
            name = f"{how[0]}{i}"; c = connect(f"192.0.2.{i + 1}"); at = time.time(); join(c, name)
            if p.wait(rf"{name}\[/.*logged in", 8): took.append(time.time() - at)
            else: bad += 1; got = heard(c, 1); log("   missing", name, [l for l in p.text().split("\n") if name in l or "Exception" in l][-6:], len(got), got[:80])
            c.close()
        log(f"{how}: {40 - bad} of 40 joined, slowest {max(took or [0]):.2f} s")
    def pairs(how, connect):
        bad = 0
        for i in range(60):
            names = [f"{how[0]}p{i}a", f"{how[0]}p{i}b"]; cs = [connect(f"192.0.2.{2 * i + k + 1}") for k in (0, 1)]; [join(c, n) for c, n in zip(cs, names)]
            for c, n in zip(cs, names):
                if not p.wait(rf"{n}\[/.*logged in", 8): bad += 1; got = heard(c, 1); log("   missing", n, [l for l in p.text().split("\n") if n in l or "Exception" in l or "WARN" in l][-6:], "heard", len(got), got[:80])
            [c.close() for c in cs]
        log(f"{how}, two at once: {120 - bad} of 120 joined")
    if "not the top" in kind: p.kill(); return
    if not WIN: pairs("direct", lambda real: socket.create_connection(("127.0.0.1", mc)))
    pairs("relay", r.player)
    if not WIN: many("direct", lambda real: socket.create_connection(("127.0.0.1", mc)))
    many("relay", r.player)
    p.kill()
if WIN:
    NUL = open(os.devnull, "rb"); u = ctypes.WinDLL("userenv"); s = ctypes.c_void_p(); r = u.CreateAppContainerProfile("relay.proof", "relay proof", "relay proof", None, 0, ctypes.byref(s))
    if r & 0xffffffff == 0x800700b7: assert u.DeriveAppContainerSidFromAppContainerName("relay.proof", ctypes.byref(s)) == 0
    t = ctypes.c_wchar_p(); assert ctypes.WinDLL("advapi32").ConvertSidToStringSidW(s, ctypes.byref(t)); SID = t.value; log("sandbox", SID)
    log(sh("icacls", java, "/grant", "*S-1-15-2-1:(OI)(CI)RX", "/T", "/Q")[-120:]); log(sh("icacls", work, "/grant", f"*{SID}:(OI)(CI)F", "/T", "/Q")[-120:])
    up = work
    while (up := os.path.dirname(up)) and up != os.path.dirname(up): sh("icacls", up, "/grant", f"*{SID}:(RX)", "/Q")
    log("top of the drive before:", sh("icacls", up)); real_server("named pipes, every folder above it but not the top of the drive", PipeRelay)
    log(sh("icacls", up, "/grant", f"*{SID}:(RX)", "/Q")[-120:])
    # Without the exemption first: what does the sandbox allow by itself?
    log("\n== without a loopback exemption"); sh("CheckNetIsolation", "LoopbackExempt", "-d", "-n=relay.proof"); r = Relay(0, 0); p = Started([exe, "-cp", work, "Tunnel", str(r.port)], work); time.sleep(8); log(p.text()); p.kill()
    r = PipeRelay(0); p = Started([exe, "-cp", work, "Tunnel", r.port], work); log("named pipe without an exemption:", r.up.wait(10)); time.sleep(1); log(p.text()); p.kill()
    j8 = os.path.join(os.environ["JAVA_HOME_8_X64"], "bin", "java.exe"); sh("icacls", os.environ["JAVA_HOME_8_X64"], "/grant", "*S-1-15-2-1:(OI)(CI)RX", "/T", "/Q"); WHO = "S-1-15-2-1"
    r = PipeRelay(0); p = Started([j8, "-cp", work, "Tunnel", r.port], work); log("Java 8, a pipe for every sandboxed app:", r.up.wait(10)); time.sleep(1); log(p.text()); p.kill(); WHO = None
    real_server("named pipes, no exemption", PipeRelay)
    log("\n== with it"); log(sh("CheckNetIsolation", "LoopbackExempt", "-a", f"-p={SID}"))
r = Relay(0, 0); p = Started([exe, "-cp", work, "Tunnel", str(r.port)], work); log("dialled out:", r.up.wait(10)); time.sleep(1); log(p.text()); p.kill()
real_server("tcp", lambda mc: Relay(mc, 0))
one = "203.0.113.5"
log("\n== how much slower")
def echo(port_ready=[]):
    l = socket.create_server(("127.0.0.1", 0)); port_ready.append(l.getsockname()[1])
    while True:
        c, who = l.accept(); c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        def serve(c=c):
            while (d := c.recv(65536)): c.sendall(d)
        threading.Thread(target=serve, daemon=True).start()
ports = []; threading.Thread(target=echo, args=(ports,), daemon=True).start(); time.sleep(.5)
def measure(c):
    c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1); t = []
    for _ in range(2000): s = time.perf_counter(); c.sendall(b"x" * 60); c.recv(60); t.append(time.perf_counter() - s)
    t.sort(); s = time.perf_counter(); size = 200_000_000; threading.Thread(target=lambda: [c.sendall(b"y" * 1_000_000) for _ in range(size // 1_000_000)], daemon=True).start(); n = 0
    while n < size: n += len(c.recv(1 << 20))
    return f"there and back {t[1000] * 1e6:.0f} us, worst 1% {t[1980] * 1e6:.0f} us, {size * 8 / 1e9 / (time.perf_counter() - s):.1f} Gbit/s each way"
log("straight:", measure(socket.create_connection(("127.0.0.1", ports[0])))); u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.bind(("127.0.0.1", 0)); r = Relay(ports[0], u.getsockname()[1]); p = Started([exe, "-cp", work, "Tunnel", str(r.port)], work); r.up.wait(10); time.sleep(.5)
try: log("through the relay:", measure(r.player(one)))
except Exception as e: log("through the relay to a program outside:", repr(e))
if WIN:
    try: pr = PipeRelay(ports[0]); pp = Started([exe, "-cp", work, "Tunnel", pr.port], work); pr.up.wait(10); time.sleep(.5); log("through named pipes:", measure(pr.player(one))); pp.kill()
    except Exception as e: log("through named pipes:", repr(e))
try: t = r.talker(one); t.send(b"voice"); u.settimeout(5); d, who = u.recvfrom(99); u.sendto(b"back", who); log("udp:", d, "seen as", who[0], "answered", t.recv(9))
except Exception as e: log("udp:", repr(e))
p.kill()
