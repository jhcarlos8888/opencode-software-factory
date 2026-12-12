#!/usr/bin/env python3
"""CLI administrativa de modelos/favoritos/perfiles — Software Factory Native.

Canal de confianza HUMANO: esta CLI la opera el usuario directamente desde su
terminal. Ninguna herramienta MCP ni argumento de modelo puede invocarla ni
sustituirla como fuente de autorización. Los comandos conversacionales solo
CONSULTAN y PREPARAN (estado PREPARADA); la aplicación exige --apply MÁS el
--expect-hash del preview (autorización explícita del operador en terminal,
detecta cambios concurrentes) y solo entonces pasa a APLICADA.

SQLite (BD aislada de Native Edition) es la fuente operativa autoritativa;
el JSON versionado es representación exportable/importable, jamás una segunda
autoridad contradictoria: importación transaccional (BEGIN IMMEDIATE) con
respaldo previo O_EXCL 0600 y reversión explícita. Los favoritos del JSON son
el conjunto COMPLETO (los ausentes se eliminan en la misma transacción); las
asignaciones ausentes del JSON se CONSERVAN (nunca se borran por omisión).

--state-dir debe ser canónico (sin symlinks) y sin solapamiento con el estado
activo de la fábrica original (fail-closed bidireccional, como el ledger).

Subcomandos:
  export --state-dir DIR [--out FILE]
  import --state-dir DIR --file FILE [--apply --expect-hash HASH]
  revert --state-dir DIR --backup FILE   (respaldo dentro del state-dir canónico)
  migrate-from-original [--db PATH] [--out FILE]  (solo lectura WAL-segura)
  catalog --state-dir DIR [--refresh]    (declarado vía CLI oficial, caché; sin inferencia)
  validate --file FILE

Sin credenciales en el JSON. Sin escritura en la fábrica original."""
import argparse, hashlib, json, os, pathlib, re, sqlite3, subprocess, sys, datetime

AGENTS = ("architect", "build", "implementer", "reviewer", "tester", "reverse", "cloud-arbiter")
ENGINES = ("opencode", "claude")
TIERS = ("economy", "balanced", "premium")
PERMISSION_PROFILES = ("read-only", "workspace-write", "approval-required")
PERMISSION_MODES = ("automatic", "manual")
PROFILE_NAMES = ("economic", "balanced", "premium", "custom")
VERSION = 1
ACTIVE_STATE_ROOT = pathlib.Path.home() / ".local" / "state" / "opencode-software-factory"
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+\-]*$")
PROVIDER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-]*$")
SECRET_KEY_RE = re.compile(r"(api[_-]?key|token|secret|password|credential|passwd)", re.I)
BACKUP_RE = re.compile(r"^model-config-backup-[A-Za-z0-9._\-]+\.json$")

def _profile_template(desc):
    # Sin marcadores CAMBIAR_MODELO_*: una plantilla no es una asignación válida.
    return {"description": desc, "assignments": {}}

PROFILES_TEMPLATE = {
    "economic": _profile_template("Plantilla vacía: rellena assignments[agente] con un modelId válido de tus favoritos; NO se aplica automáticamente y un valor vacío significa 'sin cambios'."),
    "balanced": _profile_template("Plantilla vacía: rellena assignments[agente] con un modelId válido de tus favoritos; NO se aplica automáticamente."),
    "premium": _profile_template("Plantilla vacía: rellena assignments[agente] con un modelId válido de tus favoritos; NO se aplica automáticamente."),
    "custom": _profile_template("Perfil personalizado: exporta tus asignaciones vigentes y edítalas."),
}

def canonical_state_dir(raw):
    """Ruta absoluta sin symlinks y sin solapamiento con el estado activo."""
    p = pathlib.Path(os.path.abspath(os.path.expanduser(raw)))
    if not p.exists():
        sys.exit(f"ERROR: --state-dir no existe: {p}")
    real = pathlib.Path(os.path.realpath(p))
    if real != p:
        sys.exit("RECHAZADO: --state-dir contiene enlaces simbólicos; se exige ruta canónica (fail-closed).")
    active = pathlib.Path(os.path.realpath(ACTIVE_STATE_ROOT))
    if p == active or str(p).startswith(str(active) + os.sep) or str(active).startswith(str(p) + os.sep):
        sys.exit("RECHAZADO: --state-dir se solapa con el estado activo de la fábrica; fail-closed.")
    return p

def db_path(state_dir): return os.path.join(str(state_dir), "control-center", "control-center.sqlite")

def require_db(path):
    if pathlib.Path(path).is_symlink() or not os.path.isfile(path):
        sys.exit(f"ERROR: BD no encontrada o insegura: {path} (inicializa el estado con una sesión del plugin)")

def open_ro(path):
    require_db(path)
    return sqlite3.connect(f"file:{path}?mode=ro", uri=True)  # lectura WAL-segura

def valid_model_id(m):
    if not isinstance(m, str) or not (1 <= len(m) <= 128) or any(c.isspace() or ord(c) < 32 for c in m):
        return False
    if m.upper().startswith("CAMBIAR_") or "://" in m or m.startswith(("/", "-", ".")):
        return False
    parts = m.split("/")
    if len(parts) > 2 or any(not MODEL_RE.match(x) for x in parts):
        return False
    return True

def scan_secret_keys(obj, errors, ctx="$"):
    if isinstance(obj, dict):
        for k, v in obj.items():
            if SECRET_KEY_RE.search(str(k)):
                errors.append(f"{ctx}: clave prohibida (sin credenciales): {k}")
            scan_secret_keys(v, errors, f"{ctx}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj): scan_secret_keys(v, errors, f"{ctx}[{i}]")

def validate_payload(data):
    errors = []
    if not isinstance(data, dict): return ["raíz no es objeto"]
    scan_secret_keys(data, errors)
    allowed = {"version", "exportedAt", "source", "notes", "favorites", "assignments", "profiles"}
    extra = set(data) - allowed
    if extra: errors.append(f"claves raíz no permitidas: {sorted(extra)}")
    if data.get("version") != VERSION: errors.append(f"version esperada {VERSION}")
    favorites = data.get("favorites", [])
    assignments = data.get("assignments", [])
    if not isinstance(favorites, list): errors.append("favorites debe ser lista"); favorites = []
    if not isinstance(assignments, list): errors.append("assignments debe ser lista"); assignments = []
    seen_fav = set()
    for i, f in enumerate(favorites):
        if not isinstance(f, dict) or set(f) - {"engine", "provider", "modelId", "tier"}:
            errors.append(f"favorito[{i}] inválido (claves)"); continue
        if f.get("engine") not in ENGINES or f.get("tier") not in TIERS \
           or not isinstance(f.get("provider"), str) or not PROVIDER_RE.match(f.get("provider") or "") \
           or not valid_model_id(f.get("modelId")):
            errors.append(f"favorito[{i}] inválido (engine/provider/modelId/tier)"); continue
        key = (f["engine"], f["provider"], f["modelId"])
        if key in seen_fav: errors.append(f"favorito[{i}] duplicado: {key}")
        seen_fav.add(key)
        if f["engine"] == "opencode" and "/" in f["modelId"] and f["modelId"].split("/")[0] != f["provider"]:
            errors.append(f"favorito[{i}] proveedor/modelo incompatible: {f['modelId']} no pertenece a {f['provider']}")
    seen_asg = set()
    for i, a in enumerate(assignments):
        if not isinstance(a, dict) or set(a) - {"agentId", "engine", "modelId", "permissionMode", "permissionProfile", "enabled"}:
            errors.append(f"asignación[{i}] inválida"); continue
        ok = a.get("agentId") in AGENTS and a.get("engine") in ENGINES and valid_model_id(a.get("modelId")) \
            and a.get("permissionProfile") in PERMISSION_PROFILES \
            and (a.get("permissionMode", "manual") in PERMISSION_MODES) \
            and isinstance(a.get("enabled", True), bool)
        if a.get("engine") == "opencode" and ok and "/" not in a["modelId"]:
            errors.append(f"asignación[{i}] inválida (opencode exige proveedor/modelo, p. ej. opencode-go/<modelo>)"); ok = False
        if not ok:
            errors.append(f"asignación[{i}] inválida"); continue
        if a["agentId"] in seen_asg: errors.append(f"asignación duplicada de {a['agentId']}")
        seen_asg.add(a["agentId"])
    profiles = data.get("profiles")
    if profiles is not None:
        if not isinstance(profiles, dict):
            errors.append("profiles debe ser objeto")
        else:
            for name, prof in profiles.items():
                if name not in PROFILE_NAMES:
                    errors.append(f"perfil[{name}] desconocido"); continue
                if not isinstance(prof, dict) or set(prof) - {"description", "assignments"} or not isinstance(prof.get("assignments", {}), dict):
                    errors.append(f"perfil[{name}] inválido"); continue
                if not isinstance(prof.get("description", ""), str):
                    errors.append(f"perfil[{name}].description inválido")
                for agent, model in prof.get("assignments", {}).items():
                    if agent not in AGENTS or not valid_model_id(model):
                        errors.append(f"perfil[{name}] asignación inválida para {agent}: {model!r} (marcadores CAMBIAR_* no son modelos)")
    return errors

def read_config(conn):
    fav = [{"engine": r[0], "provider": r[1], "modelId": r[2], "tier": r[3]} for r in conn.execute("SELECT engine,provider,model_id,tier FROM favorite_models ORDER BY engine,provider,model_id")]
    asg = [{"agentId": r[0], "engine": r[1], "modelId": r[2], "permissionMode": r[3], "permissionProfile": r[4], "enabled": bool(r[5])} for r in conn.execute("SELECT agent_id,engine,model_id,permission_mode,permission_profile,enabled FROM agent_assignments ORDER BY agent_id")]
    return fav, asg

def config_hash(fav, asg):
    canon = json.dumps({"favorites": fav, "assignments": asg}, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(canon.encode()).hexdigest()

def export_payload(state_dir, profiles=None):
    conn = open_ro(db_path(state_dir)); fav, asg = read_config(conn); conn.close()
    return {"version": VERSION, "exportedAt": datetime.datetime.now().isoformat(), "source": "sqlite-native",
            "favorites": fav, "assignments": asg,
            "profiles": profiles if profiles is not None else json.loads(json.dumps(PROFILES_TEMPLATE)),
            "notes": "Sin credenciales. SQLite aislada permanece autoritativa; JSON exportable/importable. Precedencia: asignaciones SQLite > favoritos (preferencias) > catálogo declarado. Perfiles = plantillas vacías editables, nunca autoaplicadas."}

def emit(payload, out):
    text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    if out:
        fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as fh: fh.write(text)
        print(f"OK: exportado a {out}")
    else:
        sys.stdout.write(text)

def write_backup(state_dir, payload):
    """Respaldo O_EXCL 0600 dentro del state-dir canónico; jamás sobrescribe."""
    stamp = datetime.datetime.now().strftime('%Y%m%dT%H%M%S')
    for n in range(1000):
        name = f"model-config-backup-{stamp}" + (f"-{n}.json" if n else ".json")
        path = pathlib.Path(state_dir) / name
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            continue
        with os.fdopen(fd, "w") as fh:
            fh.write(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
        # O_EXCL+mode en umask restrictivo: forzar 0600 igualmente
        os.chmod(path, 0o600)
        return path
    sys.exit("ERROR: no se pudo crear un respaldo único sin sobrescribir")

def cmd_export(args):
    sd = canonical_state_dir(args.state_dir)
    emit(export_payload(sd), args.out)

def cmd_import(args):
    sd = canonical_state_dir(args.state_dir)
    data = json.loads(pathlib.Path(args.file).read_text())
    errors = validate_payload(data)
    if errors: sys.exit("RECHAZADO (validación):\n- " + "\n- ".join(errors))
    path = db_path(sd); require_db(path)
    conn_ro = open_ro(path); current_fav, current_asg = read_config(conn_ro); conn_ro.close()
    cur_hash = config_hash(current_fav, current_asg)
    new_fav = data.get("favorites", []); new_asg = data.get("assignments", [])
    old_fav = {(f["engine"], f["provider"], f["modelId"]): f for f in current_fav}
    new_fav_m = {(f["engine"], f["provider"], f["modelId"]): f for f in new_fav}
    old_asg = {a["agentId"]: a for a in current_asg}; new_asg_m = {a["agentId"]: a for a in new_asg}
    adds = [f for k, f in new_fav_m.items() if k not in old_fav]; rems = [f for k, f in old_fav.items() if k not in new_fav_m]
    a_adds = [a for k, a in new_asg_m.items() if k not in old_asg or old_asg[k] != a]
    a_rems = [a for k, a in old_asg.items() if k not in new_asg_m]
    print("=== PREVIEW (diff) — estado: PREPARADA (no aplicada) ===")
    print(f"configHash={cur_hash}")
    print(f"Favoritos: +{len(adds)} -{len(rems)} (sin cambios: {len(new_fav_m)-len(adds)}). Los favoritos ausentes del JSON se ELIMINAN al aplicar.")
    for f in adds: print(f"  + {f['engine']}/{f['modelId']} [{f['tier']}]")
    for f in rems: print(f"  - {f['engine']}/{f['modelId']}")
    print(f"Asignaciones: cambios {len(a_adds)}, ausentes-en-JSON conservadas {len(a_rems)} (nunca se eliminan por omisión)")
    for a in a_adds: print(f"  ~ {a['agentId']} -> {a['engine']}/{a['modelId']} ({a.get('permissionProfile')}, {'habilitado' if a.get('enabled', True) else 'deshabilitado'})")
    for a in a_rems: print(f"  = {a['agentId']} (conservada)")
    if not args.apply:
        print("PREVIEW sin --apply: no se escribió nada. Para aplicar (canal humano): import --apply --expect-hash <configHash del preview>.")
        return
    if not args.expect_hash:
        sys.exit("RECHAZADO: --apply exige --expect-hash (hash del preview revisado por el operador); --apply por sí solo no demuestra autorización ni ausencia de cambios concurrentes.")
    if args.expect_hash != cur_hash:
        sys.exit("RECHAZADO (concurrencia): el estado cambió tras el preview (hash distinto); regenera el preview y revisa el diff. No se escribió nada.")
    backup_path = write_backup(sd, export_payload(sd))
    now = datetime.datetime.now().isoformat()
    conn = sqlite3.connect(path, timeout=5)
    try:
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("BEGIN IMMEDIATE")
        fav_now, asg_now = read_config(conn)
        if config_hash(fav_now, asg_now) != args.expect_hash:
            conn.rollback(); sys.exit("RECHAZADO (concurrencia en transacción): el estado cambió; no se escribió nada.")
        conn.execute("DELETE FROM favorite_models")
        for f in new_fav:
            conn.execute("INSERT INTO favorite_models (engine,provider,model_id,tier,updated_at) VALUES (?,?,?,?,?)",
                         (f["engine"], f.get("provider", "opencode-go"), f["modelId"], f["tier"], now))
        for a in new_asg:
            conn.execute("INSERT OR REPLACE INTO agent_assignments (agent_id,engine,model_id,permission_mode,permission_profile,enabled,updated_at) VALUES (?,?,?,?,?,?,?)",
                         (a["agentId"], a["engine"], a["modelId"], a.get("permissionMode", "manual"), a.get("permissionProfile", "read-only"),
                          1 if a.get("enabled", True) else 0, now))
        conn.commit()
    except SystemExit:
        raise
    except Exception:
        conn.rollback(); raise
    finally: conn.close()
    print(f"OK: importación transaccional aplicada (estado: APLICADA). Respaldo previo: {backup_path}")
    print(f"Reversión: python3 native/models.py revert --state-dir {sd} --backup {backup_path.name}")

def cmd_revert(args):
    sd = canonical_state_dir(args.state_dir)
    backup = pathlib.Path(args.backup)
    # El respaldo debe vivir dentro del state-dir canónico, nombre esperado, sin symlinks.
    cand = backup if backup.is_absolute() else sd / backup
    if cand.is_symlink() or not cand.is_file() or not BACKUP_RE.match(cand.name) \
       or pathlib.Path(os.path.realpath(cand)).parent != sd:
        sys.exit("RECHAZADO: --backup debe ser un respaldo model-config-backup-*.json dentro del --state-dir canónico (sin symlinks).")
    data = json.loads(cand.read_text())
    errors = validate_payload(data)
    if errors: sys.exit("Respaldo inválido; no se revierte:\n- " + "\n- ".join(errors))
    path = db_path(sd); require_db(path)
    now = datetime.datetime.now().isoformat()
    conn = sqlite3.connect(path, timeout=5)
    try:
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM favorite_models")
        conn.execute("DELETE FROM agent_assignments")
        for f in data.get("favorites", []):
            conn.execute("INSERT INTO favorite_models (engine,provider,model_id,tier,updated_at) VALUES (?,?,?,?,?)",
                         (f["engine"], f.get("provider", "opencode-go"), f["modelId"], f["tier"], now))
        for a in data.get("assignments", []):
            conn.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_mode,permission_profile,enabled,updated_at) VALUES (?,?,?,?,?,?,?)",
                         (a["agentId"], a["engine"], a["modelId"], a.get("permissionMode", "manual"), a.get("permissionProfile", "read-only"),
                          1 if a.get("enabled", True) else 0, now))
        conn.commit()
    except Exception:
        conn.rollback(); raise
    finally: conn.close()
    print("OK: reversión aplicada (estado: APLICADA; restaurado desde el respaldo).")

def cmd_migrate(args):
    db = args.db or os.path.join(os.path.expanduser("~"), ".local", "state", "opencode-software-factory", "control-center", "control-center.sqlite")
    conn = open_ro(db)
    fav, asg = read_config(conn); conn.close()
    payload = {"version": VERSION, "exportedAt": datetime.datetime.now().isoformat(), "source": "factory-original-read-only",
               "favorites": fav, "assignments": asg,
               "notes": "Migración SOLO lectura de la fábrica original (WAL-segura): únicamente favoritos/asignaciones asignadas; sin sesiones, historiales, credenciales ni grants. Preview con import sin --apply; aplica con --apply --expect-hash."}
    errors = validate_payload(payload)
    if errors: sys.exit("El contenido original no superó la validación:\n- " + "\n- ".join(errors))
    emit(payload, args.out)

def cmd_catalog(args):
    sd = canonical_state_dir(args.state_dir)
    cache = sd / "model-catalog.json"
    if args.refresh or not cache.is_file():
        try:
            result = subprocess.run(["opencode", "models"], capture_output=True, text=True, timeout=30, check=False)
            if result.returncode != 0: sys.exit(f"ERROR: `opencode models` falló (código {result.returncode}).")
            cache.write_text(json.dumps({"fetchedAt": datetime.datetime.now().isoformat(), "kind": "declared-not-probed", "output": result.stdout[:100000]}, indent=2) + "\n")
        except FileNotFoundError:
            sys.exit("ERROR: binario opencode no disponible para el catálogo.")
    data = json.loads(cache.read_text())
    print("Catálogo OpenCode (DECLARADO vía CLI oficial; una entrada NO demuestra cuota/disponibilidad real):")
    print(f"cache: {cache} (fetchedAt {data['fetchedAt']})")
    print(data["output"])

def cmd_validate(args):
    data = json.loads(pathlib.Path(args.file).read_text())
    errors = validate_payload(data)
    if errors: sys.exit("INVÁLIDO:\n- " + "\n- ".join(errors))
    print(f"OK: JSON válido (versión {VERSION}; {len(data.get('favorites', []))} favoritos; {len(data.get('assignments', []))} asignaciones).")

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("export"); p.add_argument("--state-dir", required=True); p.add_argument("--out"); p.set_defaults(fn=cmd_export)
    p = sub.add_parser("import"); p.add_argument("--state-dir", required=True); p.add_argument("--file", required=True); p.add_argument("--apply", action="store_true"); p.add_argument("--expect-hash"); p.set_defaults(fn=cmd_import)
    p = sub.add_parser("revert"); p.add_argument("--state-dir", required=True); p.add_argument("--backup", required=True); p.set_defaults(fn=cmd_revert)
    p = sub.add_parser("migrate-from-original"); p.add_argument("--db"); p.add_argument("--out"); p.set_defaults(fn=cmd_migrate)
    p = sub.add_parser("catalog"); p.add_argument("--state-dir", required=True); p.add_argument("--refresh", action="store_true"); p.set_defaults(fn=cmd_catalog)
    p = sub.add_parser("validate"); p.add_argument("--file", required=True); p.set_defaults(fn=cmd_validate)
    args = ap.parse_args()
    args.fn(args)

if __name__ == "__main__": main()
