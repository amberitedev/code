"""Reads Minecraft's region files, before 1.13. Everything it cannot read is named, not skipped."""
import glob, os, struct, zlib, gzip
def nbt(b):
    p = 0
    def take(n):
        nonlocal p
        if p + n > len(b): raise ValueError("ends early")
        p += n; return b[p - n:p]
    num = lambda f: struct.unpack(">" + f, take(struct.calcsize(f)))[0]
    text = lambda: take(num("H")).decode("utf-8", "replace")
    def value(t):
        if t in (1, 2, 3, 4, 5, 6): return num("bhiqfd"[t - 1])
        if t == 7: return take(num("i"))
        if t == 8: return text()
        if t == 9: k = num("b"); return [value(k) for _ in range(num("i"))]
        if t == 10:
            d = {}
            while (k := num("b")): name = text(); d[name] = value(k)
            return d
        if t == 11: return struct.unpack(f">{(n := num('i'))}i", take(4 * n))
        if t == 12: return struct.unpack(f">{(n := num('i'))}q", take(8 * n))
        raise ValueError(f"tag {t}")
    if num("b") != 10: raise ValueError("no compound")
    text(); return value(10)
def chunks(world):
    """{(x, z): Level or the error}"""
    all = {}
    for path in glob.glob(os.path.join(world, "region", "r.*.mca")):
        _, rx, rz, _ = os.path.basename(path).split("."); data = open(path, "rb").read()
        if not data: continue
        used = {}
        for i in range(1024):
            at, = struct.unpack(">I", data[i * 4:i * 4 + 4])
            if not at: continue
            key = (int(rx) * 32 + i % 32, int(rz) * 32 + i // 32); start, count = at >> 8, at & 255
            try:
                for s in range(start, start + count):
                    if used.setdefault(s, key) != key: raise ValueError(f"shares a sector with {used[s]}")
                length, kind = struct.unpack(">IB", data[start * 4096:start * 4096 + 5]); body = data[start * 4096 + 5:start * 4096 + 4 + length]
                if len(body) != length - 1: raise ValueError("ends early")
                level = nbt(zlib.decompress(body) if kind == 2 else gzip.decompress(body))["Level"]
                if (level["xPos"], level["zPos"]) != key: raise ValueError(f"is of {level['xPos']}, {level['zPos']}")
                all[key] = level
            except Exception as e: all[key] = f"{type(e).__name__}: {e}"
    return all
def wool(level, x, y, z):
    """The colour of the wool there, or None."""
    for s in level["Sections"]:
        if s["Y"] == y >> 4:
            i = (y & 15) * 256 + (z & 15) * 16 + (x & 15)
            if s["Blocks"][i] != 35: return None
            return s["Data"][i // 2] >> (4 * (i & 1)) & 15
