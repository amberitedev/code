"""mods.py <mods folder> <slug...>: Forge 1.12.2 mods and what they need, from Modrinth."""
import hashlib, json, os, sys, urllib.parse, urllib.request
folder, *want = sys.argv[1:]; os.makedirs(folder, exist_ok=True); seen = set()
get = lambda u: urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "server-tests"}), timeout=60).read()
while want:
    id = want.pop(); project = json.loads(get(f"https://api.modrinth.com/v2/project/{id}"))
    if project["id"] in seen: continue
    seen.add(project["id"]); v = json.loads(get(f"https://api.modrinth.com/v2/project/{id}/version?" + urllib.parse.urlencode({"loaders": '["forge"]', "game_versions": '["1.12.2"]'})))[0]
    f = next((f for f in v["files"] if f["primary"]), v["files"][0]); b = get(f["url"]); assert hashlib.sha1(b).hexdigest() == f["hashes"]["sha1"]
    open(os.path.join(folder, os.path.basename(f["filename"])), "wb").write(b); print(project["slug"], v["version_number"], len(b)); want += [d["project_id"] for d in v["dependencies"] if d["dependency_type"] == "required" and d["project_id"]]
