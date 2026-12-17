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
import argparse, hashlib, json, os, pathlib, re, secrets, sqlite3, subprocess, sys, datetime, shutil, tempfile, time, urllib.request, urllib.error, decimal, contextlib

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
SECRET_KEY_RE = re.compile(r"(api[_-]?key|access[_-]?token|auth[_-]?token|^token$|secret|password|credential|passwd)", re.I)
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
    """Canónica COMPLETA: state-dir (ya verificado) + cada componente intermedio
    y el archivo deben existir sin symlinks y realpath == ruta construida."""
    p = pathlib.Path(path)
    if p.is_symlink() or not p.is_file():
        sys.exit(f"ERROR: BD no encontrada o insegura: {path} (inicializa el estado con una sesión del plugin)")
    probe = p
    while str(probe) != str(probe.parent):
        if probe.is_symlink():
            sys.exit(f"RECHAZADO: componente con enlace simbólico en la ruta SQLite: {probe}")
        probe = probe.parent
    if pathlib.Path(os.path.realpath(p)) != p:
        sys.exit("RECHAZADO: la ruta SQLite no es canónica (realpath difiere); fail-closed.")

def open_ro(path):
    require_db(path)
    return sqlite3.connect(f"file:{path}?mode=ro", uri=True)  # lectura WAL-segura

SEG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-]*$")
VARIANT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-]*$")

def valid_model_id(m):
    """Identificador multiproveedor: [proveedor/].../modelo[:variante].
    Ej.: glm-5.3 | opencode-go/deepseek-v4.1-flash | openrouter/meta/muse-ember-1.1:free
         groq/openai/gpt-oss-120b | nvidia/z-ai/glm-5.3-flash
    Rechaza URLs, traversal, segmentos vacíos/., shell metachars y marcadores."""
    if not isinstance(m, str) or not (1 <= len(m) <= 200) or any(c.isspace() or ord(c) < 32 for c in m):
        return False
    if m.upper().startswith("CAMBIAR_") or "://" in m or m.startswith(("/", "-", ".")) or m.endswith(("/", ":")):
        return False
    if any(x in m for x in ("..", "\\", "$", "`", ";", "|", "&", "<", ">", "'", '"', "(", ")", "*", "?", "#", "@", " ")):
        return False
    parts = m.split("/")
    if not (1 <= len(parts) <= 4) or any(not p for p in parts):
        return False
    for i, p in enumerate(parts):
        if ":" in p:
            if i != len(parts) - 1 or p.count(":") != 1: return False
            base, variant = p.split(":")
            if not SEG_RE.match(base) or not VARIANT_RE.match(variant): return False
        elif not SEG_RE.match(p):
            return False
    return True

def provider_prefix(m):
    return m.split("/")[0] if isinstance(m, str) and "/" in m else None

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
    allowed = {"version", "exportedAt", "source", "notes", "favorites", "assignments", "profiles", "providers", "models", "agentPrefs"}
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
        # En favoritos el modelId es relativo al proveedor (puede contener '/'
        # internos, p. ej. groq + openai/gpt-oss-120b); la propiedad exacta
        # proveedor→exactId se exige en el registro router_models, no aquí.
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
    # --- Registro FAMR: proveedores / modelos / preferencias por agente ---
    providers = data.get("providers", []); models = data.get("models", []); prefs = data.get("agentPrefs", [])
    if not isinstance(providers, list): errors.append("providers debe ser lista"); providers = []
    if not isinstance(models, list): errors.append("models debe ser lista"); models = []
    if not isinstance(prefs, list): errors.append("agentPrefs debe ser lista"); prefs = []
    CONNREF_RE = re.compile(r"^[A-Za-z][A-Za-z0-9._\-]*(:[A-Za-z0-9_][A-Za-z0-9._\-]{0,80})?$")
    prov_ids = set()
    for i, pv in enumerate(providers):
        if not isinstance(pv, dict) or set(pv) - {"providerId", "harness", "displayName", "kind", "privacy", "connectionRef", "enabled", "notes"}:
            errors.append(f"provider[{i}] inválido"); continue
        ok = isinstance(pv.get("providerId"), str) and bool(PROVIDER_RE.match(pv.get("providerId") or "")) and len(pv.get("providerId") or "") <= 64 \
            and pv.get("harness", "opencode") in ("opencode", "claude", "any") and pv.get("kind") in ("subscription", "free", "local", "other") \
            and pv.get("privacy", "cloud") in ("local", "cloud") and isinstance(pv.get("enabled", False), bool)
        cref = pv.get("connectionRef")
        if cref is not None and (not isinstance(cref, str) or not CONNREF_RE.match(cref) or "sk-" in cref):
            errors.append(f"provider[{i}] connectionRef inválido (solo referencia, jamás un secreto)"); ok = False
        if not ok: errors.append(f"provider[{i}] inválido"); continue
        if pv["providerId"] in prov_ids: errors.append(f"provider[{i}] duplicado")
        prov_ids.add(pv["providerId"])
    seen_models = set()
    for i, md in enumerate(models):
        if not isinstance(md, dict) or set(md) - {"providerId", "modelId", "exactId", "capabilities", "costClass", "costInputPer1M", "costOutputPer1M", "quotaKind", "quota", "status", "cooldownUntil", "eligibility"}:
            errors.append(f"model[{i}] inválido"); continue
        ok = isinstance(md.get("providerId"), str) and valid_model_id(md.get("modelId")) and valid_model_id(md.get("exactId")) \
            and md.get("costClass") in ("free", "known", "unknown", "subscription") and md.get("quotaKind", "unknown") in ("known", "unknown", "exhausted") \
            and md.get("status", "active") in ("active", "cooldown", "disabled") \
            and isinstance(md.get("capabilities", {}), dict)
        if ok and provider_prefix(md["exactId"]) != md["providerId"]:
            errors.append(f"model[{i}] exactId no pertenece al proveedor {md['providerId']}"); ok = False
        if ok:
            for k in ("costInputPer1M", "costOutputPer1M"):
                v = md.get(k)
                if v is not None and (isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0):
                    errors.append(f"model[{i}].{k} inválido"); ok = False
            if md.get("costClass") == "unknown" and (md.get("costInputPer1M") is not None or md.get("costOutputPer1M") is not None):
                errors.append(f"model[{i}] coste desconocido no admite precio declarado"); ok = False
            elig = md.get("eligibility", {})
            _elig_keys = {"toolsVerified", "privacyReviewed", "termsReviewed", "priceVerifiedAt", "priceExpiresAt", "quotaVerifiedAt", "quotaExpiresAt", "additionalBillingBlocked", "productionDataAllowed", "trainsOnData", "evaluationOnly"}
            def _valid_date(v):
                if not isinstance(v, str): return False
                try:
                    datetime.datetime.fromisoformat(v.replace("Z", "+00:00")); return bool(re.match(r"^\d{4}-\d{2}-\d{2}", v))
                except ValueError: return False
            if not isinstance(elig, dict) or set(elig) - _elig_keys or any(k in elig and not isinstance(elig[k], bool) for k in ("toolsVerified", "privacyReviewed", "termsReviewed", "additionalBillingBlocked", "productionDataAllowed", "trainsOnData", "evaluationOnly")) or any(k in elig and not _valid_date(elig[k]) for k in ("priceVerifiedAt", "priceExpiresAt", "quotaVerifiedAt", "quotaExpiresAt")):
                errors.append(f"model[{i}].eligibility inválido"); ok = False
            cc = md.get("costClass")
            if cc == "subscription" and (not elig.get("quotaVerifiedAt") or elig.get("additionalBillingBlocked") is not True):
                errors.append(f"model[{i}] costClass=subscription exige cuota verificada y sin facturación adicional (eligibility.quotaVerifiedAt + additionalBillingBlocked=true)"); ok = False
            if cc in ("free", "subscription") and not elig.get("priceVerifiedAt"):
                errors.append(f"model[{i}] costClass={cc} exige eligibility.priceVerifiedAt (verificación del operador, no del catálogo)"); ok = False
            if cc == "known" and (md.get("costInputPer1M") is None or md.get("costOutputPer1M") is None):
                errors.append(f"model[{i}] costClass=known exige ambos precios"); ok = False
            if cc == "subscription" and (md.get("costInputPer1M") not in (None, 0) or md.get("costOutputPer1M") not in (None, 0)):
                errors.append(f"model[{i}] subscription = incluido en el plan, sin precio marginal"); ok = False
            if md.get("quotaKind") == "known" and not isinstance(md.get("quota"), dict):
                errors.append(f"model[{i}] quotaKind=known exige objeto quota"); ok = False
            if md.get("quota") is not None and not isinstance(md.get("quota"), dict):
                errors.append(f"model[{i}].quota inválido"); ok = False
        if not ok: errors.append(f"model[{i}] inválido"); continue
        key = (md["providerId"], md["modelId"])
        if key in seen_models: errors.append(f"model[{i}] duplicado")
        seen_models.add(key)
    seen_prefs = set()
    for i, pf in enumerate(prefs):
        if not isinstance(pf, dict) or set(pf) - {"agentId", "preferredEngine", "preferredModels", "minCapabilities", "budget", "privacyRequired", "providerPolicy", "allowProviderChange", "allowEngineChange", "ranking"}:
            errors.append(f"agentPref[{i}] inválido"); continue
        ok = pf.get("agentId") in AGENTS and pf.get("preferredEngine") in ENGINES \
            and isinstance(pf.get("preferredModels", []), list) and all(valid_model_id(x) for x in pf.get("preferredModels", [])) \
            and isinstance(pf.get("minCapabilities", {}), dict) and isinstance(pf.get("budget", {}), dict) \
            and pf.get("privacyRequired", "cloud") in ("local", "cloud") \
            and pf.get("providerPolicy", "subscription+free") in ("subscription-only", "subscription+free", "free-only", "local-only", "custom") \
            and isinstance(pf.get("allowProviderChange", True), bool) and isinstance(pf.get("allowEngineChange", False), bool) and pf.get("ranking", "provider-first") in ("provider-first", "agent-preferred-first")
        if ok:
            b = pf.get("budget", {})
            if set(b) - {"maxTokensPerRun", "maxCostMicrounits"} or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 for v in b.values()):
                errors.append(f"agentPref[{i}].budget inválido"); ok = False
        if not ok: errors.append(f"agentPref[{i}] inválido"); continue
        if pf["agentId"] in seen_prefs: errors.append(f"agentPref[{i}] duplicado")
        seen_prefs.add(pf["agentId"])
    return errors

def read_config(conn):
    fav = [{"engine": r[0], "provider": r[1], "modelId": r[2], "tier": r[3]} for r in conn.execute("SELECT engine,provider,model_id,tier FROM favorite_models ORDER BY engine,provider,model_id")]
    asg = [{"agentId": r[0], "engine": r[1], "modelId": r[2], "permissionMode": r[3], "permissionProfile": r[4], "enabled": bool(r[5])} for r in conn.execute("SELECT agent_id,engine,model_id,permission_mode,permission_profile,enabled FROM agent_assignments ORDER BY agent_id")]
    return fav, asg

REGISTRY_DDL = [
    "CREATE TABLE IF NOT EXISTS model_profiles (name TEXT PRIMARY KEY CHECK (name IN ('economic','balanced','premium','custom')), payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL CHECK (kind IN ('subscription','free','local','other')), privacy TEXT NOT NULL DEFAULT 'cloud' CHECK (privacy IN ('local','cloud')), connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'unknown' CHECK (cost_class IN ('free','known','unknown','subscription')), eligibility_json TEXT NOT NULL DEFAULT '{}', cost_input_per_1m REAL, cost_output_per_1m REAL, quota_kind TEXT NOT NULL DEFAULT 'unknown' CHECK (quota_kind IN ('known','unknown','exhausted')), quota_json TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cooldown','disabled')), cooldown_until TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id))",
    "CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key))",
    "CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','settled_unknown','released')), consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT)",
    "CREATE TABLE IF NOT EXISTS router_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, decision_id INTEGER, provider_id TEXT NOT NULL, model_id TEXT NOT NULL, error_kind TEXT NOT NULL, http_status INTEGER, retry_after_seconds INTEGER, side_effects INTEGER NOT NULL DEFAULT 0, consumption_json TEXT, created_at TEXT NOT NULL)",
]

def table_exists(conn, name):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None

def read_profiles(conn):
    if not table_exists(conn, "model_profiles"): return None
    rows = conn.execute("SELECT name,payload_json FROM model_profiles").fetchall()
    if not rows: return None
    return {n: json.loads(j) for n, j in rows}

def read_registry(conn):
    out = {"providers": [], "models": [], "agentPrefs": []}
    if table_exists(conn, "router_providers"):
        out["providers"] = [{"providerId": r[0], "harness": r[1], "displayName": r[2], "kind": r[3], "privacy": r[4], "connectionRef": r[5], "enabled": bool(r[6]), "notes": r[7]} for r in conn.execute("SELECT provider_id,harness,display_name,kind,privacy,connection_ref,enabled,notes FROM router_providers ORDER BY provider_id")]
    if table_exists(conn, "router_models"):
        _cols = {r[1] for r in conn.execute("PRAGMA table_info(router_models)")}
        _elig = "eligibility_json" if "eligibility_json" in _cols else "'{}'"
        out["models"] = [{"providerId": r[0], "modelId": r[1], "exactId": r[2], "capabilities": json.loads(r[3]), "costClass": r[4], "costInputPer1M": r[5], "costOutputPer1M": r[6], "quotaKind": r[7], "quota": json.loads(r[8]) if r[8] else None, "status": r[9], "cooldownUntil": r[10], "eligibility": json.loads(r[11]) if r[11] else {}} for r in conn.execute(f"SELECT provider_id,model_id,exact_id,capabilities_json,cost_class,cost_input_per_1m,cost_output_per_1m,quota_kind,quota_json,status,cooldown_until,{_elig} FROM router_models ORDER BY provider_id,model_id")]
    if table_exists(conn, "router_agent_prefs"):
        out["agentPrefs"] = [{"agentId": r[0], **json.loads(r[1])} for r in conn.execute("SELECT agent_id,payload_json FROM router_agent_prefs ORDER BY agent_id")]
    return out

def config_hash(fav, asg, profiles=None, registry=None):
    canon = json.dumps({"favorites": fav, "assignments": asg, "profiles": profiles, "registry": registry}, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(canon.encode()).hexdigest()

def proposal_hash(data):
    """Hash del CONTENIDO EXACTO de la propuesta revisada (autorización ≠ solo concurrencia)."""
    canon_obj = {"favorites": data.get("favorites", []), "assignments": data.get("assignments", []),
                 "profiles": data.get("profiles"), "providers": data.get("providers", []),
                 "models": data.get("models", []), "agentPrefs": data.get("agentPrefs", [])}
    canon = json.dumps(canon_obj, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(canon.encode()).hexdigest()

def export_payload(state_dir, profiles=None):
    conn = open_ro(db_path(state_dir)); fav, asg = read_config(conn)
    stored_profiles = read_profiles(conn); registry = read_registry(conn); conn.close()
    return {"version": VERSION, "exportedAt": datetime.datetime.now().isoformat(), "source": "sqlite-native",
            "favorites": fav, "assignments": asg,
            "profiles": profiles if profiles is not None else (stored_profiles if stored_profiles is not None else json.loads(json.dumps(PROFILES_TEMPLATE))),
            "providers": registry["providers"], "models": registry["models"], "agentPrefs": registry["agentPrefs"],
            "notes": "Sin credenciales (connectionRef es solo una referencia). SQLite aislada permanece autoritativa; JSON exportable/importable. Precedencia: asignaciones SQLite > favoritos > catálogo declarado; el Router FAMR resuelve entre el registro SOLO con autorización humana (apply con hash de estado + hash de propuesta). Perfiles persistidos si existen; nunca autoaplicados."}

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

def ensure_registry_schema(conn):
    """Migra router_models si el CHECK antiguo no admite 'subscription' (copia segura)."""
    row = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='router_models'").fetchone()
    if row and "'subscription'" not in (row[0] or ""):
        cols = {r[1] for r in conn.execute("PRAGMA table_info(router_models)")}
        conn.execute("ALTER TABLE router_models RENAME TO router_models_old_famr1")
        conn.execute("CREATE TABLE router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'unknown' CHECK (cost_class IN ('free','known','unknown','subscription')), eligibility_json TEXT NOT NULL DEFAULT '{}', cost_input_per_1m REAL, cost_output_per_1m REAL, quota_kind TEXT NOT NULL DEFAULT 'unknown' CHECK (quota_kind IN ('known','unknown','exhausted')), quota_json TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cooldown','disabled')), cooldown_until TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id))")
        have_elig = "eligibility_json" in cols
        conn.execute(f"INSERT INTO router_models (provider_id,model_id,exact_id,capabilities_json,cost_class,eligibility_json,cost_input_per_1m,cost_output_per_1m,quota_kind,quota_json,status,cooldown_until,updated_at) SELECT provider_id,model_id,exact_id,capabilities_json,cost_class,{'eligibility_json' if have_elig else chr(39)+chr(39)},cost_input_per_1m,cost_output_per_1m,quota_kind,quota_json,status,cooldown_until,updated_at FROM router_models_old_famr1")
        conn.execute("DROP TABLE router_models_old_famr1")

def apply_payload(conn, data, now, replace_assignments=False):
    """Escritura transaccional (el llamador abre BEGIN IMMEDIATE). Favoritos y,
    si vienen en el payload, perfiles/proveedores/modelos/prefs son conjuntos
    completos; asignaciones solo se reemplazan en revert (replace_assignments)."""
    ensure_registry_schema(conn)
    for ddl in REGISTRY_DDL: conn.execute(ddl)
    conn.execute("DELETE FROM favorite_models")
    for f in data.get("favorites", []):
        conn.execute("INSERT INTO favorite_models (engine,provider,model_id,tier,updated_at) VALUES (?,?,?,?,?)",
                     (f["engine"], f.get("provider", "opencode-go"), f["modelId"], f["tier"], now))
    if replace_assignments: conn.execute("DELETE FROM agent_assignments")
    for a in data.get("assignments", []):
        conn.execute("INSERT OR REPLACE INTO agent_assignments (agent_id,engine,model_id,permission_mode,permission_profile,enabled,updated_at) VALUES (?,?,?,?,?,?,?)",
                     (a["agentId"], a["engine"], a["modelId"], a.get("permissionMode", "manual"), a.get("permissionProfile", "read-only"),
                      1 if a.get("enabled", True) else 0, now))
    if data.get("profiles") is not None:
        conn.execute("DELETE FROM model_profiles")
        for name, prof in data["profiles"].items():
            conn.execute("INSERT INTO model_profiles (name,payload_json,updated_at) VALUES (?,?,?)", (name, json.dumps(prof, ensure_ascii=False), now))
    if "providers" in data:
        conn.execute("DELETE FROM router_providers")
        for pv in data.get("providers", []):
            conn.execute("INSERT INTO router_providers (provider_id,harness,display_name,kind,privacy,connection_ref,enabled,notes,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                         (pv["providerId"], pv.get("harness", "opencode"), pv.get("displayName"), pv["kind"], pv.get("privacy", "cloud"), pv.get("connectionRef"), 1 if pv.get("enabled", False) else 0, pv.get("notes"), now))
    if "models" in data:
        conn.execute("DELETE FROM router_models")
        for md in data.get("models", []):
            conn.execute("INSERT INTO router_models (provider_id,model_id,exact_id,capabilities_json,cost_class,eligibility_json,cost_input_per_1m,cost_output_per_1m,quota_kind,quota_json,status,cooldown_until,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                         (md["providerId"], md["modelId"], md["exactId"], json.dumps(md.get("capabilities", {}), ensure_ascii=False), md.get("costClass", "unknown"), json.dumps(md.get("eligibility", {}), ensure_ascii=False), md.get("costInputPer1M"), md.get("costOutputPer1M"), md.get("quotaKind", "unknown"), json.dumps(md["quota"], ensure_ascii=False) if md.get("quota") is not None else None, md.get("status", "active"), md.get("cooldownUntil"), now))
    if "agentPrefs" in data:
        conn.execute("DELETE FROM router_agent_prefs")
        for pf in data.get("agentPrefs", []):
            body = {k: v for k, v in pf.items() if k != "agentId"}
            conn.execute("INSERT INTO router_agent_prefs (agent_id,payload_json,updated_at) VALUES (?,?,?)", (pf["agentId"], json.dumps(body, ensure_ascii=False), now))

def cmd_export(args):
    sd = canonical_state_dir(args.state_dir)
    emit(export_payload(sd), args.out)

def cmd_import(args):
    sd = canonical_state_dir(args.state_dir)
    data = json.loads(pathlib.Path(args.file).read_text())
    errors = validate_payload(data)
    if errors: sys.exit("RECHAZADO (validación):\n- " + "\n- ".join(errors))
    path = db_path(sd); require_db(path)
    conn_ro = open_ro(path); current_fav, current_asg = read_config(conn_ro)
    cur_profiles = read_profiles(conn_ro); cur_registry = read_registry(conn_ro); conn_ro.close()
    cur_hash = config_hash(current_fav, current_asg, cur_profiles, cur_registry)
    prop_hash = proposal_hash(data)
    new_fav = data.get("favorites", []); new_asg = data.get("assignments", [])
    old_fav = {(f["engine"], f["provider"], f["modelId"]): f for f in current_fav}
    new_fav_m = {(f["engine"], f["provider"], f["modelId"]): f for f in new_fav}
    old_asg = {a["agentId"]: a for a in current_asg}; new_asg_m = {a["agentId"]: a for a in new_asg}
    adds = [f for k, f in new_fav_m.items() if k not in old_fav]; rems = [f for k, f in old_fav.items() if k not in new_fav_m]
    a_adds = [a for k, a in new_asg_m.items() if k not in old_asg or old_asg[k] != a]
    a_rems = [a for k, a in old_asg.items() if k not in new_asg_m]
    print("=== PREVIEW (diff) — estado: PREPARADA (no aplicada) ===")
    print(f"configHash={cur_hash}")
    print(f"proposalHash={prop_hash}  (hash del contenido EXACTO revisado; aplicar exige AMBOS hashes)")
    print(f"Favoritos: +{len(adds)} -{len(rems)} (sin cambios: {len(new_fav_m)-len(adds)}). Los favoritos ausentes del JSON se ELIMINAN al aplicar.")
    for f in adds: print(f"  + {f['engine']}/{f['modelId']} [{f['tier']}]")
    for f in rems: print(f"  - {f['engine']}/{f['modelId']}")
    print(f"Asignaciones: cambios {len(a_adds)}, ausentes-en-JSON conservadas {len(a_rems)} (nunca se eliminan por omisión)")
    for a in a_adds: print(f"  ~ {a['agentId']} -> {a['engine']}/{a['modelId']} ({a.get('permissionProfile')}, {'habilitado' if a.get('enabled', True) else 'deshabilitado'})")
    for a in a_rems: print(f"  = {a['agentId']} (conservada)")
    if not args.apply:
        print("PREVIEW sin --apply: no se escribió nada. Para aplicar (canal humano): import --apply --expect-hash <configHash> --expect-proposal-hash <proposalHash>.")
        return
    if not args.expect_hash or not args.expect_proposal_hash:
        sys.exit("RECHAZADO: --apply exige --expect-hash (estado) Y --expect-proposal-hash (contenido exacto revisado); ninguno por sí solo es autorización.")
    if args.expect_hash != cur_hash:
        sys.exit("RECHAZADO (concurrencia): el estado cambió tras el preview (hash distinto); regenera el preview y revisa el diff. No se escribió nada.")
    if args.expect_proposal_hash != prop_hash:
        sys.exit("RECHAZADO (propuesta alterada): el archivo ya no coincide byte a byte (canónico) con el revisado; regenera el preview. No se escribió nada.")
    backup_path = write_backup(sd, export_payload(sd))
    now = datetime.datetime.now().isoformat()
    conn = sqlite3.connect(path, timeout=5)
    try:
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("BEGIN IMMEDIATE")
        fav_now, asg_now = read_config(conn)
        if config_hash(fav_now, asg_now, read_profiles(conn), read_registry(conn)) != args.expect_hash:
            conn.rollback(); sys.exit("RECHAZADO (concurrencia en transacción): el estado cambió; no se escribió nada.")
        apply_payload(conn, data, now)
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
        apply_payload(conn, data, now, replace_assignments=True)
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

CATALOG_HEALTH_TTL = 21600
CATALOG_HEALTH_FILE = "model-catalog-health.json"
CATALOG_PROVIDERS = ("opencode-go", "opencode", "groq", "openrouter", "nvidia")
def opencode_cli():
    # Prefer PATH for explicit installations/fixtures, then the official home binary.
    path = shutil.which("opencode")
    fallback = pathlib.Path.home() / ".opencode/bin/opencode"
    if path: return path
    if fallback.is_file() and os.access(fallback, os.X_OK): return str(fallback)
    raise FileNotFoundError("opencode")

def catalog_identifier(value):
    # Read-only discovery includes provider aliases (~vendor/model). Do not
    # relax the stricter administrative valid_model_id() for execution.
    return isinstance(value, str) and len(value) <= 240 and bool(re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9._+\-]*(?:/~?[A-Za-z0-9][A-Za-z0-9._+\-]*){1,3}(?::[A-Za-z0-9][A-Za-z0-9._\-]*)?", value))

def parse_cli_catalog(output):
    groups = {p: {} for p in CATALOG_PROVIDERS}
    for line in output.splitlines():
        exact = line.strip()
        if not catalog_identifier(exact): continue
        provider = exact.split("/", 1)[0]
        if provider in groups: groups[provider][exact] = {"price": "unknown", "toolsDeclared": None}
    return groups

def parse_public_openrouter(payload):
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list) or not rows or payload.get("has_more") or payload.get("next"): raise ValueError("empty, partial or invalid catalog")
    models = {}
    for row in rows:
        if not isinstance(row, dict): raise ValueError("invalid model row")
        exact = "openrouter/" + str(row.get("id", ""))
        if not catalog_identifier(exact) or exact in models: raise ValueError("invalid or duplicate model identifier")
        pricing = row.get("pricing") or {}
        price = "unknown"
        try:
            a, b = (decimal.Decimal(str(pricing[k])) for k in ("prompt", "completion"))
            if a.is_finite() and b.is_finite() and a >= 0 and b >= 0:
                price = "zero-text" if a == b == 0 else "nonzero-text"
        except (KeyError, TypeError, decimal.InvalidOperation): pass
        tools = row.get("supported_parameters")
        models[exact] = {"price": price, "toolsDeclared": "tools" in tools if isinstance(tools, list) else None}
    return models

def safe_catalog_read(sd):
    p = sd / CATALOG_HEALTH_FILE
    if not p.is_file() or p.is_symlink(): return {"version": 1, "sources": {}, "errors": {}}
    try:
        if p.stat().st_size > 2_000_000 or p.stat().st_mode & 0o077: raise ValueError()
        v = json.loads(p.read_text())
        if v.get("version") != 1 or not isinstance(v.get("sources"), dict): raise ValueError()
        for k, source in v["sources"].items():
            if k not in {"cli:"+p for p in CATALOG_PROVIDERS} | {"public:openrouter"} or not isinstance(source,dict) or not isinstance(source.get("models"),dict): raise ValueError()
            if not all(catalog_identifier(m) and isinstance(value,dict) for m,value in source["models"].items()): raise ValueError()
        return v
    except (ValueError, OSError, TypeError, AttributeError):
        return {"version": 1, "sources": {}, "errors": {"cache": "invalid"}}

def source_fresh(source, now):
    ts = source.get("checkedAt")
    return isinstance(ts, (int, float)) and not isinstance(ts, bool) and 0 <= now-ts <= CATALOG_HEALTH_TTL

def collect_catalog_health(sd):
    snapshot = safe_catalog_read(sd); errors = {}; sources = snapshot["sources"]
    try:
        r = subprocess.run([opencode_cli(), "models"], capture_output=True, text=True, timeout=15, check=True)
        if len(r.stdout) > 1_000_000: raise ValueError("catalog too large")
        groups = parse_cli_catalog(r.stdout)
        if not any(groups.values()): raise ValueError("empty catalog")
        for provider, models in groups.items():
            if models: sources["cli:"+provider] = {"checkedAt": time.time(), "models": models}
            else: errors["cli:"+provider] = "provider-not-listed"
    except (OSError, ValueError, subprocess.SubprocessError) as e:
        errors["opencode-cli"] = type(e).__name__
    try:
        # Public, fixed endpoint: no user keys, no inference, no private project data.
        req = urllib.request.Request("https://openrouter.ai/api/v1/models", headers={"Accept":"application/json", "User-Agent":"SoftwareFactory/catalog-health"})
        with urllib.request.urlopen(req, timeout=10) as r:
            if r.status != 200: raise ValueError("HTTP status")
            body = r.read(8_000_001)
            if len(body) > 8_000_000: raise ValueError("catalog too large")
        models = parse_public_openrouter(json.loads(body))
        sources["public:openrouter"] = {"checkedAt": time.time(), "models": models}
    except (OSError, ValueError, TypeError, urllib.error.URLError) as e:
        errors["public:openrouter"] = type(e).__name__
    snapshot = {"version":1,"sources":sources,"errors":errors}
    # Atomic private cache; failed fetch never invents absence or erases last good observation.
    fd, tmp = tempfile.mkstemp(prefix=".catalog-health-", dir=sd)
    try:
        with os.fdopen(fd, "w") as f: json.dump(snapshot, f, ensure_ascii=False, separators=(",",":"))
        os.replace(tmp, sd / CATALOG_HEALTH_FILE)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)
    return snapshot

def observe_exact(exact, sources, now):
    provider, _, model = exact.partition("/")
    if not model: return {"status":"unresolved-identifier","source":None,"price":"unknown"}
    # Only provider namespace aliases, NEVER silently change a model suffix.
    declared = "opencode-go/"+model if provider=="opencode-go-claude" else exact
    source_id = "public:openrouter" if provider=="openrouter" and source_fresh(sources.get("public:openrouter",{}), now) else "cli:"+("opencode-go" if provider=="opencode-go-claude" else provider)
    source = sources.get(source_id, {})
    if not source_fresh(source, now):
        return {"status":"unobserved-or-stale","source":source_id,"price":"unknown"}
    models = source.get("models", {})
    item = models.get(declared)
    return {"status":"listed" if item is not None else "not-listed","source":source_id,"observedExactId":declared,
            "price":item.get("price","unknown") if item else "unknown","toolsDeclared":item.get("toolsDeclared") if item else None}

def catalog_health_report(sd, snapshot):
    now=time.time(); sources=snapshot["sources"]
    with contextlib.closing(open_ro(db_path(sd))) as c:
        favorites, assignments = read_config(c); reg=read_registry(c); profiles=read_profiles(c) or {}
    registry={m["exactId"]:m for m in reg["models"]}
    uses={}
    def add(exact, label):
        if isinstance(exact,str): uses.setdefault(exact, []).append(label)
    for m in reg["models"]: add(m["exactId"], "registry")
    for f in favorites:
        add(f["provider"]+"/"+f["modelId"], "favorite:"+f["engine"])
    for a in assignments: add(a["modelId"], "assignment:"+a["agentId"])
    for pref in reg["agentPrefs"]:
        for exact in pref.get("preferredModels",[]): add(exact,"preference:"+pref["agentId"])
    for name, profile in profiles.items():
        for agent, exact in profile.get("assignments",{}).items(): add(exact,"profile:"+name+":"+agent)
    rows=[]
    for exact, refs in sorted(uses.items()):
        obs=observe_exact(exact,sources,now); m=registry.get(exact)
        if m and m["costClass"]=="free" and obs["price"]=="nonzero-text": obs["status"]="price-conflict"
        rows.append({"exactId":exact,"uses":sorted(set(refs)),"registryStatus":m["status"] if m else None,
                     "quotaKind":m["quotaKind"] if m else "unknown","toolsVerified":(m or {}).get("eligibility",{}).get("toolsVerified",False),**obs})
    alerts=[r for r in rows if r["status"] in ("not-listed","price-conflict","unresolved-identifier") and r["registryStatus"]!="disabled"]
    public=sources.get("public:openrouter",{})
    free_candidates=[{"exactId":k,"toolsDeclared":v.get("toolsDeclared"),"registered":k in registry,
                      "toolsVerified":registry.get(k,{}).get("eligibility",{}).get("toolsVerified",False)}
                     for k,v in sorted(public.get("models",{}).items()) if v.get("price")=="zero-text"] if source_fresh(public,now) else []
    return {"openrouterZeroTextPriceCandidates":free_candidates,"sources":{k:{"fresh":source_fresh(v,now),"count":len(v.get("models",{})),"checkedAt":v.get("checkedAt")} for k,v in sources.items()},
            "errors":snapshot.get("errors",{}),"alerts":alerts,"models":rows,
            "note":"Catálogo declarado ≠ cuota, autorización, herramientas verificadas ni retiro definitivo. No se cambian asignaciones. Alias y variantes de pago no se sustituyen automáticamente."}

def cmd_catalog_health(args):
    sd=canonical_state_dir(args.state_dir); require_db(db_path(sd))
    snapshot=collect_catalog_health(sd) if args.refresh else safe_catalog_read(sd)
    report=catalog_health_report(sd,snapshot)
    if args.summary:
        print("Catálogos FAMR:",", ".join(k+"="+str(v["count"])+("" if v["fresh"] else " (vencido)") for k,v in report["sources"].items()) or "sin observaciones; ejecuta factory-claude models refresh")
        for a in report["alerts"]:
            print("AVISO MODELO:",a["exactId"],a["status"],"—",", ".join(a["uses"]))
        if report["errors"]: print("Observaciones incompletas:",", ".join(report["errors"]))
        if any(not v["fresh"] for v in report["sources"].values()): print("AVISO: catálogos vencidos; ejecuta factory-claude models refresh.")
        if report["alerts"]: print("Consulta /factory:models y /factory:router; cambios permanentes solo por CLI humana.")
    else:
        if args.list_catalogs or args.provider:
            report["catalogs"]={k:sorted(v.get("models",{})) for k,v in snapshot["sources"].items() if not args.provider or k.endswith(":"+args.provider)}
        print(json.dumps(report,ensure_ascii=False,indent=2))

def cmd_catalog(args):
    sd = canonical_state_dir(args.state_dir)
    cache = sd / "model-catalog.json"
    if args.refresh or not cache.is_file():
        try:
            result = subprocess.run([opencode_cli(), "models"], capture_output=True, text=True, timeout=30, check=False)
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

def _registry_conn(path):
    require_db(path); conn = sqlite3.connect(path, timeout=5)
    conn.execute("PRAGMA busy_timeout=5000"); ensure_registry_schema(conn)
    for ddl in REGISTRY_DDL: conn.execute(ddl)
    conn.commit(); return conn

def cmd_discover(args):
    """Descubrimiento DECLARADO (humano): `opencode models` o --file de fixture."""
    sd = canonical_state_dir(args.state_dir)
    if args.file:
        output = pathlib.Path(args.file).read_text()
    else:
        r = subprocess.run([opencode_cli(), "models"], capture_output=True, text=True, timeout=30)
        if r.returncode != 0: sys.exit(f"ERROR: opencode models falló ({r.returncode})")
        output = r.stdout
    seg = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-]*$")
    now = datetime.datetime.now().isoformat(); added_p = added_m = 0
    conn = _registry_conn(db_path(sd))
    try:
        conn.execute("BEGIN IMMEDIATE")
        for line in output.splitlines():
            line = line.strip()
            if not line: continue
            parts = line.split("/")
            if not (2 <= len(parts) <= 4) or any(not seg.match(x.split(":")[0]) for x in parts): continue
            if conn.execute("INSERT OR IGNORE INTO router_providers (provider_id,harness,kind,privacy,connection_ref,enabled,updated_at) VALUES (?,'opencode','other','cloud',NULL,0,?)", (parts[0], now)).rowcount: added_p += 1
            if conn.execute("INSERT OR IGNORE INTO router_models (provider_id,model_id,exact_id,updated_at) VALUES (?,?,?,?)", (parts[0], "/".join(parts[1:]), line, now)).rowcount: added_m += 1
        conn.commit()
    except Exception:
        conn.rollback(); raise
    finally: conn.close()
    print(f"OK: descubrimiento declarado: +{added_p} proveedores, +{added_m} modelos (deshabilitados, coste/cuota desconocidos; sin autorizar).")

def cmd_provider_connect(args):
    """Registra conexión AUTORIZADA (humano). --connection-ref es solo una REFERENCIA
    (p. ej. env:OPENROUTER_API_KEY); el secreto jamás entra por esta CLI."""
    sd = canonical_state_dir(args.state_dir)
    errors = validate_payload({"version": 1, "providers": [{"providerId": args.provider, "harness": args.harness, "kind": args.kind, "privacy": args.privacy, "connectionRef": args.connection_ref, "enabled": not args.disable}]})
    if errors: sys.exit("RECHAZADO:\n- " + "\n- ".join(errors))
    now = datetime.datetime.now().isoformat(); conn = _registry_conn(db_path(sd))
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("INSERT INTO router_providers (provider_id,harness,display_name,kind,privacy,connection_ref,enabled,updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(provider_id) DO UPDATE SET harness=excluded.harness,kind=excluded.kind,privacy=excluded.privacy,connection_ref=excluded.connection_ref,enabled=excluded.enabled,updated_at=excluded.updated_at",
                     (args.provider, args.harness, args.display_name, args.kind, args.privacy, args.connection_ref, 0 if args.disable else 1, now))
        conn.commit()
    except Exception:
        conn.rollback(); raise
    finally: conn.close()
    print(f"OK: proveedor {args.provider} {'deshabilitado' if args.disable else 'autorizado'} con referencia {args.connection_ref} (sin secretos).")

def cmd_provider_revoke(args):
    sd = canonical_state_dir(args.state_dir); now = datetime.datetime.now().isoformat()
    conn = _registry_conn(db_path(sd))
    try:
        conn.execute("BEGIN IMMEDIATE")
        cur = conn.execute("UPDATE router_providers SET enabled=0, connection_ref=NULL, updated_at=? WHERE provider_id=?", (now, args.provider))
        if cur.rowcount != 1: conn.rollback(); sys.exit("RECHAZADO: proveedor no registrado.")
        conn.commit()
    except SystemExit: raise
    except Exception:
        conn.rollback(); raise
    finally: conn.close()
    print(f"OK: conexión de {args.provider} REVOCADA (enabled=0, referencia eliminada).")

def cmd_routes(args):
    """Misión IV §3: matriz de rutas EFECTIVAS por especialista (solo lectura).
    Cruza las 4 capas: asignación canónica, preferencias runtime, perfiles
    guardados y registro de proveedores/modelos habilitados. No cambia nada."""
    sd = canonical_state_dir(args.state_dir); conn = open_ro(db_path(sd))
    try:
        _fav, asg = read_config(conn)
        profiles = read_profiles(conn) or {}
        reg = read_registry(conn)
        providers = {p["providerId"]: p for p in reg["providers"]}
        models = {m["exactId"]: m for m in reg["models"]}
        prefs = {}
        if table_exists(conn, "router_agent_prefs"):
            for agent, payload in conn.execute("SELECT agent_id,payload_json FROM router_agent_prefs"):
                try: prefs[agent] = json.loads(payload)
                except Exception: prefs[agent] = {"_unparsable": True}
    finally: conn.close()
    def registry_status(model_id):
        hits = []
        for exact, m in models.items():
            if exact == model_id or m.get("modelId") == model_id:
                prov = providers.get(m["providerId"], {})
                hits.append({"exactId": exact, "modelStatus": m["status"], "providerId": m["providerId"], "providerEnabled": bool(prov.get("enabled"))})
        return hits
    def verdict(model_id):
        # Misión V §2: veredicto honesto por capa — jamás presentar una
        # asignación declarada como ruta ejecutable sin registro habilitado.
        if not model_id: return "sin-modelo"
        hits = registry_status(model_id)
        if not hits: return "sin-registro"
        if any(h["providerEnabled"] and h["modelStatus"] == "active" for h in hits): return "ejecutable"
        return "registrado-deshabilitado"
    matrix = []
    for a in asg:
        agent = a["agentId"]
        matrix.append({
            "agentId": agent,
            "assignment": {"engine": a["engine"], "modelId": a["modelId"], "enabled": a["enabled"], "permissionProfile": a["permissionProfile"]},
            "runtimePref": prefs.get(agent),
            "profiles": {name: prof.get("assignments", {}).get(agent) for name, prof in profiles.items() if isinstance(prof, dict) and agent in (prof.get("assignments") or {})},
            "registry": registry_status(a["modelId"]),
            "assignmentVerdict": verdict(a["modelId"]),
            "runtimeVerdict": verdict((prefs.get(agent) or {}).get("preferredModels", [None])[0] if (prefs.get(agent) or {}).get("preferredModels") else None),
            "assignmentLayerNote": ("Ruta Claude nativa: los agentes del plugin usan model: inherit (sesión coordinadora); la asignación es declarativa y no fija el modelo ejecutado."
                if a["engine"] == "claude" else
                "Ruta OpenCode: solo ejecutable mediante el ejecutor OpenCode con su proveedor autenticado; no es una ruta del gateway FAMR."),
        })
    print(json.dumps({"routes": matrix, "profilesAvailable": sorted(profiles), "note": "Asignación ≠ habilitación: una ruta solo es ejecutable si su proveedor/modelo está enabled/active en el registro y la credencial la autoriza. Esta vista no modifica estado."}, indent=2, ensure_ascii=False))

def cmd_quota_view(args):
    sd = canonical_state_dir(args.state_dir); conn = open_ro(db_path(sd))
    try:
        reg = read_registry(conn)
        cds = conn.execute("SELECT provider_id,scope_key,cooldown_until,reason FROM router_provider_cooldowns ORDER BY provider_id").fetchall() if table_exists(conn, "router_provider_cooldowns") else []
    finally: conn.close()
    print(json.dumps({"providers": reg["providers"], "models": reg["models"], "providerCooldowns": cds, "note": "Catálogo/registro ≠ disponibilidad real; cuota unknown jamás se asume disponible."}, indent=2, ensure_ascii=False))

def cmd_decisions_view(args):
    sd = canonical_state_dir(args.state_dir); conn = open_ro(db_path(sd))
    try:
        decs = [dict(zip(["id","threadId","agentId","harness","policy","provider","model","engineFallback","createdAt"], r)) for r in conn.execute("SELECT id,thread_id,agent_id,harness,policy,selected_provider,selected_model,engine_fallback,created_at FROM router_decisions ORDER BY id DESC LIMIT ?", (args.limit,))] if table_exists(conn, "router_decisions") else []
        atts = [dict(zip(["id","decisionId","provider","model","errorKind","httpStatus","retryAfter","createdAt"], r)) for r in conn.execute("SELECT id,decision_id,provider_id,model_id,error_kind,http_status,retry_after_seconds,created_at FROM router_attempts ORDER BY id DESC LIMIT ?", (args.limit,))] if table_exists(conn, "router_attempts") else []
    finally: conn.close()
    print(json.dumps({"decisions": decs, "attempts": atts}, indent=2, ensure_ascii=False))

def _sandbox_grants_path(sd):
    return pathlib.Path(sd) / "sandbox-grants.json"

def _read_sandbox_grants(sd):
    pth = _sandbox_grants_path(sd)
    if not pth.is_file(): return {"version": 1, "grants": []}
    data = json.loads(pth.read_text())
    if data.get("version") != 1 or not isinstance(data.get("grants"), list): sys.exit("ERROR: sandbox-grants.json malformado; fail-closed.")
    return data

def _write_sandbox_grants(sd, data):
    pth = _sandbox_grants_path(sd)
    tmp = pth.with_suffix(".json.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try: os.write(fd, json.dumps(data, indent=2).encode())
    finally: os.close(fd)
    os.replace(tmp, pth)

def cmd_sandbox_grant(args):
    """Canal HUMANO de autorización del sandbox (§4): solo esta CLI (terminal
    del operador) concede grants; ninguna herramienta MCP/LLM puede hacerlo."""
    sd = str(canonical_state_dir(args.state_dir))
    project = str(pathlib.Path(args.project).resolve())
    if pathlib.Path(project).is_symlink(): sys.exit("RECHAZADO: proyecto con ruta no canónica (symlink).")
    now = datetime.datetime.now(datetime.timezone.utc)
    expires = now + datetime.timedelta(hours=args.ttl_hours)
    data = _read_sandbox_grants(sd)
    gid = "grant-" + hashlib.sha256(f"{project}|{now.isoformat()}|{len(data['grants'])}".encode()).hexdigest()[:12]
    data["grants"].append({"id": gid, "projectPath": project, "access": args.access, "network": args.network, "createdAt": now.isoformat(), "expiresAt": expires.isoformat(), "revoked": False})
    _write_sandbox_grants(sd, data)
    print(f"OK: grant {gid} concedido para {project} (acceso={args.access}, red={args.network}, expira {expires.isoformat()}). Solo CLI humana; revocable con sandbox-revoke.")

def cmd_sandbox_revoke(args):
    sd = str(canonical_state_dir(args.state_dir))
    data = _read_sandbox_grants(sd)
    found = False
    for g in data["grants"]:
        if g["id"] == args.grant_id and not g["revoked"]:
            g["revoked"] = True; g["revokedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat(); found = True
    if not found: sys.exit("RECHAZADO: grant inexistente o ya revocado.")
    _write_sandbox_grants(sd, data)
    print(f"OK: grant {args.grant_id} REVOCADO (los procesos ya lanzados no se alteran; los nuevos se bloquean).")

def cmd_sandbox_grants_view(args):
    sd = str(canonical_state_dir(args.state_dir))
    print(json.dumps(_read_sandbox_grants(sd), indent=2, ensure_ascii=False))

GW_CRED_DDL = "CREATE TABLE IF NOT EXISTS gateway_credentials (token_hash TEXT PRIMARY KEY, token_prefix TEXT NOT NULL, agent_id TEXT NOT NULL, run_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, policy_json TEXT)"

def _gw_ensure_policy_column(c):
    c.execute(GW_CRED_DDL)
    cols=[r[1] for r in c.execute("PRAGMA table_info(gateway_credentials)").fetchall()]
    if "policy_json" not in cols: c.execute("ALTER TABLE gateway_credentials ADD COLUMN policy_json TEXT")

def _gateway_db(sd):
    pth = pathlib.Path(sd) / "control-center" / "control-center.sqlite"
    if not pth.is_file(): sys.exit("RECHAZADO: no existe la BD del registro FAMR en el estado indicado (fail-closed).")
    return sqlite3.connect(pth)

def cmd_gateway_issue_token(args):
    """Canal HUMANO (§2): emite UNA credencial de ejecución vinculada a
    agente+run+thread. Solo se guarda su SHA-256; el secreto se imprime una
    sola vez para que el operador lo entregue a la sesión (p. ej. Claude
    Code del coordinador cloud-arbiter con ANTHROPIC_API_KEY de esa sesión)."""
    sd = str(canonical_state_dir(args.state_dir))
    c = _gateway_db(sd)
    _gw_ensure_policy_column(c)
    run = c.execute("SELECT thread_id, status FROM execution_runs WHERE id=?", (args.run,)).fetchone()
    if not run: sys.exit("RECHAZADO: run inexistente en execution_runs: " + args.run)
    thread_id = run[0] or args.run
    if args.thread and args.thread != thread_id: sys.exit("RECHAZADO: --thread no coincide con el thread del run registrado.")
    roster = [r[0] for r in c.execute("SELECT agent_id FROM execution_agents WHERE run_id=?", (args.run,)).fetchall()]
    if args.agent not in roster: sys.exit("RECHAZADO: el agente no está en el roster del run (identidad no acreditable).")
    token = "fgw_" + secrets.token_urlsafe(32)
    now = datetime.datetime.now(datetime.timezone.utc)
    expires = now + datetime.timedelta(minutes=args.ttl_minutes)
    h = hashlib.sha256(token.encode()).hexdigest()
    # Fase I §I.3: política vinculante opcional emitida por el canal humano.
    policy={}
    if args.max_tokens is not None:
        if not isinstance(args.max_tokens,int) or args.max_tokens<0: sys.exit("RECHAZADO: --max-tokens debe ser un entero >= 0.")
        policy["maxTokens"]=args.max_tokens
    if args.models:
        allowed=[m.strip() for m in args.models.split(",") if m.strip()]
        if not allowed or any(len(m)>200 for m in allowed): sys.exit("RECHAZADO: --models debe listar ids exactos (proveedor/modelo).")
        policy["allowedModels"]=allowed
    if args.data_classification: policy["dataClassification"]=args.data_classification
    if args.privacy_policy: policy["privacyPolicy"]=args.privacy_policy
    policy["modality"]="human-cli"
    c.execute("INSERT INTO gateway_credentials (token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked,policy_json) VALUES (?,?,?,?,?,?,?,0,?)", (h, h[:12], args.agent, args.run, thread_id, now.isoformat(), expires.isoformat(), json.dumps(policy)))
    c.commit(); c.close()
    print(f"CREDENCIAL EMITIDA (copiarla ahora; solo queda su hash en BD): {token}")
    print(f"vinculada a agente={args.agent} run={args.run} thread={thread_id} prefijo={h[:12]} expira={expires.isoformat()} politica={json.dumps(policy)}")

def cmd_gateway_revoke_token(args):
    sd = str(canonical_state_dir(args.state_dir))
    c = _gateway_db(sd)
    c.execute(GW_CRED_DDL)
    if args.token_prefix:
        cur = c.execute("UPDATE gateway_credentials SET revoked=1 WHERE token_prefix=? AND revoked=0", (args.token_prefix,))
    else:
        cur = c.execute("UPDATE gateway_credentials SET revoked=1 WHERE agent_id=? AND run_id=? AND revoked=0", (args.agent, args.run))
    c.commit(); n = cur.rowcount; c.close()
    if not n: sys.exit("RECHAZADO: ninguna credencial vigente coincide.")
    print(f"OK: {n} credencial(es) revocada(s); el gateway las rechazará (401) desde la próxima petición.")

def cmd_gateway_tokens_view(args):
    sd = str(canonical_state_dir(args.state_dir))
    c = _gateway_db(sd)
    c.execute(GW_CRED_DDL)
    rows = c.execute("SELECT token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked FROM gateway_credentials ORDER BY created_at").fetchall()
    c.close()
    print(json.dumps({"credentials": [{"prefix": r[0], "agent": r[1], "run": r[2], "thread": r[3], "createdAt": r[4], "expiresAt": r[5], "revoked": bool(r[6])} for r in rows]}, indent=2, ensure_ascii=False))

def cmd_recover_model(args):
    """Reactivación ADMINISTRATIVA (canal humano): un reason por MCP jamás cuenta como autorización."""
    sd = canonical_state_dir(args.state_dir)
    if not args.reason or len(args.reason) > 1000: sys.exit("RECHAZADO: --reason humano es obligatorio (<=1000).")
    path = db_path(sd); require_db(path)
    now = datetime.datetime.now().isoformat()
    conn = sqlite3.connect(path, timeout=5)
    try:
        conn.execute("PRAGMA busy_timeout=5000"); conn.execute("BEGIN IMMEDIATE")
        ensure_registry_schema(conn)
        for ddl in REGISTRY_DDL: conn.execute(ddl)
        cur = conn.execute("UPDATE router_models SET status='active', cooldown_until=NULL, updated_at=? WHERE provider_id=? AND model_id=?", (now, args.provider, args.model))
        if cur.rowcount != 1:
            conn.rollback(); sys.exit("RECHAZADO: modelo no registrado; nada reactivado.")
        conn.execute("INSERT INTO router_attempts (provider_id,model_id,error_kind,consumption_json,created_at) VALUES (?,?,?,?,?)",
                     (args.provider, args.model, "admin_reactivate", json.dumps({"reason": args.reason, "channel": "human-cli"}), now))
        conn.commit()
    except SystemExit: raise
    except Exception:
        conn.rollback(); raise
    finally: conn.close()
    print(f"OK: modelo {args.provider}/{args.model} reactivado por canal humano (razón registrada).")

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("export"); p.add_argument("--state-dir", required=True); p.add_argument("--out"); p.set_defaults(fn=cmd_export)
    p = sub.add_parser("import"); p.add_argument("--state-dir", required=True); p.add_argument("--file", required=True); p.add_argument("--apply", action="store_true"); p.add_argument("--expect-hash"); p.add_argument("--expect-proposal-hash"); p.set_defaults(fn=cmd_import)
    p = sub.add_parser("revert"); p.add_argument("--state-dir", required=True); p.add_argument("--backup", required=True); p.set_defaults(fn=cmd_revert)
    p = sub.add_parser("migrate-from-original"); p.add_argument("--db"); p.add_argument("--out"); p.set_defaults(fn=cmd_migrate)
    p = sub.add_parser("catalog"); p.add_argument("--state-dir", required=True); p.add_argument("--refresh", action="store_true"); p.set_defaults(fn=cmd_catalog)
    p = sub.add_parser("catalog-health"); p.add_argument("--state-dir", required=True); p.add_argument("--refresh", action="store_true"); p.add_argument("--summary", action="store_true"); p.add_argument("--list-catalogs", action="store_true"); p.add_argument("--provider", choices=CATALOG_PROVIDERS); p.set_defaults(fn=cmd_catalog_health)
    p = sub.add_parser("validate"); p.add_argument("--file", required=True); p.set_defaults(fn=cmd_validate)
    p = sub.add_parser("discover"); p.add_argument("--state-dir", required=True); p.add_argument("--file"); p.set_defaults(fn=cmd_discover)
    p = sub.add_parser("provider-connect"); p.add_argument("--state-dir", required=True); p.add_argument("--provider", required=True); p.add_argument("--kind", required=True, choices=["subscription","free","local","other"]); p.add_argument("--privacy", default="cloud", choices=["local","cloud"]); p.add_argument("--harness", default="opencode", choices=["opencode","claude","any"]); p.add_argument("--connection-ref", required=True); p.add_argument("--display-name"); p.add_argument("--disable", action="store_true"); p.set_defaults(fn=cmd_provider_connect)
    p = sub.add_parser("provider-revoke"); p.add_argument("--state-dir", required=True); p.add_argument("--provider", required=True); p.set_defaults(fn=cmd_provider_revoke)
    p = sub.add_parser("quota-view"); p.add_argument("--state-dir", required=True); p.set_defaults(fn=cmd_quota_view)
    p = sub.add_parser("routes"); p.add_argument("--state-dir", required=True); p.set_defaults(fn=cmd_routes)
    p = sub.add_parser("decisions-view"); p.add_argument("--state-dir", required=True); p.add_argument("--limit", type=int, default=20); p.set_defaults(fn=cmd_decisions_view)
    p = sub.add_parser("sandbox-grant"); p.add_argument("--state-dir", required=True); p.add_argument("--project", required=True); p.add_argument("--access", choices=["ro","rw"], default="ro"); p.add_argument("--network", choices=["loopback-only","none"], default="loopback-only"); p.add_argument("--ttl-hours", type=int, default=24); p.set_defaults(fn=cmd_sandbox_grant)
    p = sub.add_parser("sandbox-revoke"); p.add_argument("--state-dir", required=True); p.add_argument("--grant-id", required=True); p.set_defaults(fn=cmd_sandbox_revoke)
    p = sub.add_parser("sandbox-grants-view"); p.add_argument("--state-dir", required=True); p.set_defaults(fn=cmd_sandbox_grants_view)
    p = sub.add_parser("gateway-issue-token"); p.add_argument("--state-dir", required=True); p.add_argument("--agent", required=True); p.add_argument("--run", required=True); p.add_argument("--thread"); p.add_argument("--ttl-minutes", type=int, default=480); p.add_argument("--max-tokens", type=int); p.add_argument("--models"); p.add_argument("--data-classification", choices=["public","internal","confidential"]); p.add_argument("--privacy-policy", choices=["local","cloud"]); p.set_defaults(fn=cmd_gateway_issue_token)
    p = sub.add_parser("gateway-revoke-token"); p.add_argument("--state-dir", required=True); p.add_argument("--agent"); p.add_argument("--run"); p.add_argument("--token-prefix"); p.set_defaults(fn=cmd_gateway_revoke_token)
    p = sub.add_parser("gateway-tokens-view"); p.add_argument("--state-dir", required=True); p.set_defaults(fn=cmd_gateway_tokens_view)
    p = sub.add_parser("recover-model"); p.add_argument("--state-dir", required=True); p.add_argument("--provider", required=True); p.add_argument("--model", required=True); p.add_argument("--reason", required=True); p.set_defaults(fn=cmd_recover_model)
    args = ap.parse_args()
    args.fn(args)

if __name__ == "__main__": main()
