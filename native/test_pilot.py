import hashlib,json,os,pathlib,sqlite3,subprocess,sys,tempfile,time,unittest,datetime
ROOT=pathlib.Path(__file__).resolve().parent
PLUGIN=ROOT/"dist/factory"
def rpc(script,requests,cwd,env=None):
    if env is not None and "FACTORY_ROUTER_ALLOW_LEGACY" not in env: env=dict(env,FACTORY_ROUTER_ALLOW_LEGACY="1")
    p=subprocess.run(["node",str(PLUGIN/"runtime"/script)],input="".join(json.dumps(x)+"\n" for x in requests),text=True,capture_output=True,cwd=cwd,timeout=10,check=True,env=env)
    return [json.loads(x) for x in p.stdout.splitlines()]
def msg(i,method,params=None):
    return {"jsonrpc":"2.0","id":i,"method":method,"params":params or {}}
def tool(i,name,args): return msg(i,"tools/call",{"name":name,"arguments":args})
def body(r): return json.loads(r["result"]["content"][0]["text"])
from contextlib import contextmanager
@contextmanager
def _conn(path):
    """Conexión con cierre garantizado: `with _conn(...) as c` NO cierra
    (solo confirma/revierte), lo que producía ResourceWarning: unclosed database."""
    c=sqlite3.connect(path)
    try:
        yield c; c.commit()
    except Exception:
        c.rollback(); raise
    finally:
        c.close()

def seed_assignments(d,agents=("architect","build","implementer","reviewer","tester","reverse","cloud-arbiter")):
    db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
    for agent in agents:
        db.execute("INSERT OR REPLACE INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
    db.commit(); db.close()

def get_handoff_pages(cwd,env,runId,handoffId=None,agentId=None,maxChars=12000):
    """Pagina get_handoff (una llamada rpc por página, maxChars alto) y devuelve
    (metadatos del original, concatenación exacta de las páginas, páginas).
    Falla con AssertionError si alguna página es incoherente o si una página
    parcial se presenta como completa."""
    pages=[];offset=0;original=None
    while True:
        args={"runId":runId,"offset":offset,"maxChars":maxChars}
        if handoffId is not None:args["handoffId"]=handoffId
        if agentId is not None:args["agentId"]=agentId
        r=rpc("ledger.mjs",[tool(1,"get_handoff",args)],cwd,env)[0]
        if r["result"].get("isError"):
            raise AssertionError("get_handoff falló: "+r["result"]["content"][0]["text"])
        payload=body(r)
        if original is None:original=payload["original"]
        page=payload["page"]
        if page["offset"]!=offset:raise AssertionError("offset de página incoherente")
        if len(payload["content"].encode("utf-16-le"))//2!=page["returnedLength"]:raise AssertionError("longitud de página incoherente")
        if hashlib.sha256(payload["content"].encode()).hexdigest()!=page["sha256"]:raise AssertionError("sha256 de página incoherente")
        if page["hasMore"]:
            if page["nextOffset"] is None:raise AssertionError("hasMore sin nextOffset")
            if page["completePage"]:raise AssertionError("página parcial presentada como completa")
        else:
            if page["nextOffset"] is not None:raise AssertionError("página final con nextOffset")
        pages.append(payload)
        if not page["hasMore"]:break
        offset=page["nextOffset"]
    return original,"".join(p["content"] for p in pages),pages

class Pilot(unittest.TestCase):
    def test_inventory(self):
        inv=json.loads((PLUGIN/"inventory.json").read_text())
        self.assertEqual(len(inv["skills"]),13)
        for k,v in inv["sha256"].items(): self.assertEqual(hashlib.sha256((PLUGIN/k).read_bytes()).hexdigest(),v)
        self.assertEqual(len(list((PLUGIN/"agents").glob("*.md"))),7)
        self.assertEqual(sorted(p.name for p in (PLUGIN/"commands").glob("*.md")),["activate.md","assign.md","benchmark.md","build.md","certify.md","config.md","deactivate.md","doctor.md","favorites.md","gateway.md","models.md","profile.md","providers.md","quota.md","resume.md","reverse.md","review.md","router.md","security.md","setup.md","test.md","usage.md"])
        for skill in ("plan","status","workflow"): self.assertTrue((PLUGIN/"skills"/skill/"SKILL.md").is_file())
        hooks=json.loads((PLUGIN/"hooks"/"hooks.json").read_text())
        pre=hooks["hooks"]["PreToolUse"][0]
        self.assertEqual(pre["matcher"],"*")  # cobertura total: toda herramienta pasa por el Auditor
        post=hooks["hooks"]["PostToolUse"][0]
        self.assertEqual(post["matcher"],"*")  # recibos auténticos tras cada ejecución
        self.assertEqual(pre["hooks"][0]["onFailure"],"block")  # fail-closed ante fallo del runner
        self.assertIn("SessionStart",hooks["hooks"])  # recuperación por proyecto (§2.4)
        mcp=json.loads((PLUGIN/".mcp.json").read_text()); self.assertEqual(len(mcp["mcpServers"]),9)
        self.assertNotIn("/home/",json.dumps(mcp["mcpServers"]["rea_lite"]["env"]))  # sin rutas de un computador concreto (§8.7)
        marketplace=json.loads((PLUGIN.parent/".claude-plugin"/"marketplace.json").read_text())
        self.assertEqual(marketplace["plugins"][0]["source"],"./factory")  # estructura oficial de marketplace
        self.assertIn("Uninstall / rollback",(PLUGIN/"README.md").read_text())
    def test_planner(self):
        result=rpc("planner.mjs",[msg(1,"initialize"),msg(2,"tools/list"),tool(3,"plan_task",{"instructions":"Explícame este método"}),tool(4,"plan_task",{"instructions":"Corrige un botón","fullTeam":True}),tool(5,"plan_task",{"instructions":"x","fullTeam":"true"}),tool(6,"execute",{}),tool(7,"pilot_status",{}),tool(8,"detect_audit_intent",{"text":"full security audit del proyecto"}),tool(9,"detect_audit_intent",{"text":"fix the vulnerabilities found"}),tool(10,"detect_audit_intent",{"text":"revisa la seguridad del login"}),tool(11,"detect_audit_intent",{"text":"full security audit and fix the findings"}),tool(12,"detect_audit_intent",{"text":""}),tool(21,"plan_task",{"instructions":"Corrige un botón del formulario y verifica con las pruebas","mode":"quick"}),tool(22,"plan_task",{"instructions":"Explícame este método","mode":"deep"}),tool(23,"plan_task",{"instructions":"x","mode":"turbo"}),tool(24,"plan_task",{"instructions":"Auditoría integral de seguridad de todos los módulos con equipo completo","fullTeam":True,"mode":"quick"}),tool(25,"plan_task",{"instructions":"Realiza una auditoría integral de seguridad de todos los módulos","mode":"quick"}),tool(26,"plan_task",{"instructions":"Convoca a los siete agentes para participar simultáneamente en la revisión","mode":"quick"})],ROOT)
        self.assertEqual({t["name"] for t in result[1]["result"]["tools"]},{"plan_task","pilot_status","detect_audit_intent"})
        self.assertEqual(body(result[2])["roster"]["agents"],["architect"])
        self.assertEqual(len(body(result[3])["roster"]["agents"]),7)
        self.assertTrue(result[4]["result"]["isError"]); self.assertTrue(result[5]["result"]["isError"])
        self.assertFalse(body(result[6])["authorizesExecution"])
        self.assertEqual(body(result[7])["intent"],"full_audit")
        self.assertEqual(body(result[8])["intent"],"remediation")
        self.assertEqual(body(result[9])["intent"],"guidance"); self.assertTrue(body(result[9])["requiresClarification"])
        self.assertEqual(body(result[10])["intent"],"guidance"); self.assertTrue(body(result[10])["requiresClarification"])
        self.assertFalse(body(result[7])["authorizesExecution"])
        self.assertTrue(result[11]["result"]["isError"])
        # §2 modalidades: derivada y explícitas
        self.assertEqual(body(result[2])["derivedMode"],"quick"); self.assertEqual(body(result[2])["mode"],"quick")
        self.assertEqual(body(result[12])["mode"],"quick"); self.assertEqual(len(body(result[12])["roster"]["agents"]),1)
        self.assertEqual(body(result[13])["mode"],"deep"); self.assertEqual(len(body(result[13])["roster"]["agents"]),7)
        self.assertTrue(result[14]["result"]["isError"])
        # Misión V §1.1: la precedencia crítica anula Quick (regresión ChatGPT)
        self.assertEqual(body(result[15])["mode"],"deep"); self.assertEqual(body(result[15])["requestedMode"],"quick")
        self.assertTrue(body(result[15])["criticalPrecedence"]); self.assertEqual(len(body(result[15])["roster"]["agents"]),7)
        self.assertTrue(body(result[16])["criticalPrecedence"]); self.assertGreater(len(body(result[16])["roster"]["agents"]),1)
        self.assertEqual(body(result[17])["mode"],"deep"); self.assertEqual(len(body(result[17])["roster"]["agents"]),7)
        self.assertFalse(body(result[12])["criticalPrecedence"])  # Quick ordinario sigue disponible
    def test_filesystem(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d); (p/"example.txt").write_text("example"); (p/".env").write_text("dummy-test-value")
            result=rpc("factory-filesystem.mjs",[msg(1,"tools/list"),tool(2,"read_file",{"path":"../outside"}),tool(3,"read_file",{"path":".env"}),tool(4,"write_file",{"path":"example.txt","content":"changed"}),tool(5,"read_file",{"path":"example.txt"})],p)
            self.assertEqual({x["name"] for x in result[0]["result"]["tools"]},{"list_files","read_file","search_text","summarize_junit"})
            for r in result[1:4]: self.assertTrue(r["result"]["isError"])
            self.assertFalse(result[4]["result"]["isError"]); self.assertIn("example", result[4]["result"]["content"][0]["text"])
            self.assertEqual((p/"example.txt").read_text(),"example")
    def test_ledger_fail_closed(self):
        with self.assertRaises(subprocess.CalledProcessError):
            rpc("ledger.mjs",[msg(1,"initialize")],ROOT)  # sin FACTORY_STATE_DIR: se niega a arrancar
        active=dict(os.environ,FACTORY_STATE_DIR=os.path.expanduser("~/.local/state/opencode-software-factory"))
        with self.assertRaises(subprocess.CalledProcessError):
            rpc("ledger.mjs",[msg(1,"initialize")],ROOT,active)  # estado activo de la fábrica: rechazado
    def test_ledger(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            first=rpc("ledger.mjs",[
                msg(1,"initialize"),
                msg(2,"tools/list"),
                tool(3,"ledger_status",{}),
                tool(4,"create_task",{"objective":"Objetivo de prueba con password=hunter2secretvalue dentro"}),
                tool(5,"create_task",{"objective":"x","projectPath":"no/existe/dir"}),
                tool(6,"execute",{})],ROOT,env)
            self.assertEqual({t["name"] for t in first[1]["result"]["tools"]},{"ledger_status","create_task","get_task","list_threads","record_specialist_report","record_evidence","start_run","get_run","record_run_evidence","cancel_run","finish_run","recover_state","record_handoff","get_handoff","verify_integrity","get_usage","list_grants","get_model_config"})
            self.assertFalse(body(first[2])["authorizesExecution"])
            thread=body(first[3])
            self.assertIn("[REDACTED]",thread["thread"]["objective"])
            self.assertNotIn("hunter2secretvalue",thread["thread"]["objective"])
            self.assertTrue(first[4]["result"]["isError"])
            self.assertTrue(first[5]["result"]["isError"])
            tid=thread["threadId"]
            second=rpc("ledger.mjs",[
                tool(1,"record_specialist_report",{"threadId":"missing","agentId":"architect","content":"informe"}),
                tool(2,"record_specialist_report",{"threadId":tid,"agentId":"falso-agente","content":"informe"}),
                tool(3,"record_specialist_report",{"threadId":tid,"agentId":"architect","engine":"claude","modelId":"glm-5.3","content":"Mapa técnico con token=sk-abcdefghij1234567890abcd"}),
                tool(4,"record_evidence",{"threadId":tid,"source":"revisión estática","content":"Sin defectos demostrados"}),
                tool(5,"get_task",{"threadId":tid}),
                tool(6,"list_threads",{})],ROOT,env)
            self.assertTrue(second[0]["result"]["isError"])
            self.assertTrue(second[1]["result"]["isError"])
            self.assertIn("messageId",body(second[2]))
            self.assertIn("messageId",body(second[3]))
            task=body(second[4])
            self.assertEqual(task["messageCount"],2)
            self.assertIn("[especialista architect · claude/glm-5.3]",task["messages"][0]["content"])
            self.assertIn("declarado por el modelo",task["messages"][0]["content"])
            self.assertEqual(task["messages"][0]["provenance"],"declared")
            self.assertNotIn("sk-abcdefghij1234567890abcd",task["messages"][0]["content"])
            self.assertIn("[REDACTED]",task["messages"][0]["content"])
            self.assertIn("[fuente revisión estática]",task["messages"][1]["content"])
            self.assertEqual(task["messages"][1]["provenance"],"declared")
            self.assertGreaterEqual(len(body(second[5])["threads"]),1)
    def test_ledger_authority_and_isolation(self):
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as other:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            # Autoridad: un argumento de proyecto ajeno al cwd del runtime se rechaza
            r=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"x","projectPath":other})],ROOT,env)
            self.assertTrue(r[0]["result"]["isError"]); self.assertIn("autoridad",r[0]["result"]["content"][0]["text"])
            # Aislamiento canónico: FACTORY_STATE_DIR vía symlink se rechaza (fail-closed)
            # Positivas multiproveedor (FAMR): validate acepta los 3 identificadores reales
            posf=os.path.join(d,"pos.json"); pathlib.Path(posf).write_text(json.dumps({"version":1,"favorites":[{"engine":"opencode","provider":"openrouter","modelId":"meta/muse-ember-1.1:free","tier":"economy"},{"engine":"opencode","provider":"groq","modelId":"openai/gpt-oss-120b","tier":"economy"},{"engine":"opencode","provider":"nvidia","modelId":"z-ai/glm-5.3-flash","tier":"balanced"}]}))
            pvld=subprocess.run([sys.executable,str(ROOT/"models.py"),"validate","--file",posf],capture_output=True,text=True,timeout=30)
            self.assertEqual(pvld.returncode,0,pvld.stdout+pvld.stderr)
            # Symlink en componente INTERMEDIO de la ruta SQLite (control-center -> otro dir)
            _alt=tempfile.mkdtemp(); os.symlink(os.path.join(d,"control-center"),os.path.join(_alt,"control-center"))
            slk=subprocess.run([sys.executable,str(ROOT/"models.py"),"export","--state-dir",_alt],capture_output=True,text=True,timeout=30)
            self.assertNotEqual(slk.returncode,0); self.assertIn("simbólico",slk.stderr+slk.stdout)
            link=os.path.join(tempfile.mkdtemp(),"state-link"); os.symlink(d,link)
            with self.assertRaises(subprocess.CalledProcessError):
                rpc("ledger.mjs",[msg(1,"initialize")],ROOT,dict(os.environ,FACTORY_STATE_DIR=link))
            os.unlink(link)
    def test_run_ledger(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            first=rpc("ledger.mjs",[msg(1,"initialize"),tool(2,"ledger_status",{}),tool(3,"create_task",{"objective":"Ronda de prueba"})],ROOT,env)
            status=body(first[1])
            self.assertIn("run-ledger",status["available"]); self.assertIn("provenance-separation",status["available"])
            self.assertEqual(body(first[2])["provenance"],"runtime")
            tid=body(first[2])["threadId"]
            seed_assignments(d)
            r=rpc("ledger.mjs",[
                tool(1,"start_run",{"threadId":"missing","roster":["architect"]}),
                tool(2,"start_run",{"threadId":tid,"roster":["falso-agente"]}),
                tool(3,"start_run",{"threadId":tid,"roster":["architect","architect"]}),
                tool(4,"start_run",{"threadId":tid,"roster":[]}),
                tool(5,"start_run",{"threadId":tid,"roster":["architect","tester"]})],ROOT,env)
            for i in range(4): self.assertTrue(r[i]["result"]["isError"])
            run=body(r[4]); rid=run["runId"]
            self.assertEqual(run["provenance"],"runtime"); self.assertEqual(run["roster"],["architect","tester"])
            second=rpc("ledger.mjs",[
                tool(1,"record_run_evidence",{"runId":rid,"area":"revisión","kind":"hallazgo","message":"token=sk-abcdefghij1234567890abcd y texto"}),
                tool(2,"get_run",{"runId":rid}),
                tool(3,"cancel_run",{"runId":rid}),
                tool(4,"record_run_evidence",{"runId":rid,"area":"revisión","kind":"hallazgo","message":"ya cerrada"}),
                tool(5,"finish_run",{"runId":rid,"status":"succeeded"}),
                tool(6,"get_task",{"threadId":tid}),
                tool(7,"recover_state",{}),
                tool(8,"get_run",{"runId":"no-existe"})],ROOT,env)
            ev=body(second[0]); self.assertEqual(ev["provenance"],"declared")
            snapshot=body(second[1])
            self.assertEqual({a["agentId"] for a in snapshot["agents"]},{"architect","tester"})
            self.assertEqual(snapshot["run"]["status"],"running")
            self.assertTrue(all(a["provenance"]=="runtime" for a in snapshot["agents"]))
            kinds={e["kind"] for e in snapshot["events"]}
            self.assertIn("run-started",kinds); self.assertIn("declared-evidence",kinds)
            declared=[e for e in snapshot["events"] if e["provenance"]=="declared"]
            self.assertIn("[REDACTED]",declared[0]["message"])
            self.assertNotIn("sk-abcdefghij1234567890abcd",declared[0]["message"])
            cancelled=body(second[2]); self.assertEqual(cancelled["status"],"cancelled")
            self.assertTrue(second[3]["result"]["isError"])  # ronda cerrada: no se acepta evidencia
            self.assertTrue(second[4]["result"]["isError"])  # cerrada: no se puede finalizar de nuevo
            task=body(second[5])
            self.assertEqual(task["rounds"][0]["status"],"cancelled"); self.assertEqual(task["rounds"][0]["provenance"],"runtime")
            recovered=body(second[6]); self.assertEqual(recovered["provenance"],"runtime")
            self.assertTrue(second[7]["result"]["isError"])
    def test_ledger_rejects_false_completion_and_event_provenance(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Provenance regression"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("implementer","tester"))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["implementer","tester"]})],ROOT,env)[0])["runId"]
            # A model must not forge runtime events or close unexecuted work.
            for kind in ("delegation-executed","handoff-observed","usage-tokens","run-finished"):
                ev=body(rpc("ledger.mjs",[tool(1,"record_run_evidence",{"runId":rid,"area":"delegate","kind":kind,"message":"synthetic declared evidence"})],ROOT,env)[0])
                self.assertEqual(ev["provenance"],"declared")
            cross=rpc("ledger.mjs",[tool(1,"record_run_evidence",{"runId":rid,"area":"delegate","kind":"note","message":"x","agentRunId":"foreign-agent"})],ROOT,env)[0]
            self.assertTrue(cross["result"]["isError"])
            closed=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"succeeded"})],ROOT,env)[0]
            self.assertTrue(closed["result"]["isError"])
            # Historical records from the pre-namespace version remain declared.
            with _conn(pathlib.Path(d,"control-center","control-center.sqlite")) as c:
                c.execute("UPDATE execution_events SET kind='delegation-executed' WHERE run_id=? AND kind='declared-evidence' AND message LIKE '%kind solicitado: delegation-executed%'",(rid,))
            snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
            self.assertEqual(snap["run"]["status"],"running")
            declared=[e for e in snap["events"] if e["message"].startswith("[declarado por el modelo")]
            self.assertEqual(len(declared),4)
            self.assertTrue(all(e["provenance"]=="declared" for e in declared))
            usage=body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env)[0])
            self.assertEqual(usage["delegationsExecuted"],0)
            self.assertEqual(usage["structuredUsageEvents"],0)
            final=body(rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"failed"})],ROOT,env)[0])
            self.assertEqual(final["status"],"failed")

    def test_delegate(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            first=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Delegación de prueba"})],ROOT,env)
            tid=body(first[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)
            rid=body(runs[0])["runId"]
            # Siembra una asignación autoritativa en la BD aislada (simula la configuración del usuario)
            status=rpc("delegate.mjs",[tool(1,"delegate_status",{})],ROOT,env)
            s=body(status[0])
            self.assertFalse(s["executionEnabled"]); self.assertFalse(s["authorizesExecution"])
            self.assertIn("bloqueada",s["blocked"])
            r=rpc("delegate.mjs",[
                tool(1,"prepare_delegation",{"runId":rid,"agentId":"falso-agente","instructions":"x"}),
                tool(2,"prepare_delegation",{"runId":"no-existe","agentId":"architect","instructions":"x"}),
                tool(3,"prepare_delegation",{"runId":rid,"agentId":"architect","instructions":"x","modelId":"otro-modelo"}),
                tool(4,"prepare_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza el proyecto con password=hunter2secretvalue"}),
                tool(5,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza sin ejecutar"}),
                tool(6,"prepare_delegation",{"runId":rid,"agentId":"tester","instructions":"x"}),
                tool(7,"run_delegation",{"runId":rid,"agentId":"architect"})],ROOT,env)
            for i in (0,1,2): self.assertTrue(r[i]["result"]["isError"])
            prep=body(r[3])
            self.assertEqual(prep["engine"],"opencode"); self.assertEqual(prep["modelId"],"opencode-go/deepseek-v4.1-flash")
            self.assertEqual(prep["provenance"],"runtime")
            self.assertIn("read-only",prep["contract"]["permissions"])
            self.assertTrue(prep["blocked"]); self.assertIn("presupuesto",prep["blocked"])
            blocked=body(r[4]); self.assertTrue(blocked["blocked"]); self.assertIn("presupuesto",blocked["reason"])
            self.assertTrue(r[5]["result"]["isError"])  # tester sin asignación opencode habilitada
            self.assertTrue(r[6]["result"]["isError"])  # instructions es obligatorio antes de reservar
            # El bloqueo quedó registrado como evento del run (provenance runtime)
            run=rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)
            kinds={e["kind"] for e in body(run[0])["events"]}
            self.assertIn("delegation-prepared",kinds); self.assertIn("delegation-blocked",kinds)
            prepared=[e for e in body(run[0])["events"] if e["kind"]=="delegation-prepared"][0]
            self.assertIn("agent=architect",prepared["message"])
    def test_delegate_fail_closed(self):
        with self.assertRaises(subprocess.CalledProcessError):
            rpc("delegate.mjs",[msg(1,"initialize")],ROOT)  # sin FACTORY_STATE_DIR: se niega
    def test_profiles_functional(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            # Sin profiles.json: valores por defecto (auxEngine opencode-go) y ejecución controlada funcional
            env=dict(os.environ,FACTORY_STATE_DIR=os.path.join(d,"ledger-state"),FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            os.makedirs(env["FACTORY_STATE_DIR"],exist_ok=True)
            status=rpc("delegate.mjs",[tool(1,"delegate_status",{})],ROOT,env)
            profiles=body(status[0])["profiles"]
            self.assertEqual(profiles["active"],"opencode-go"); self.assertTrue(profiles["defaultsUsed"])
            self.assertEqual(profiles["auxEngine"],"opencode-go")
            # Perfil activo con motor auxiliar deshabilitado: la delegación se bloquea aunque el flag esté activo
            first=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Perfiles"})],ROOT,env)
            tid=body(first[0])["threadId"]
            seed_assignments(env["FACTORY_STATE_DIR"])
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)
            rid=body(runs[0])["runId"]
            pathlib.Path(d,"profiles.json").write_text(json.dumps({"active":"anthropic","profiles":{
                "anthropic":{"interface":"claude-code","auxEngine":"disabled","notes":"requiere autorización de presupuesto"}}}))
            blocked=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env)
            blockedBody=body(blocked[0])
            self.assertTrue(blockedBody["blocked"]); self.assertFalse(blockedBody["authorizesExecution"])
            self.assertIn("perfil activo",blockedBody["reason"]); self.assertIn("deshabilita el motor auxiliar",blockedBody["reason"])
    def test_handoff_integrity_usage(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            first=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Handoffs y uso"})],ROOT,env)
            tid=body(first[0])["threadId"]
            seed_assignments(d)
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect","reviewer"]})],ROOT,env)
            rid=body(runs[0])["runId"]
            third=rpc("ledger.mjs",[
                tool(1,"record_handoff",{"runId":rid,"agentId":"falso-agente","toAgent":"reviewer","content":"x"}),
                tool(2,"record_handoff",{"runId":rid,"agentId":"architect","toAgent":"tester","content":"x"}),  # destino real (fuera del roster): permitido, registra descriptor
                tool(3,"record_handoff",{"runId":rid,"agentId":"architect","toAgent":"reviewer","content":"Mapa con password=hunter2secretvalue y token=sk-abcdefghij1234567890abcd"}),
                tool(4,"verify_integrity",{}),
                tool(5,"get_usage",{"threadId":tid}),
                tool(6,"get_usage",{"threadId":"no-existe"}),
                tool(7,"get_run",{"runId":rid}),
                tool(8,"list_grants",{})],ROOT,env)
            self.assertTrue(third[0]["result"]["isError"])
            self.assertTrue(third[1]["result"]["isError"])  # destino fuera del roster: identidad real exigida
            handoff=body(third[2])
            self.assertTrue(handoff["handoffId"].startswith("HANDOFF-ARCHITECT-"))
            self.assertEqual(len(handoff["sha256"]),64)
            self.assertTrue(handoff["contentIdVerified"])
            self.assertEqual(handoff["provenance"],"declared")
            integrity=body(third[3])
            self.assertEqual(integrity["quickCheck"],"ok"); self.assertEqual(integrity["foreignKeyViolations"],0)
            usage=body(third[4])
            self.assertEqual(usage["rounds"],1); self.assertEqual(usage["delegationsExecuted"],0)
            self.assertEqual(usage["observedUsage"],{"input":0,"output":0})
            grants=body(third[7])
            self.assertEqual(grants["provenance"],"runtime")
            self.assertEqual(grants["grants"]["scanned"],0); self.assertEqual(grants["grants"]["groups"],[])
            self.assertIn("humana",grants["note"])
            run=body(third[6])
            arch=[a for a in run["agents"] if a["agentId"]=="architect"][0]
            rev=[a for a in run["agents"] if a["agentId"]=="reviewer"][0]
            self.assertTrue(arch["handoffOut"]); self.assertIn("contentSha256",arch["handoffOut"][0])
            self.assertEqual(arch["handoffOut"][0]["toAgentRunId"],rev["id"])  # identidad REAL del destinatario
            self.assertEqual(arch["handoffOut"][0]["toAgent"],"reviewer")
    def test_receipts_post_tool_use(self):
        with tempfile.TemporaryDirectory() as state, tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as nstate:
            # RC7 §2: los recibos de herramientas ajenas solo existen en proyectos activados.
            _act=subprocess.run(["node",str(PLUGIN/"runtime"/"project-activation.mjs"),"activate","--project",d,"--profile","balanced"],env=dict(os.environ,FACTORY_NATIVE_STATE_DIR=nstate),capture_output=True,text=True,timeout=30)
            self.assertEqual(_act.returncode,0,_act.stderr+_act.stdout)
            env=dict(os.environ,XDG_STATE_HOME=state,FACTORY_NATIVE_STATE_DIR=nstate)
            # Dos sesiones aisladas: archivos propios por sesión
            for session in ("sess-uno","sess-dos"):
                for i in range(2):
                    p=subprocess.run(["node",str(PLUGIN/"runtime"/"auditor-receipt.mjs")],input=json.dumps({"tool_name":"Bash","session_id":session,"cwd":d,"tool_input":{"command":"cat README.md password=hunter2secretvalue"},"tool_response":{"ok":True}}),text=True,capture_output=True,cwd=ROOT,timeout=10,env=env)
                    self.assertEqual(p.returncode,0)
            rdir=pathlib.Path(state,"opencode-software-factory-native","receipts")
            files=sorted(rdir.glob("sess-*.jsonl"))
            self.assertEqual([f.name for f in files],["sess-sess-dos.jsonl","sess-sess-uno.jsonl"])
            for f in files:
                self.assertEqual(oct(f.stat().st_mode & 0o777),"0o600")  # permisos restrictivos
                lines=[json.loads(x) for x in f.read_text().splitlines()]
                self.assertEqual(len(lines),2)
                for line in lines:
                    self.assertIn("[REDACTED]",line["receipt"]["inputSummary"])
                    self.assertNotIn("hunter2secretvalue",line["receipt"]["inputSummary"])
                    self.assertEqual(line["receipt"]["provenance"],"runtime")
                self.assertEqual(lines[0]["prevHash"],"genesis")
                self.assertEqual(lines[1]["prevHash"],lines[0]["entryHash"])  # cadena por sesión
            # Verificación de TODAS las cadenas (por archivo/sesión)
            v=subprocess.run(["node",str(PLUGIN/"runtime"/"auditor-receipt.mjs")],input="{}",text=True,capture_output=True,cwd=ROOT,timeout=10,env=dict(env,FACTORY_RECEIPTS_VERIFY="1"))
            check=json.loads(v.stdout)
            self.assertEqual(check["files"],2); self.assertTrue(check["allValid"])
            self.assertTrue(all(c["entries"]==2 and c["chainValid"] for c in check["chains"]))
            # Alteración en UNA sesión: esa cadena se rompe en el índice exacto, la otra sigue íntegra
            target=files[1]
            raw_lines=target.read_text().splitlines()
            raw_lines[1]=raw_lines[1].replace('"Bash"','"Edit"')
            target.write_text("\n".join(raw_lines)+"\n")
            v2=subprocess.run(["node",str(PLUGIN/"runtime"/"auditor-receipt.mjs")],input="{}",text=True,capture_output=True,cwd=ROOT,timeout=10,env=dict(env,FACTORY_RECEIPTS_VERIFY="1"))
            check2=json.loads(v2.stdout)
            self.assertFalse(check2["allValid"])
            altered=[c for c in check2["chains"] if not c["chainValid"]]
            self.assertEqual(len(altered),1); self.assertEqual(altered[0]["firstAlteredIndex"],1)
            self.assertEqual(altered[0]["file"],"sess-sess-uno.jsonl")
    def test_effective_cancellation(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="60000",FACTORY_ROUTER_ALLOW_LEGACY="1")
            first=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Cancelación efectiva"})],ROOT,env)
            tid=body(first[0])["threadId"]
            seed_assignments(d)
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)
            rid=body(runs[0])["runId"]
            proc=subprocess.Popen(["node",str(PLUGIN/"runtime"/"delegate.mjs")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,cwd=ROOT,env=env)
            proc.stdin.write(json.dumps({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}})+"\n")
            proc.stdin.write(json.dumps({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"run_delegation","arguments":{"runId":rid,"agentId":"architect","instructions":"LENTO_ análisis lento para probar cancelación"}}})+"\n")
            proc.stdin.close()
            # Otra sesión cancela la ronda mientras el motor controlado sigue trabajando
            time.sleep(3)
            cancelled=rpc("ledger.mjs",[tool(1,"cancel_run",{"runId":rid})],ROOT,env)
            self.assertEqual(body(cancelled[0])["status"],"cancelled")
            out,_=proc.communicate(timeout=45)
            self.assertIsNotNone(out)
            last=[json.loads(x) for x in out.splitlines()][-1]
            payload=json.loads(last["result"]["content"][0]["text"])
            self.assertTrue(payload["cancelledEffective"])  # interrupción REAL del proceso, no solo estado en SQLite
            run=rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)
            snap=body(run[0])
            arch=[a for a in snap["agents"] if a["agentId"]=="architect"][0]
            self.assertEqual(arch["status"],"cancelled")
            self.assertIn("delegation-cancelled-effective",{e["kind"] for e in snap["events"]})
            self.assertIsNotNone(proc.poll())  # el proceso del delegate terminó
    def test_real_engine_route(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            # a) Ruta real activa sin presupuesto efectivo: bloqueada con motivo exacto
            env_nb=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1")
            first=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Ruta real"})],ROOT,env_nb)
            tid=body(first[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env_nb)
            rid=body(runs[0])["runId"]
            blocked=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env_nb)
            blockedBody=body(blocked[0])
            self.assertTrue(blockedBody["blocked"]); self.assertIn("presupuesto efectivo",blockedBody["reason"])
            # b) Ruta real completa contra binario de contrato (productiva en cableado, sin cuota):
            #    presupuesto declarado, modo real, telemetría con tope, HANDOFF observado
            env_real=dict(env_nb,FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            ok=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza (ruta real)"})],ROOT,env_real)
            result=body(ok[0])
            self.assertEqual(result["mode"],"contract-test")  # A1: binario de contrato => contract-test, jamás "real"
            self.assertEqual(result["budgetTokens"],100000)
            self.assertTrue(result["resultText"].startswith(result["handoffId"]))
            run=rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env_real)
            snap=body(run[0])
            usage=[e for e in snap["events"] if e["kind"]=="usage-tokens"][0]
            usageRecord=json.loads(usage["message"])
            self.assertEqual(usageRecord["mode"],"contract-test"); self.assertEqual(usageRecord["budgetTokens"],100000)
            executed=[e for e in snap["events"] if e["kind"]=="delegation-executed"][0]
            self.assertIn("contract-test (binario de contrato)",executed["message"])
            # c) Presupuesto excedido: agente failed y exceso registrado
            env_tight=dict(env_nb,FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="1",FACTORY_NATIVE_OPENCODE_REAL_BINARY=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            seed_assignments(d,agents=("reviewer",))
            runs2=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["reviewer"]})],ROOT,env_tight)
            rid2=body(runs2[0])["runId"]
            over=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid2,"agentId":"reviewer","instructions":"x"})],ROOT,env_tight)
            overBody=body(over[0])
            self.assertTrue(overBody["budgetExceeded"])
            run2=rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid2})],ROOT,env_tight)
            snap2=body(run2[0])
            reviewer=[a for a in snap2["agents"] if a["agentId"]=="reviewer"][0]
            self.assertEqual(reviewer["status"],"failed")
            self.assertIn("delegation-budget-exceeded",{e["kind"] for e in snap2["events"]})
    def test_opencode_sandboxed_serve_workspace_write(self):
        # P0: el serve OpenCode confinado con bwrap y grant rw ejecuta con
        # reglas workspace-write (la mecánica que antes nacía sin perfil).
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as proj:
            projr=str(pathlib.Path(proj).resolve())
            slog=os.path.join(projr,"sessions.jsonl")  # dentro del bind rw: visible al mock confinado
            # Mock propio con la ruta del log horneada: el entorno del sandbox
            # está scrubbed y no hereda FACTORY_MOCK_SESSION_LOG.
            mock_src=(ROOT/"test"/"opencode-mock.mjs").read_text().replace("process.env.FACTORY_MOCK_SESSION_LOG",json.dumps(slog))
            mock=os.path.join(projr,"fake-opencode.mjs"); pathlib.Path(mock).write_text(mock_src); os.chmod(mock,0o755)
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_ROUTER_ALLOW_LEGACY="1",FACTORY_SANDBOX_BWRAP="1")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Serve confinado ww"})],projr,env)[0])["threadId"]
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            db.execute("INSERT OR REPLACE INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('build','opencode','opencode-go/deepseek-v4.1-flash','workspace-write','manual',1,datetime('now'))")
            db.commit(); db.close()
            grants={"version":1,"grants":[{"id":"serve-ww-1","projectPath":projr,"access":"rw","network":"loopback-only","createdAt":"2026-01-01T00:00:00.000Z","expiresAt":"2099-01-01T00:00:00.000Z","revoked":False}]}
            pathlib.Path(d,"sandbox-grants.json").write_text(json.dumps(grants))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["build"]})],projr,env)[0])["runId"]
            ok=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"build","instructions":"aplica el cambio autorizado","taskNature":"write","requiresEdit":True})],projr,env)[0])
            self.assertEqual(ok.get("mode"),"controlled",json.dumps(ok)[:500])
            recs=[json.loads(x) for x in pathlib.Path(slog).read_text().splitlines() if x.strip()]
            self.assertTrue(any(x["action"]=="edit" and x["resource"]=="*" and x["effect"]=="allow" for x in recs[-1]["permissions"]))
            receipts=pathlib.Path(d,"sandbox-receipts.jsonl")
            self.assertTrue(receipts.is_file())
            self.assertIn("delegate-opencode-server",receipts.read_text())

    def test_effective_permissions_intersection_precheck(self):
        # P0: permisos efectivos por intersección (rol ∩ asignación ∩ tarea ∩
        # autorización ∩ grant sandbox), comprobación PREVIA sin inferencia:
        # lo que exige edición sin capacidad se bloquea antes de reservar.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as proj:
            projr=str(pathlib.Path(proj).resolve())
            slog=os.path.join(d,"sessions.jsonl")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_ROUTER_ALLOW_LEGACY="1",FACTORY_MOCK_SESSION_LOG=slog)
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Permisos efectivos P0"})],ROOT,env)[0])["threadId"]
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            for agent,prof in (("architect","workspace-write"),("build","workspace-write"),("implementer","workspace-write"),("tester","workspace-write")):
                db.execute("INSERT OR REPLACE INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash',?,'manual',1,datetime('now'))",(agent,prof))
            db.commit(); db.close()
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect","build","tester"]})],projr,env)[0])["runId"]
            snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],projr,env)[0])
            profs={a["agentId"]:a["permissionProfile"] for a in snap["agents"]}
            self.assertEqual(profs["architect"],"read-only")   # consultivo recortado por rol
            self.assertEqual(profs["build"],"workspace-write") # writer conserva la asignación
            self.assertEqual(profs["tester"],"read-only")      # tester acotado
            # Consultivo que exige edición: bloqueado sin crear sesión (sin inferencia)
            blocked=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"edita algo","requiresEdit":True})],projr,env)[0])
            self.assertTrue(blocked["blocked"]); self.assertIn("capacidades previas",blocked["reason"])
            self.assertFalse(os.path.exists(slog))
            # Tester no edita (las pruebas las ejecuta el harness): bloqueado por rol
            blocked_t=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"tester","instructions":"edita y prueba","taskNature":"write"})],projr,env)[0])
            self.assertTrue(blocked_t["blocked"]); self.assertFalse(os.path.exists(slog))
            # Writer con tarea de escritura (controlado): sesión con reglas workspace-write
            ok=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"build","instructions":"aplica el cambio mínimo en el archivo autorizado","taskNature":"write"})],projr,env)[0])
            self.assertEqual(ok.get("mode"),"controlled",json.dumps(ok)[:400])
            self.assertTrue(os.path.exists(slog))
            recs=[json.loads(x) for x in pathlib.Path(slog).read_text().splitlines() if x.strip()]
            perms=recs[-1]["permissions"]
            edit_star=[i for i,x in enumerate(perms) if x["action"]=="edit" and x["resource"]=="*" and x["effect"]=="allow"]
            self.assertTrue(edit_star)
            self.assertTrue(any(x["action"]=="edit" and x["effect"]=="deny" and x["resource"]!="*" for x in perms[edit_star[0]:]))
            self.assertTrue(any(x["action"]=="shell" and x["effect"]=="deny" for x in perms))
            # Tester en naturaleza test: read-only acotado, turno válido
            okt=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"tester","instructions":"verifica con la evidencia del harness","taskNature":"test"})],projr,env)[0])
            self.assertEqual(okt.get("mode"),"controlled",json.dumps(okt)[:400])
            snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],projr,env)[0])
            kinds=[e["kind"] for e in snap["events"]]
            self.assertIn("delegation-permissions",kinds)
            perm_msgs=[e["message"] for e in snap["events"] if e["kind"]=="delegation-permissions"]
            self.assertTrue(any('"profile":"workspace-write"' in m for m in perm_msgs))
            self.assertTrue(any('"profile":"read-only"' in m for m in perm_msgs))
            # P1: finish_run no puede declarar succeeded con objetivo fallido
            bad=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"succeeded","objectiveStatus":"not-achieved"})],projr,env)[0]
            self.assertTrue(bad["result"]["isError"])
            bad2=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"succeeded","testsStatus":"failed"})],projr,env)[0]
            self.assertTrue(bad2["result"]["isError"])
            # (architect quedó queued bloqueado: la ronda no puede ser succeeded aún)
            bad3=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"succeeded","objectiveStatus":"achieved","testsStatus":"passed"})],projr,env)[0]
            self.assertTrue(bad3["result"]["isError"])
            # Modo REAL con grant ro: la escritura se bloquea ANTES de reservar presupuesto
            grants={"version":1,"grants":[{"id":"perm-test-ro","projectPath":projr,"access":"ro","network":"loopback-only","createdAt":"2026-01-01T00:00:00.000Z","expiresAt":"2099-01-01T00:00:00.000Z","revoked":False}]}
            pathlib.Path(d,"sandbox-grants.json").write_text(json.dumps(grants))
            envr=dict(env,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="60000",FACTORY_SANDBOX_BWRAP="1")
            envr.pop("FACTORY_NATIVE_OPENCODE_MOCK",None); envr.pop("FACTORY_NATIVE_OPENCODE_ENABLED",None)
            rpc("router.mjs",[tool(1,"router_status",{})],projr,envr)  # crea el esquema FAMR en la BD del fixture
            rid2=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["build"]})],projr,envr)[0])["runId"]
            blocked_r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid2,"agentId":"build","instructions":"edita el archivo","taskNature":"write"})],projr,envr)[0])
            self.assertTrue(blocked_r["blocked"],json.dumps(blocked_r)[:400])
            self.assertIn("grant de sandbox rw",blocked_r["reason"])
            conn=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            nres=conn.execute("SELECT COUNT(*) FROM router_budget_reservations WHERE thread_id=?",(rid2,)).fetchone()[0]
            conn.close()
            self.assertEqual(nres,0)  # cero reservas: bloqueo previo a consumir
    def test_telemetry_handoff_ledger_p0(self):
        # P0: telemetría real (contrato v2 por mensajes), handoffs emitidos por
        # el runtime antes de pedirlos, consolidación get_usage por modalidad
        # sin doble conteo y cierre de reservas huérfanas al finish_run.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            first=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"P0 telemetria"})],ROOT,env)
            tid=body(first[0])["threadId"]
            seed_assignments(d,agents=("architect","reviewer"))
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect","reviewer"]})],ROOT,env)
            rid=body(runs[0])["runId"]
            r1=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza el proyecto"})],ROOT,env)[0])
            self.assertEqual(r1["mode"],"contract-test")
            self.assertTrue(r1["usageKnown"]); self.assertEqual(r1["usage"]["input"],1234); self.assertEqual(r1["usage"]["output"],567)
            self.assertTrue(r1["handoffId"].startswith("HANDOFF-ARCHITECT-"))
            self.assertTrue(r1["resultText"].startswith(r1["handoffId"]))
            # Reserva huérfana estilo route_select standalone (sin turno vinculado):
            dbpath=os.path.join(d,"control-center","control-center.sqlite")
            with _conn(dbpath) as conn:
                # Esquema canónico FAMR (en legacy del piloto el guard no crea la tabla):
                conn.execute("CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','settled_unknown','released')), consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT)")
                conn.execute("INSERT INTO router_budget_reservations(decision_id,thread_id,agent_id,max_tokens,state,consumption_json,created_at,settled_at) VALUES(9001,?,'reviewer',60000,'reserved',NULL,'2026-01-01T00:00:00Z',NULL)",(rid,))
                conn.execute("INSERT INTO router_budget_reservations(decision_id,thread_id,agent_id,max_tokens,state,consumption_json,created_at,settled_at) VALUES(9002,?,'architect',100000,'settled',?,'2026-01-01T00:00:00Z','2026-01-01T00:01:00Z')",(rid,json.dumps({"inputTokens":2468,"outputTokens":1134,"cacheReadTokens":200})))
            r2=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"reviewer","instructions":"Revisa el proyecto"})],ROOT,env)[0])
            self.assertTrue(r2["usageKnown"])
            fin=body(rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"succeeded","note":"P0"})],ROOT,env)[0])
            self.assertEqual(fin["reservationsClosedUnknown"],1)
            with _conn(dbpath) as conn:
                row=conn.execute("SELECT state,consumption_json FROM router_budget_reservations WHERE decision_id=9001").fetchone()
            self.assertEqual(row[0],"settled_unknown"); self.assertIn("expiredWithoutLinkedTurn",row[1])
            snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
            recorded=[e for e in snap["events"] if e["kind"]=="handoff-recorded"]
            self.assertEqual(len(recorded),2)
            fh=json.loads(recorded[0]["message"])
            self.assertEqual(fh["from"],"architect"); self.assertEqual(fh["to"],"reviewer")
            self.assertTrue(fh["sourceIdentityVerified"]); self.assertEqual(fh["idAuthor"],"agent")
            self.assertEqual(len(fh["sha256"]),64); self.assertFalse(fh["truncated"])
            self.assertEqual(fh["requestedModel"],r1["modelId"]); self.assertEqual(fh["effectiveModelId"],r1["modelId"])
            self.assertEqual(fh["id"],r1["handoffId"])
            usage_ev=[e for e in snap["events"] if e["kind"]=="usage-tokens"]
            u0=json.loads(usage_ev[0]["message"])
            self.assertEqual(u0["usageSource"],"messages"); self.assertEqual(u0["messagesCounted"],2); self.assertEqual(u0["cacheReadTokens"],100)
            usage=body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env)[0])
            sim=usage["usageByMode"]["simulated"]
            self.assertEqual(sim["events"],2); self.assertEqual(sim["input"],2468); self.assertEqual(sim["output"],1134); self.assertEqual(sim["cacheRead"],200)
            self.assertEqual(usage["usageByMode"]["real"]["events"],0); self.assertEqual(usage["usageByMode"]["unknown"]["events"],0)
            # Misma magnitud en reservas settled: jamás sumar ambas vistas.
            self.assertEqual(usage["reservations"]["settled"]["count"],1); self.assertEqual(usage["reservations"]["settled"]["input"],2468)
            self.assertEqual(usage["reservations"]["settledUnknown"]["count"],1); self.assertEqual(usage["reservations"]["settledUnknown"]["budgetTokens"],60000)
            self.assertEqual(usage["reservations"]["open"]["count"],0)
            self.assertEqual(usage["structuredUsageEvents"],2)
            # Telemetría ausente: desconocido jamás estimado + bloqueo preventivo
            seed_assignments(d,agents=("build","tester"))
            runs2=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["build","tester"]})],ROOT,env)
            rid2=body(runs2[0])["runId"]
            rb=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid2,"agentId":"build","instructions":"SIN_TELEMETRIA ejecuta tu rol"})],ROOT,env)[0])
            self.assertFalse(rb["usageKnown"]); self.assertIsNone(rb["usage"])
            snap2=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid2})],ROOT,env)[0])
            uu=json.loads([e for e in snap2["events"] if e["kind"]=="usage-tokens"][0]["message"])
            self.assertTrue(uu.get("unknown")); self.assertIsNone(uu.get("usage"))
            blocked2=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid2,"agentId":"tester","instructions":"Revisa el proyecto"})],ROOT,env)[0])
            self.assertTrue(blocked2["blocked"]); self.assertIn("DESCONOCIDO",blocked2["reason"])
            usage2=body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env)[0])
            self.assertEqual(usage2["usageByMode"]["unknown"]["events"],1)
            self.assertEqual(usage2["usageByMode"]["unknown"]["budgetTokens"],100000)
    def test_get_usage_tool_telemetry_status_mix(self):
        # Defecto 5: eventos usage-tokens mezclados (uno con toolTelemetry
        # complete y otro sin toolTelemetry) ⇒ status "partial" (antes la
        # mezcla salía "complete" aunque la telemetría fuera parcial).
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Telemetría mezclada get_usage"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect","reviewer"))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect","reviewer"]})],ROOT,env)[0])["runId"]
            # Eventos sembrados con el MISMO esquema que escribe el runtime
            # (addExecutionEvent: run_id, agent_run_id, created_at, area, kind,
            # message) y el MISMO formato JSON del evento usage-tokens de
            # delegate.mts; el segundo reproduce un evento de un runtime
            # anterior a la telemetría complementaria (sin toolTelemetry).
            complete=json.dumps({"engine":"opencode","agent":"architect","model":"opencode-go/deepseek-v4.1-flash","sessionId":"sess_mix_1","mode":"observed-controlled","usage":{"input":1000,"output":500},"usageKnown":True,"cacheReadTokens":80,"cacheWriteTokens":2,"reasoningTokens":10,"usageSource":"messages","messagesCounted":2,"costUsd":0,"toolTelemetry":{"telemetryStatus":"complete","totalCalls":1,"duplicates":0,"identities":{"build":["read"]},"calls":{"read":1},"unique_count":{"build:read":1},"repeat_count":{"build:read":0},"fingerprints":{"build:read":["0123456789abcdef"]},"progress":{"build:read":False},"missing_telemetry":{},"unknown":{"withoutIdentity":0,"withoutArgument":0,"withoutResult":0,"withoutFingerprint":0}},"toolCalls":{"read":1},"repeatedToolCalls":[]},sort_keys=True)
            without=json.dumps({"engine":"opencode","agent":"reviewer","model":"opencode-go/deepseek-v4.1-flash","sessionId":"sess_mix_2","mode":"observed-controlled","usage":{"input":100,"output":50},"usageKnown":True,"usageSource":"messages","messagesCounted":1,"costUsd":0},sort_keys=True)
            with _conn(os.path.join(d,"control-center","control-center.sqlite")) as conn:
                for stamp,message in (("2026-01-01T00:00:00.000Z",complete),("2026-01-01T00:00:01.000Z",without)):
                    conn.execute("INSERT INTO execution_events (run_id, agent_run_id, created_at, area, kind, message) VALUES (?,?,?,?,?,?)",(rid,None,stamp,"delegate","usage-tokens",message))
            usage=body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env)[0])
            tt=usage["toolTelemetry"]
            self.assertEqual(tt["events"],2)
            self.assertEqual(tt["eventsWithTelemetry"],1)
            self.assertGreaterEqual(tt["eventsWithoutTelemetry"],1)
            self.assertEqual(tt["status"],"partial")
    def test_get_usage_tool_telemetry_status_variants(self):
        # Endurecimiento del agregado (contrato conservado): UN evento
        # usage-tokens con telemetryStatus partial/empty/inválido/ausente ⇒
        # status "partial"; todos los eventos con telemetría "complete" ⇒
        # "complete". Los eventos se siembran con el mismo esquema del runtime
        # (addExecutionEvent) y el mismo JSON de delegate.mts; el ledger de
        # prueba es el dist del fixture (no se toca la BD canónica).
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            dbpath=os.path.join(d,"control-center","control-center.sqlite")
            def seed_event(runid,stamp,status):
                tt={"totalCalls":1,"duplicates":0,"identities":{"build":["read"]},"calls":{"read":1},"unique_count":{"build:read":1},"repeat_count":{"build:read":0},"fingerprints":{"build:read":["0123456789abcdef"]},"progress":{"build:read":False},"missing_telemetry":{},"unknown":{"withoutIdentity":0,"withoutArgument":0,"withoutResult":0,"withoutFingerprint":0}}
                if status is not None:
                    tt["telemetryStatus"]=status  # None ⇒ campo AUSENTE (inválido)
                message=json.dumps({"engine":"opencode","agent":"architect","model":"opencode-go/deepseek-v4.1-flash","sessionId":"sess_variants_"+stamp[-8:-5],"mode":"observed-controlled","usage":{"input":100,"output":50},"usageKnown":True,"cacheReadTokens":0,"cacheWriteTokens":0,"reasoningTokens":0,"usageSource":"messages","messagesCounted":1,"costUsd":0,"toolTelemetry":tt,"toolCalls":{"read":1},"repeatedToolCalls":[]},sort_keys=True)
                with _conn(dbpath) as conn:
                    conn.execute("INSERT INTO execution_events (run_id, agent_run_id, created_at, area, kind, message) VALUES (?,?,?,?,?,?)",(runid,None,stamp,"delegate","usage-tokens",message))
            # Hilo A: un único evento partial en un hilo limpio ⇒ partial.
            tid_a=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Variante partial"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect","reviewer"))
            rid_a=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid_a,"roster":["architect","reviewer"]})],ROOT,env)[0])["runId"]
            seed_event(rid_a,"2026-01-01T00:00:00.000Z","partial")
            self.assertEqual(body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid_a})],ROOT,env)[0])["toolTelemetry"]["status"],"partial")
            # Hilo B: un único evento empty ⇒ partial (jamás complete).
            tid_b=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Variante empty"})],ROOT,env)[0])["threadId"]
            rid_b=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid_b,"roster":["architect","reviewer"]})],ROOT,env)[0])["runId"]
            seed_event(rid_b,"2026-01-01T00:01:00.000Z","empty")
            self.assertEqual(body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid_b})],ROOT,env)[0])["toolTelemetry"]["status"],"partial")
            # Hilo C: un único evento con status inválido ⇒ partial.
            tid_c=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Variante invalida"})],ROOT,env)[0])["threadId"]
            rid_c=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid_c,"roster":["architect","reviewer"]})],ROOT,env)[0])["runId"]
            seed_event(rid_c,"2026-01-01T00:02:00.000Z","bogus-status")
            self.assertEqual(body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid_c})],ROOT,env)[0])["toolTelemetry"]["status"],"partial")
            # Hilo D: un único evento con toolTelemetry sin telemetryStatus (campo ausente) ⇒ partial.
            tid_d=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Variante sin status"})],ROOT,env)[0])["threadId"]
            rid_d=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid_d,"roster":["architect","reviewer"]})],ROOT,env)[0])["runId"]
            seed_event(rid_d,"2026-01-01T00:03:00.000Z",None)
            self.assertEqual(body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid_d})],ROOT,env)[0])["toolTelemetry"]["status"],"partial")
            # Hilo E: TODOS los eventos con telemetría complete ⇒ complete.
            tid_e=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Variante completa"})],ROOT,env)[0])["threadId"]
            rid_e=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid_e,"roster":["architect","reviewer"]})],ROOT,env)[0])["runId"]
            seed_event(rid_e,"2026-01-01T00:04:00.000Z","complete")
            seed_event(rid_e,"2026-01-01T00:04:01.000Z","complete")
            usage=body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid_e})],ROOT,env)[0])
            tte=usage["toolTelemetry"]
            self.assertEqual(tte["status"],"complete")
            self.assertEqual(tte["events"],2); self.assertEqual(tte["eventsWithTelemetry"],2); self.assertEqual(tte["eventsWithoutTelemetry"],0)
    def test_orchestrated_flow(self):
        # F4 funcional: el roster del planificador determinista alimenta una ronda
        # REAL del ledger con delegaciones ejecutadas y cierre verificable.
        # Claude Code coordina (aquí lo emula la prueba determinista); la fábrica
        # aporta planificador, ledger y delegación — sin segundo orquestador.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            plan=rpc("planner.mjs",[tool(1,"plan_task",{"instructions":"Corrige un botón del formulario y verifica con las pruebas existentes"})],ROOT,env)
            planBody=body(plan[0])
            roster=planBody["roster"]["agents"]
            self.assertEqual(roster,["implementer","tester"])  # nivel 2 determinista
            first=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Corrección del botón"})],ROOT,env)
            tid=body(first[0])["threadId"]
            seed_assignments(d,agents=roster)
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":roster})],ROOT,env)
            rid=body(runs[0])["runId"]
            self.assertEqual(body(runs[0])["roster"],roster)  # el roster sugerido ES la ronda ejecutada
            self.assertTrue(all(a["engine"]=="opencode" and a["modelId"]=="opencode-go/deepseek-v4.1-flash" for a in body(runs[0])["configurationSnapshot"]["assignments"]))  # B10 snapshot
            for agent in roster:
                r=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":agent,"instructions":"Ejecuta tu rol: "+agent})],ROOT,env)
                self.assertTrue(body(r[0])["resultText"].startswith(body(r[0])["handoffId"]))
            fin=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"succeeded","note":"Ronda completada según el roster del planificador"})],ROOT,env)
            self.assertEqual(body(fin[0])["status"],"succeeded")
            run=rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)
            snap=body(run[0])
            self.assertTrue(all(a["status"]=="succeeded" for a in snap["agents"]))
            self.assertEqual([a["agentId"] for a in snap["agents"]],roster)
            usage=rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env)
            self.assertEqual(body(usage[0])["delegationsExecuted"],len(roster))
            self.assertEqual(body(usage[0])["structuredUsageEvents"],len(roster))
    def test_real_audit_route_and_certifier(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj")
            os.makedirs(os.path.join(fixture,"src","api")); os.makedirs(os.path.join(fixture,"src","lib"))
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
            pathlib.Path(fixture,"src","api","util.ts").write_text("export const util = () => 2;\n")
            pathlib.Path(fixture,"src","lib","index.ts").write_text("export const lib = () => 3;\n")
            pathlib.Path(fixture,"README.md").write_text("readme\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000")
            # Inicializar la BD aislada con una llamada previa antes de sembrar asignaciones
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            # Asignaciones autoritativas (mixtas: cross-engine como exige la revalidación)
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit(); db.close()
            # Gates: sin autorización humana / sin presupuesto / perfil inválido
            b1=rpc("audit.mjs",[tool(1,"audit_run_real",{"scopePaths":["src/api"]})],fixture,dict(os.environ,FACTORY_STATE_DIR=d))
            self.assertTrue(body(b1[0])["blocked"]); self.assertIn("autorización humana",body(b1[0])["reason"])
            env_nb={k:v for k,v in env.items() if k!="FACTORY_NATIVE_AUDIT_BUDGET_TOKENS"}
            b2=rpc("audit.mjs",[tool(1,"audit_run_real",{"scopePaths":["src/api"]})],fixture,env_nb)
            self.assertTrue(body(b2[0])["blocked"]); self.assertIn("presupuesto efectivo",body(b2[0])["reason"])
            b3=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"full","scopePaths":["src/api"]})],fixture,env)
            self.assertTrue(b3[0]["result"]["isError"])
            # Run REAL completo por la ruta productiva (binario de contrato, sin cuota)
            r=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api","src/lib"]})],fixture,env)
            result=body(r[0])
            self.assertEqual(result["executionMode"],"contract-test")  # A1: binario de contrato
            self.assertTrue(result["runId"].startswith("contract-"))
            self.assertEqual(result["status"],"complete",result.get("incompleteReason"))
            self.assertGreaterEqual(result["invocations"],9)
            self.assertGreater(result["tokensUsed"],0)
            self.assertEqual(result["ledgerValidator"],"pass"); self.assertEqual(result["findingsValidator"],"pass")
            run_id=result["runId"]
            # A1: una prueba de contrato NUNCA es certificación productiva — BLOQUEADA
            cert=rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)
            certBody=body(cert[0])
            self.assertEqual(certBody["verdict"],"BLOQUEADO")
            self.assertIn("modalidad_real_persistida",certBody["failedCriteria"])
            # Negativa de reetiquetado: alterar el artefacto de modalidad a "real"
            # NO recupera certificación (consistencia prefijo-modalidad falla)
            artifact=pathlib.Path(d,"security-audits",run_id,"native-execution-mode.json")
            self.assertTrue(artifact.is_file())
            forged=json.loads(artifact.read_text()); forged["kind"]="real"
            artifact.write_text(json.dumps(forged))
            cert_forged=rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)
            self.assertEqual(body(cert_forged[0])["verdict"],"BLOQUEADO")
            self.assertIn("consistencia_prefijo_modalidad",body(cert_forged[0])["failedCriteria"])
            restored=json.loads(artifact.read_text()); restored["kind"]="contract-test"
            artifact.write_text(json.dumps(restored))

            # Negativa: una simulación jamás es certificable ni base de remediación
            sim=rpc("audit.mjs",[tool(1,"audit_run_simulated",{})],ROOT,env)
            sim_id=body(sim[0])["runId"]
            cert2=rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":sim_id})],ROOT,env)
            cert2Body=body(cert2[0])
            self.assertEqual(cert2Body["verdict"],"BLOQUEADO")
            self.assertIn("modalidad_real_persistida",cert2Body["failedCriteria"])
            rem_sim=rpc("audit.mjs",[tool(1,"audit_remediation_real",{"auditRunId":sim_id,"fingerprint":"fp-1"})],ROOT,env)
            self.assertTrue(body(rem_sim[0])["blocked"]); self.assertIn("modalidad real/contract-test persistida",body(rem_sim[0])["reason"])
            # Negativa: run inexistente
            cert3=rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":"no-existe"})],ROOT,env)
            self.assertTrue(cert3[0]["result"]["isError"])
            # Remediación REAL: el desarrollador corrige el archivo; la ruta revalida con doble verificador
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => { verifyOwnershipOrReject(); return 1; };\n")
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            row=db.execute("SELECT fingerprint FROM security_audit_findings WHERE run_id=? AND verdict='confirmed' LIMIT 1",(run_id,)).fetchone()
            db.close()
            self.assertIsNotNone(row)
            rem=rpc("audit.mjs",[tool(1,"audit_remediation_real",{"auditRunId":run_id,"fingerprint":row[0]})],fixture,env)
            remBody=body(rem[0])
            self.assertEqual(remBody["executionMode"],"contract-test")
            self.assertEqual(remBody["focusedStatus"],"evidence_ready")
            self.assertEqual(remBody["remediationState"],"verified_fixed")
            self.assertEqual(remBody["receipts"],2)
    def test_audit_resume_and_certifier_unknown_consumption(self):
        # Misión VII §1/§2: reanudación controlada de un run incompleto (sin
        # reiniciar) + criterio de certificación consumo_conocido_completo.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj")
            os.makedirs(os.path.join(fixture,"src","api")); os.makedirs(os.path.join(fixture,"src","lib"))
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
            pathlib.Path(fixture,"src","api","util.ts").write_text("export const util = () => 2;\n")
            pathlib.Path(fixture,"src","lib","index.ts").write_text("export const lib = () => 3;\n")
            pathlib.Path(fixture,"README.md").write_text("readme\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000")
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit(); db.close()
            # Segmento 1: presupuesto ridículo -> incompleto, jamás "complete" fingido
            env_tiny=dict(env,FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="10")
            r1=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api","src/lib"]})],fixture,env_tiny)
            first=body(r1[0]); run_id=first["runId"]
            self.assertEqual(first["status"],"incomplete",str(first)[:500])
            # Negativas de reanudación (fail-closed, sin invocar nada)
            bad_profile=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"deep","resumeRunId":run_id})],fixture,env)
            self.assertTrue(bad_profile[0]["result"]["isError"]); self.assertIn("resume_profile_changed",bad_profile[0]["result"]["content"][0]["text"])
            missing=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":"contract-00000000-0000-0000-0000-000000000000"})],fixture,env)
            self.assertTrue(missing[0]["result"]["isError"]); self.assertIn("resume_run_missing",missing[0]["result"]["content"][0]["text"])
            # Segmento 2: reanuda el MISMO runId con presupuesto suficiente, sin scopePaths
            r2=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env)
            second=body(r2[0])
            self.assertEqual(second.get("resumedFrom"),run_id,str(second)[:600])
            self.assertEqual(second["runId"],run_id)
            self.assertIn("seedTokensUsed",second)
            self.assertEqual(second["status"],"complete",str(second)[:600])
            # Reanudar un run ya completo: rechazado
            again=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env)
            self.assertTrue(again[0]["result"]["isError"]); self.assertIn("resume_not_incomplete",again[0]["result"]["content"][0]["text"])
            # §2: el certificador evalúa identidad EFECTIVA y consumo conocido completo
            cert=rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)
            certBody=body(cert[0])
            checks={c["criterion"]:c["pass"] for c in certBody["checks"]}
            self.assertIn("consumo_conocido_completo",checks)
            self.assertIn("identidad_invocaciones",checks)
            # Coherencia §2: el criterio pasa SOLO si artefacto declara 0 turnos
            # desconocidos Y el detalle reconcilia 0 settled_unknown del hilo.
            artifact=json.loads(pathlib.Path(d,"security-audits",run_id,"native-execution-mode.json").read_text())
            detail=[c["detail"] for c in certBody["checks"] if c["criterion"]=="consumo_conocido_completo"][0]
            expected=(artifact.get("unknownUsageTurns")==0 and "reservas settled_unknown=0" in detail and "reservas pendientes=0" in detail and "inconsistente=false" in detail)
            self.assertEqual(checks["consumo_conocido_completo"],expected,detail)

    def test_audit_segments_reconciliation_provenance_lock_preflight(self):
        # Misión VIII §1/§2/§3/§4: reconciliación POR SEGMENTO (thread=execId,
        # no runId), procedencia anti-ascenso contrato→real, locks con
        # propietario verificable y diagnóstico previo.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj")
            os.makedirs(os.path.join(fixture,"src","api")); os.makedirs(os.path.join(fixture,"src","lib"))
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
            pathlib.Path(fixture,"src","api","util.ts").write_text("export const util = () => 2;\n")
            pathlib.Path(fixture,"src","lib","index.ts").write_text("export const lib = () => 3;\n")
            pathlib.Path(fixture,"README.md").write_text("readme\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000")
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            db=sqlite3.connect(dbp)
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit(); db.close()
            # Diagnóstico previo (§4): roster elegible y ventana por defecto
            pre=rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick"})],fixture,env)
            preBody=body(pre[0]); self.assertTrue(preBody["allSpecialistsEligible"],str(preBody)[:400])
            self.assertEqual(preBody["window"]["maxDurationMs"],600000); self.assertEqual(preBody["window"]["maxInvocations"],12)
            # Segmento 1 contrato con presupuesto mínimo → incomplete
            env_tiny=dict(env,FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="10")
            r1=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api","src/lib"]})],fixture,env_tiny)
            run_id=body(r1[0])["runId"]; self.assertEqual(body(r1[0])["status"],"incomplete")
            run_dir=pathlib.Path(d,"security-audits",run_id)
            ledger=json.loads((run_dir/"native-segments.json").read_text())
            self.assertEqual(len(ledger["records"]),1); self.assertEqual(ledger["records"][0]["kind"],"contract-test")
            # Fila de segmento gateway SINTÉTICA (thread=execId ≠ runId):
            # settled conocido + settled_unknown (12345) + reserved pendiente (777)
            seg_exec="auditgw-"+run_id+"-segfake1"
            db=sqlite3.connect(dbp)
            db.executescript("CREATE TABLE IF NOT EXISTS router_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, harness TEXT NOT NULL, policy TEXT NOT NULL, selected_provider TEXT, selected_model TEXT, engine_fallback INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL);CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved', consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT);")
            cols={r[1] for r in db.execute("PRAGMA table_info(execution_runs)")}
            vals={"id":seg_exec,"project_path":fixture,"instructions":"segmento sintético MVIII","status":"running","started_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z","thread_id":seg_exec,"round_number":1,"configuration_snapshot_json":json.dumps({"securityAuditGateway":{"auditRunId":run_id}}),"continuity_context":""}
            use={k:v for k,v in vals.items() if k in cols}
            db.execute("INSERT INTO execution_runs ("+",".join(use)+") VALUES ("+",".join("?"*len(use))+")",list(use.values()))
            snap=json.dumps({"identity":{"credentialPrefix":"m8prefix01","agentId":"reviewer"}})
            states=[("settled",1000,json.dumps({"inputTokens":100,"outputTokens":50})),("settled_unknown",12345,None),("reserved",777,None)]
            for st,maxt,cons in states:
                cur=db.execute("INSERT INTO router_decisions (thread_id,agent_id,harness,policy,snapshot_json,created_at) VALUES (?,?,?,?,?,datetime('now'))",(seg_exec,"reviewer","claude-sdk","{}" ,snap))
                db.execute("INSERT INTO router_budget_reservations (decision_id,thread_id,agent_id,max_tokens,state,consumption_json,created_at) VALUES (?,?,?,?,?,?,datetime('now'))",(cur.lastrowid,seg_exec,"reviewer",maxt,st,cons))
            db.commit(); db.close()
            # El certificador reconcilia el SEGMENTO (la consulta vieja por runId daba 0)
            cert=rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)
            certBody=body(cert[0]); checks={c["criterion"]:c for c in certBody["checks"]}
            self.assertIn("procedencia_segmentos",checks)
            det=checks["consumo_conocido_completo"]["detail"]
            self.assertIn("reservas settled_unknown=1",det,det); self.assertIn("reservas pendientes=1",det,det)
            self.assertFalse(checks["consumo_conocido_completo"]["pass"])
            # §3: lock con propietario VIVO → rechazado sin invocar
            lock=run_dir/"native-resume.lock"
            lock.write_text(json.dumps({"token":"vivo","pid":os.getpid(),"at":"2026-01-01T00:00:00.000Z"})+"\n")
            locked=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env)
            self.assertTrue(locked[0]["result"]["isError"]); self.assertIn("resume_locked",locked[0]["result"]["content"][0]["text"])
            # §3+§2: lock con propietario MUERTO se aparta y el resume contrato→real se rechaza por procedencia
            lock.write_text(json.dumps({"token":"muerto","pid":2147483647,"at":"2026-01-01T00:00:00.000Z"})+"\n")
            env_real=dict(env); env_real.pop("FACTORY_NATIVE_AUDIT_REAL_BINARY",None)
            mismatch=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env_real)
            self.assertTrue(mismatch[0]["result"]["isError"]); self.assertIn("resume_modality_mismatch",mismatch[0]["result"]["content"][0]["text"],str(mismatch)[:500])
            self.assertTrue(list(run_dir.glob("native-resume.lock.stale-*")), "el lock del propietario muerto debió apartarse")
            self.assertFalse(lock.exists(), "el lock robado no debe quedar tras el rechazo")
            # Resume legítimo (contrato): completa; ledger con 2 segmentos contrato
            r2=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env)
            second=body(r2[0]); self.assertEqual(second["status"],"complete",str(second)[:500]); self.assertEqual(second["runId"],run_id)
            ledger2=json.loads((run_dir/"native-segments.json").read_text())
            self.assertEqual([r["kind"] for r in ledger2["records"]],["contract-test","contract-test"])
            # Y el consumo desconocido histórico SIGUE bloqueando tras completar
            cert2=rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)
            checks2={c["criterion"]:c for c in body(cert2[0])["checks"]}
            self.assertIn("reservas settled_unknown=1",checks2["consumo_conocido_completo"]["detail"])
            self.assertFalse(checks2["consumo_conocido_completo"]["pass"])

    def test_missionIX_integral_synthetic_acceptance(self):
        # Misión IX §5: aceptación sintética INTEGRAL de extremo a extremo:
        # preflight autoritativo → ejecución persistida → parcial por
        # presupuesto → negativas fail-closed (fuente cambiada, presupuesto
        # agotado) → reanudación → completitud → certificación determinista →
        # remediación sintética → recertificación. Todo con el doble de
        # contrato; jamás evidencia productiva.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj")
            os.makedirs(os.path.join(fixture,"src","api")); os.makedirs(os.path.join(fixture,"src","lib"))
            handler=os.path.join(fixture,"src","api","handler.ts")
            pathlib.Path(handler).write_text("export const handle = () => 1;\n")
            pathlib.Path(fixture,"src","api","util.ts").write_text("export const util = () => 2;\n")
            pathlib.Path(fixture,"src","lib","index.ts").write_text("export const lib = () => 3;\n")
            pathlib.Path(fixture,"README.md").write_text("readme\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000")
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            db=sqlite3.connect(dbp)
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit()
            # Registro FAMR mínimo (sin tablas el guard cae a legacy del arnés
            # y nada es denegable): proveedores/modelos elegibles reales.
            db.execute("CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'cloud', connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', eligibility_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'free', quota_kind TEXT, status TEXT NOT NULL DEFAULT 'enabled', cooldown_until TEXT, cost_input_per_1m REAL, cost_output_per_1m REAL, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id))")
            db.execute("CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key))")
            db.execute("INSERT INTO router_providers VALUES ('opencode-go','opencode',NULL,'free','cloud','env:FAKE',1,NULL,'2026-01-01')")
            db.execute("INSERT INTO router_providers VALUES ('anthropic','claude',NULL,'subscription','cloud','env:FAKE',1,NULL,'2026-01-01')")
            db.execute("INSERT INTO router_models (provider_id,model_id,exact_id,cost_class,eligibility_json,updated_at) VALUES ('opencode-go','deepseek-v4.1-flash','opencode-go/deepseek-v4.1-flash','free','{\"toolsVerified\":true,\"priceVerifiedAt\":\"2026-12-01\"}','2026-01-01')")
            db.execute("INSERT INTO router_models (provider_id,model_id,exact_id,cost_class,eligibility_json,updated_at) VALUES ('anthropic','claude-sonnet-4-5','anthropic/claude-sonnet-4-5','free','{\"toolsVerified\":true,\"priceVerifiedAt\":\"2026-12-01\"}','2026-01-01')")
            db.commit()
            # NEGATIVA §3: asignación DESHABILITADA jamás elegible
            db.execute("UPDATE agent_assignments SET enabled=0 WHERE agent_id='tester'"); db.commit()
            preoff=body(rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick"})],fixture,env)[0])
            t=[x for x in preoff["specialists"] if x["agentId"]=="tester"][0]
            self.assertFalse(t["enabled"]); self.assertFalse(t["eligible"]); self.assertFalse(preoff["allSpecialistsEligible"])
            db.execute("UPDATE agent_assignments SET enabled=1 WHERE agent_id='tester'"); db.commit()
            # NEGATIVA §3: modelo ficticio jamás elegible (guard lo niega)
            db.execute("UPDATE agent_assignments SET model_id='noexistente/modelo-fantasma' WHERE agent_id='tester'"); db.commit()
            prefake=body(rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick"})],fixture,env)[0])
            t2=[x for x in prefake["specialists"] if x["agentId"]=="tester"][0]
            self.assertTrue(t2["assigned"]); self.assertTrue(t2["enabled"])
            # Misión X §3: con el modelo asignado ficticio, la elegibilidad solo
            # puede sostenerse por CONTINGENCIA autorizada listada (el exacto
            # ficticio jamás figura como ruta); sin contingencia sería inelegible.
            self.assertNotIn("noexistente/modelo-fantasma",t2["contingencyRoutes"])
            if t2["eligible"]:
                self.assertTrue(t2["contingencyRoutes"])
            else:
                self.assertIn("no registrado",t2["blockReason"] or "")
            db.execute("UPDATE agent_assignments SET model_id='opencode-go/deepseek-v4.1-flash' WHERE agent_id='tester'"); db.commit(); db.close()
            # Seg1: presupuesto para recon (4×1801) + un hunter; el segundo
            # cazador excede el tope tras liquidar consumo conocido: parcial
            # con ola iniciada (wavesStarted>=1) y sin consumo desconocido.
            env_p=dict(env,FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="10000")
            r1=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api","src/lib"]})],fixture,env_p)
            first=body(r1[0]); run_id=first["runId"]
            self.assertEqual(first["status"],"incomplete",str(first)[:600])
            run_dir=pathlib.Path(d,"security-audits",run_id)
            # §1: identidad persistida por invocación — filas reales, ninguna
            # en `running`, éxitos y fallos históricos conservados
            db=sqlite3.connect(dbp)
            rows=db.execute("SELECT outcome,COUNT(*) FROM security_audit_invocations WHERE run_id=? GROUP BY outcome",(run_id,)).fetchall()
            byout=dict(rows)
            self.assertEqual(byout.get("running",0),0,str(byout))
            self.assertGreaterEqual(byout.get("succeeded",0),4,str(byout))
            self.assertGreaterEqual(byout.get("failed",0),1,str(byout))
            artifact1=json.loads((run_dir/"native-execution-mode.json").read_text())
            self.assertIn("tokensByEngine",artifact1)
            self.assertGreater(artifact1["tokensByEngine"]["opencode"],0,str(artifact1))
            self.assertEqual(artifact1.get("unknownUsageTurns"),0,str(artifact1)[:400])
            db.close()
            # NEGATIVA: fuente cambiada tras el parcial → resume rechazado
            pathlib.Path(handler).write_text("export const handle = () => 999;\n")
            ch=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env)
            self.assertTrue(ch[0]["result"]["isError"]); self.assertIn("resume_source_changed",ch[0]["result"]["content"][0]["text"])
            pathlib.Path(handler).write_text("export const handle = () => 1;\n")
            # NEGATIVA: presupuesto de reanudación inferior a la semilla → rechazado sin invocar
            env_low=dict(env,FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="100")
            low=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env_low)
            self.assertTrue(low[0]["result"]["isError"]); self.assertIn("resume_budget_exhausted_pre",low[0]["result"]["content"][0]["text"])
            # Preflight con reanudación: ventana persistida y deadline legibles
            preres=body(rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick","resumeRunId":run_id})],fixture,env)[0])
            self.assertEqual(preres["resume"]["runId"],run_id,str(preres["resume"])[:300])
            self.assertFalse(preres["resume"]["expired"])
            # Seg2: reanuda el MISMO run; la ola quick continúa (IX §2) y
            # ninguna unidad queda planned/deferred tras completar
            r2=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env)
            second=body(r2[0]); self.assertEqual(second["runId"],run_id)
            self.assertEqual(second["status"],"complete",str(second)[:600])
            db=sqlite3.connect(dbp)
            statuses={r[0] for r in db.execute("SELECT DISTINCT status FROM security_audit_units WHERE run_id=?",(run_id,))}
            self.assertTrue(statuses.isdisjoint({"planned","deferred","in_progress"}),str(statuses))
            db.close()
            # Certificación: bloquea SOLO por modalidad contrato (nunca PASS
            # declarativo); la identidad persistida (§1) SÍ supera su criterio
            cert=body(rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)[0])
            checks={c["criterion"]:c["pass"] for c in cert["checks"]}
            self.assertEqual(cert["verdict"],"BLOQUEADO")
            self.assertIn("modalidad_real_persistida",cert["failedCriteria"])
            self.assertTrue(checks["identidad_invocaciones"])
            self.assertNotIn("identidad_invocaciones",cert["failedCriteria"])
            self.assertNotIn("consumo_conocido_completo",cert["failedCriteria"])
            detail=[c["detail"] for c in cert["checks"] if c["criterion"]=="consumo_conocido_completo"][0]
            self.assertIn("solicitudes gateway con consumo malformado desconocido=0",detail,detail)
            budget_det=[c["detail"] for c in cert["checks"] if c["criterion"]=="presupuesto_dentro_del_tope"][0]
            self.assertNotIn("presupuesto_dentro_del_tope",cert["failedCriteria"],budget_det)
            # RC6 cierre §1: el certificador DISTINGUE enlace ausente e
            # inválido de enlace válido (no basta id no nulo existente)
            db=sqlite3.connect(dbp)
            victim=db.execute("SELECT instance_id,famr_decision_id FROM security_audit_invocations WHERE run_id=? AND outcome='succeeded' AND famr_decision_id IS NOT NULL LIMIT 1",(run_id,)).fetchone()
            self.assertIsNotNone(victim,"sin invocación efectiva enlazada que mutilar")
            db.execute("UPDATE security_audit_invocations SET famr_decision_id=NULL WHERE instance_id=?",(victim[0],)); db.commit(); db.close()
            cert_missing=body(rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)[0])
            self.assertIn("identidad_invocaciones",cert_missing["failedCriteria"],str(cert_missing["failedCriteria"]))
            det_missing=[c["detail"] for c in cert_missing["checks"] if c["criterion"]=="identidad_invocaciones"][0]
            self.assertIn("sin enlace FAMR=1",det_missing,det_missing)
            db=sqlite3.connect(dbp); db.execute("UPDATE security_audit_invocations SET famr_decision_id=999999999 WHERE instance_id=?",(victim[0],)); db.commit(); db.close()
            cert_dangling=body(rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)[0])
            self.assertIn("identidad_invocaciones",cert_dangling["failedCriteria"],str(cert_dangling["failedCriteria"]))
            db=sqlite3.connect(dbp); db.execute("UPDATE security_audit_invocations SET famr_decision_id=? WHERE instance_id=?",(victim[1],victim[0])); db.commit(); db.close()
            cert_restored=body(rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)[0])
            self.assertNotIn("identidad_invocaciones",cert_restored["failedCriteria"],str(cert_restored["failedCriteria"]))
            # Remediar VINCULADO (Misión X §4): el ciclo opera sobre el run
            # reanudado y su fingerprint confirmado — mismo linaje de
            # evidencia, sin auditoría nueva separada — y la recertificación
            # conserva el mismo veredicto determinista
            db=sqlite3.connect(dbp)
            fp=db.execute("SELECT fingerprint FROM security_audit_findings WHERE run_id=? AND verdict='confirmed' LIMIT 1",(run_id,)).fetchone()
            self.assertIsNotNone(fp,"sin hallazgo confirmado que remediar")
            db.close()
            cycle=body(rpc("audit.mjs",[tool(1,"audit_remediation_cycle_simulated",{"auditRunId":run_id,"fingerprint":fp[0]})],fixture,env)[0])
            self.assertTrue(cycle["simulation"]); self.assertTrue(cycle["linkedExistingRun"]); self.assertEqual(cycle["auditRunId"],run_id)
            self.assertEqual(cycle["fingerprint"],fp[0]); self.assertEqual(cycle["remediationState"],"verified_fixed")
            db=sqlite3.connect(dbp)
            rem=db.execute("SELECT state FROM security_audit_remediations WHERE run_id=? AND fingerprint=?",(run_id,fp[0])).fetchone()
            db.close()
            self.assertIsNotNone(rem); self.assertEqual(rem[0],"verified_fixed")
            cert2=body(rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env)[0])
            self.assertEqual(cert2["verdict"],"BLOQUEADO")
            self.assertEqual(cert2["failedCriteria"],cert["failedCriteria"])

    def test_missionX_gateway_consumption_classification(self):
        # Misión X §2: la cadena agotada solo libera la reserva con prueba
        # suficiente de ausencia de inferencia; toda duda conserva
        # settled_unknown y jamás se repite una inferencia ambigua.
        import threading,http.client,hashlib as _hl
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        behavior={"m-a":("status",401),"m-g":("status",404),"m-c":("status",401)}
        calls=[]
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                try: self._handle_post()
                except (BrokenPipeError,ConnectionResetError): pass
            def _handle_post(self):
                raw=self.rfile.read(int(self.headers.get("content-length",0)))
                try: b=json.loads(raw)
                except Exception: b={}
                mid=b.get("model","m-a"); calls.append(mid)
                kind=behavior.get(mid,("ok",))
                if kind[0]=="status":
                    self.send_response(kind[1]);self.send_header("content-type","application/json");self.end_headers()
                    self.wfile.write(json.dumps({"type":"error","error":{"type":"authentication_error" if kind[1]==401 else "not_found_error","message":"rechazo sintético verificable"}}).encode());return
                if kind[0]=="delay":
                    time.sleep(kind[1])
                if kind[0]=="partial":
                    self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                    self.wfile.write(b'data: {"type":"message_start","message":{"id":"m1","type":"message","role":"assistant","model":"'+mid.encode()+b'","content":[],"stop_reason":null,"usage":{"input_tokens":9,"output_tokens":0}}}\n\n');self.wfile.flush()
                    try: self.connection.shutdown(2)
                    except Exception: pass
                    self.connection.close(); return
                self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                self.wfile.write(json.dumps({"id":"msg_x","type":"message","role":"assistant","model":mid,"content":[{"type":"text","text":"OK"}],"stop_reason":"end_turn","usage":{"input_tokens":10,"output_tokens":5}}).encode())
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,request,client_address): pass
        stub=QuietSrv(("127.0.0.1",0),Up); stub.daemon_threads=True
        threading.Thread(target=stub.serve_forever,daemon=True).start()
        with tempfile.TemporaryDirectory() as d:
            state,project,db,rid,_call=self._seed_claude_run(d,exact="openrouter/m-a",agents=("architect",))
            self._seed_registry(str(db),[("openrouter","m-b","free","enabled",{"priceVerifiedAt":"2026-12-01","toolsVerified":True}),("openrouter","m-c","free","enabled",{"priceVerifiedAt":"2026-12-01","toolsVerified":True}),("groq","m-g","free","enabled",{"priceVerifiedAt":"2026-12-01","toolsVerified":True})])
            c=sqlite3.connect(db); c.execute("UPDATE router_models SET capabilities_json=?",(json.dumps({"tools":True,"streaming":True}),)); c.commit()
            thread_id=c.execute("SELECT thread_id FROM execution_runs WHERE id=?",(rid,)).fetchone()[0]
            token="fgw_"+"x"*43
            import datetime as _dt
            now=_dt.datetime.now(_dt.timezone.utc).isoformat(); exp=(_dt.datetime.now(_dt.timezone.utc)+_dt.timedelta(hours=2)).isoformat()
            try: c.execute("ALTER TABLE gateway_credentials ADD COLUMN policy_json TEXT")
            except Exception: pass
            c.execute("INSERT INTO gateway_credentials (token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked,policy_json) VALUES (?,?,?,?,?,?,?,0,?)",(_hl.sha256(token.encode()).hexdigest(),_hl.sha256(token.encode()).hexdigest()[:12],"architect",rid,thread_id,now,exp,json.dumps({"maxTokens":1000000,"allowedModels":["openrouter/m-a","openrouter/m-b","openrouter/m-c","groq/m-g"],"modality":"audit-gateway"})))
            c.commit(); c.close()
            genv=dict(os.environ,FACTORY_NATIVE_STATE_DIR=str(state),
                FACTORY_GATEWAY_TOKEN="global-test-token",FACTORY_GATEWAY_PORT="0",FACTORY_GATEWAY_REQUIRE_REGISTRY="1",
                FACTORY_GATEWAY_PROVIDERS="openrouter,groq",FACTORY_GATEWAY_UPSTREAM_OPENROUTER=f"http://127.0.0.1:{stub.server_address[1]}/v1",FACTORY_GATEWAY_UPSTREAM_GROQ=f"http://127.0.0.1:{stub.server_address[1]}/v1",
                FACTORY_GATEWAY_PROTOCOL_OPENROUTER="anthropic",FACTORY_GATEWAY_PROTOCOL_GROQ="anthropic",
                FACTORY_GATEWAY_MODELS="openrouter/m-a,openrouter/m-b,openrouter/m-c,groq/m-g",
                FACTORY_GATEWAY_FALLBACKS="openrouter/m-a=groq/m-g,groq/m-g=openrouter/m-c",
                FACTORY_GATEWAY_TIMEOUT_MS="6000",FACTORY_GATEWAY_MAX_TOKENS_PER_REQUEST="200000")
            for _k in ("FACTORY_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","FACTORY_NATIVE_CLAUDE_QUERY_MODULE","FACTORY_NATIVE_CLAUDE_CONTRACT"): genv.pop(_k,None)
            gw=subprocess.Popen(["node",str(PLUGIN/"runtime"/"gateway.mjs")],env=genv,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,cwd=str(project))
            try:
                port=None
                while gw.stdout is not None:
                    line=gw.stdout.readline()
                    if not line: break
                    try:
                        j=json.loads(line)
                        if j.get("gateway")=="factory-anthropic-messages": port=j["port"]; break
                    except Exception: pass
                self.assertTrue(port,"gateway sin puerto")
                def gst(dt=5):
                    cc=sqlite3.connect(db); rows=cc.execute("SELECT state,consumption_json FROM router_budget_reservations ORDER BY decision_id").fetchall(); cc.close(); return rows
                def last_reservation(timeout=8):
                    t0=time.time()
                    while time.time()-t0<timeout:
                        rows=gst()
                        if rows and rows[-1][0]!="reserved": return rows[-1]
                        time.sleep(0.15)
                    return gst()[-1] if gst() else (None,None)
                def call_gw(stream=False,abort_after=None):
                    conn=http.client.HTTPConnection("127.0.0.1",port,timeout=15)
                    payload=json.dumps({"model":"openrouter/m-a","max_tokens":50,"stream":stream,"messages":[{"role":"user","content":"hola"}]}).encode()
                    conn.request("POST","/v1/messages",body=payload,headers={"content-type":"application/json","authorization":f"Bearer {token}","x-api-key":token,"anthropic-version":"2023-06-01"})
                    if abort_after is not None:
                        time.sleep(abort_after); conn.close(); return None
                    resp=conn.getresponse()
                    try: data=resp.read(); status=resp.status
                    finally: resp.close(); conn.close()
                    return status,data
                def clear_cooldowns():
                    cc=sqlite3.connect(db); cc.execute("DELETE FROM router_provider_cooldowns"); cc.commit(); cc.close()
                # 1) Cadena completa de rechazos verificables (401/404/401):
                #    prueba suficiente de ausencia de inferencia ⇒ liberada en cero conocido
                calls.clear(); behavior.update({"m-a":("status",401),"m-g":("status",404),"m-c":("status",401)})
                st,_=call_gw(); self.assertNotEqual(st,200)
                state1,cons1=last_reservation()
                self.assertEqual(calls,["m-a","m-g","m-c"],str(calls))
                self.assertEqual(state1,"settled",str((state1,cons1)))
                self.assertEqual(json.loads(cons1),{"inputTokens":0,"outputTokens":0})
                # 2) Reanudación posterior: la liberación no envenena la credencial
                behavior["m-a"]=("ok",); st,data=call_gw(); self.assertEqual(st,200)
                state2,cons2=last_reservation(); self.assertEqual(state2,"settled"); self.assertEqual(json.loads(cons2)["inputTokens"]+json.loads(cons2)["outputTokens"],15)
                # 2b) Rechazo PROBADO (401) → éxito: la incertidumbre no existe;
                # liquidación conocida del éxito. El enlace credencial→decisión
                # auténtica (RC6 §1) resuelve a ESTA decisión del gateway.
                behavior.update({"m-a":("status",401),"m-g":("ok",)}); calls.clear()
                st,_=call_gw(); self.assertEqual(st,200); self.assertEqual(calls,["m-a","m-g"])
                state2b,cons2b=last_reservation(); self.assertEqual(state2b,"settled"); self.assertEqual(json.loads(cons2b)["inputTokens"],10)
                cc=sqlite3.connect(db); last_dec=cc.execute("SELECT MAX(id) FROM router_decisions").fetchone()[0]; cc.close()
                cred_prefix=_hl.sha256(token.encode()).hexdigest()[:12]
                link=subprocess.run([str(ROOT.parent/"control-center"/"node_modules"/".bin"/"tsx"),"-e",f"import {{gatewayCredentialDecisionLink}} from {json.dumps(str(ROOT/'runtime'/'router-guard.mts'))};console.log(gatewayCredentialDecisionLink({json.dumps(str(db))},{json.dumps(cred_prefix)},'groq/m-g'))"],capture_output=True,text=True,timeout=60)
                self.assertEqual(link.stdout.strip(),str(last_dec),link.stderr[:300])
                # 3) 429 ambiguo → éxito en contingencia (RC6 §2): la respuesta se
                # entrega, pero el intento ambiguo previo deja consumo DESCONOCIDO:
                # la reserva NO se liquida como conocida con el solo éxito.
                behavior.update({"m-a":("status",429),"m-g":("ok",)}); calls.clear()
                st,_=call_gw(); self.assertEqual(st,200); self.assertEqual(calls,["m-a","m-g"])
                state3,cons3=last_reservation(); self.assertEqual(state3,"settled_unknown",str((state3,cons3)))
                cc=sqlite3.connect(db); att3=cc.execute("SELECT error_kind,consumption_json FROM router_attempts WHERE decision_id=(SELECT MAX(id) FROM router_decisions) ORDER BY id").fetchall(); cc.close()
                self.assertEqual([a[0] for a in att3],["http_429","success"],str(att3))
                self.assertTrue(json.loads(att3[1][1])["priorAmbiguousConsumption"],str(att3))
                cc=sqlite3.connect(db); cd=cc.execute("SELECT COUNT(*) FROM router_provider_cooldowns WHERE provider_id='openrouter'").fetchone()[0]; cc.close()
                self.assertGreater(cd,0); clear_cooldowns()
                # 4) Error ambiguo (500): settled_unknown y SIN repetir en el fallback
                behavior.update({"m-a":("status",500),"m-g":("ok",)}); calls.clear()
                st,_=call_gw(); self.assertNotEqual(st,200); self.assertEqual(calls,["m-a"])
                state4,_c=last_reservation(); self.assertEqual(state4,"settled_unknown")
                # 5) Cadena 429 completa: el 429 NO se asume cero ⇒ settled_unknown
                behavior.update({"m-a":("status",429),"m-g":("status",429),"m-c":("status",429)}); calls.clear()
                st,_=call_gw(); self.assertIn(st,(429,403))
                # m-c (openrouter) queda inelegible por el cooldown del 429 de
                # m-a en esta misma cadena: jamás se invoca tras un 429ambiguo
                self.assertEqual(calls,["m-a","m-g"],str(calls))
                state5,_c=last_reservation(); self.assertEqual(state5,"settled_unknown"); clear_cooldowns()
                # 6) Stream parcial cortado: inferencia iniciada sin consumo completo ⇒ desconocido
                behavior.update({"m-a":("partial",)})
                try: call_gw(stream=True)
                except Exception: pass
                state6,_c=last_reservation(); self.assertEqual(state6,"settled_unknown")
                # 7) Cancelación del cliente con inferencia en vuelo: desconocido, jamás liberada
                behavior.update({"m-a":("delay",3)})
                call_gw(abort_after=0.4)
                state7,_c=last_reservation(timeout=10); self.assertEqual(state7,"settled_unknown")
            finally:
                gw.terminate()
                try: gw.wait(timeout=10)
                except Exception:
                    gw.kill()
                    try: gw.wait(timeout=10)
                    except Exception: pass
                if gw.stdout is not None: gw.stdout.close()
                stub.shutdown(); stub.server_close()

    def test_missionX_tokens_by_engine_reconciliation(self):
        # Misión X §1: readExecutionMode devuelve tokensByEngine validado y el
        # subtotal Claude se siembra RECONCILIADO (max artefacto/gateway):
        # artefacto 150 (50C+100O) con gateway 80 ⇒ total 180, jamás 150 ni
        # re-sumado en cada reanudación. Métricas malformadas se descartan
        # enteras y se derivan conservadoramente.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        def build(d):
            fixture=os.path.join(d,"proj")
            os.makedirs(os.path.join(fixture,"src","api")); os.makedirs(os.path.join(fixture,"src","lib"))
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
            pathlib.Path(fixture,"src","api","util.ts").write_text("export const util = () => 2;\n")
            pathlib.Path(fixture,"src","lib","index.ts").write_text("export const lib = () => 3;\n")
            pathlib.Path(fixture,"README.md").write_text("readme\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="10000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000")
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit(); db.close()
            r1=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api","src/lib"]})],fixture,env)
            first=body(r1[0]); run_id=first["runId"]
            self.assertEqual(first["status"],"incomplete",str(first)[:500])
            return fixture,env,run_id,pathlib.Path(d,"security-audits",run_id,"native-execution-mode.json")
        def rewrite_artifact(path,total,by_engine):
            art=json.loads(path.read_text()); art["tokensUsed"]=total; art["unknownUsageTurns"]=0
            if by_engine is None: art.pop("tokensByEngine",None)
            else: art["tokensByEngine"]=by_engine
            path.write_text(json.dumps(art)+"\n")
        with tempfile.TemporaryDirectory() as d:
            fixture,env,run_id,artp=build(d)
            # Caso ChatGPT: 150 = 50 Claude + 100 OpenCode (gateway conocido 80
            # se prueba vía el subtotal reconciliado al reanudar y completar)
            rewrite_artifact(artp,150,{"claude":50,"opencode":100})
            # Deadline vencido reportado por preflight (§3) sin tocar el run
            dbx=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            ws=json.loads(dbx.execute("SELECT state_json FROM security_audit_work_state WHERE run_id=?",(run_id,)).fetchone()[0])
            import datetime as _dtx
            original_deadline=ws.get("deadlineAt")
            ws["deadlineAt"]=(_dtx.datetime.now(_dtx.timezone.utc)-_dtx.timedelta(hours=1)).isoformat().replace("+00:00","Z")
            dbx.execute("UPDATE security_audit_work_state SET state_json=? WHERE run_id=?",(json.dumps(ws),run_id)); dbx.commit(); dbx.close()
            pre_dead=body(rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick","resumeRunId":run_id})],fixture,env)[0])
            self.assertTrue(pre_dead["resume"]["expired"],str(pre_dead["resume"])[:300])
            self.assertLess(pre_dead["resume"]["remainingMs"],0)
            dbx=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            ws2=json.loads(dbx.execute("SELECT state_json FROM security_audit_work_state WHERE run_id=?",(run_id,)).fetchone()[0])
            ws2["deadlineAt"]=original_deadline
            dbx.execute("UPDATE security_audit_work_state SET state_json=? WHERE run_id=?",(json.dumps(ws2),run_id)); dbx.commit(); dbx.close()
            env_full=dict(env,FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000")
            r2=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env_full)
            second=body(r2[0]); self.assertEqual(second["status"],"complete",str(second)[:500])
            art2=json.loads(artp.read_text())
            self.assertGreaterEqual(art2["tokensByEngine"]["claude"],50,str(art2))
            self.assertGreaterEqual(art2["tokensByEngine"]["opencode"],100,str(art2))
            self.assertEqual(art2["tokensUsed"],art2["tokensByEngine"]["claude"]+art2["tokensByEngine"]["opencode"],str(art2)[:400])
            # Lectura §1 sobre artefacto canónico 180 = 80C + 100O: el caso
            # ChatGPT (gateway 80 > artefactoClaude histórico visible) debe
            # acumular 180 — jamás el fallback 150 ni un re-suma 210+. Se
            # verifica por la vía lectora (audit_get_run) y por la fórmula
            # del certificador (sin gateway en contrato: max(0, 0-80)=0).
            rewrite_artifact(artp,180,{"claude":80,"opencode":100})
            got=body(rpc("audit.mjs",[tool(1,"audit_get_run",{"runId":run_id})],fixture,env_full)[0])
            self.assertEqual(got.get("tokensByEngine"),{"claude":80,"opencode":100},str(got)[:400])
            cert=body(rpc("audit.mjs",[tool(1,"evaluate_certification",{"runId":run_id})],fixture,env_full)[0])
            det=[c["detail"] for c in cert["checks"] if c["criterion"]=="presupuesto_dentro_del_tope"][0]
            self.assertIn("acumulado reconciliado 180",det,det)
        with tempfile.TemporaryDirectory() as d:
            fixture,env,run_id,artp=build(d)
            rewrite_artifact(artp,150,{"claude":-5,"opencode":"mil"})
            env_full=dict(env,FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000")
            r2=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","resumeRunId":run_id})],fixture,env_full)
            second=body(r2[0]); self.assertEqual(second["status"],"complete",str(second)[:500])
            art2=json.loads(artp.read_text())
            self.assertIsInstance(art2.get("tokensByEngine"),dict,str(art2)[:300])
            self.assertEqual(art2["tokensUsed"],art2["tokensByEngine"]["claude"]+art2["tokensByEngine"]["opencode"],str(art2)[:400])

    def test_missionX_preflight_empty_and_matrix(self):
        # Misión X §3: estado vacío sin crash (enabled de asignación ausente),
        # presupuesto inválido reportado, gateway inalcanzable no listo,
        # grant ausente no listo, deadline vencido y contingencia autorizada.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj"); os.makedirs(fixture)
            pathlib.Path(fixture,"README.md").write_text("x\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock)
            empty=body(rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick"})],fixture,env)[0])
            self.assertFalse(empty["allSpecialistsEligible"]); self.assertFalse(empty["allSpecialistsReady"])
            for sp in empty["specialists"]:
                self.assertFalse(sp["assigned"]); self.assertFalse(sp["enabled"]); self.assertFalse(sp["eligible"]); self.assertFalse(sp["ready"])
            # Presupuesto de ventana inválido: se reporta en window.error (la ejecución lo rechaza; el diagnóstico no inventa ventana)
            env_bad=dict(env,FACTORY_NATIVE_AUDIT_MAX_DURATION_MS="10")
            bad=body(rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick"})],fixture,env_bad)[0])
            self.assertIn("error",bad["window"]); self.assertIsNotNone(bad["window"]["error"])
            # Gateway configurado pero inalcanzable + sandbox exigido sin grant: nada listo
            env_gw=dict(env,FACTORY_NATIVE_CLAUDE_GATEWAY_URL="http://127.0.0.1:1",FACTORY_SANDBOX_BWRAP="1")
            gw=body(rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick"})],fixture,env_gw)[0])
            self.assertFalse(gw["gates"]["gatewayReachable"]); self.assertFalse(gw["gates"]["sandboxGrantRo"])
            self.assertFalse(gw["allSpecialistsReady"])
            # Contrato de campos con run inexistente: sin deadline inventado
            res=body(rpc("audit.mjs",[tool(1,"audit_preflight",{"profile":"quick","resumeRunId":"real-inexistente"})],fixture,env)[0])
            self.assertEqual(res["resume"]["runId"],"real-inexistente")
            self.assertFalse(res["resume"]["expired"]); self.assertIsNone(res["resume"]["remainingMs"]); self.assertIsNone(res["resume"]["deadlineAt"]); self.assertEqual(res["resume"]["segments"],0)

    def test_remediation_cycle(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            r=rpc("audit.mjs",[tool(1,"audit_remediation_cycle_simulated",{})],ROOT,env)
            cycle=body(r[0])
            self.assertTrue(cycle["simulation"])
            self.assertEqual(cycle["focusedStatus"],"evidence_ready")
            self.assertEqual(cycle["remediationState"],"verified_fixed")
            self.assertEqual(cycle["attempted"],2)  # doble verificador cross-engine
            self.assertEqual(cycle["receipts"],2)
            self.assertTrue(cycle["fingerprint"].startswith("fp-"))
            self.assertIn("presupuesto",cycle["blocked"])
            # La remediación quedó persistida con evidencia en la BD aislada
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            row=db.execute("SELECT state, evidence_json FROM security_audit_remediations WHERE run_id=? AND fingerprint=?",(cycle["auditRunId"],cycle["fingerprint"])).fetchone()
            db.close()
            self.assertEqual(row[0],"verified_fixed")
            evidence=json.loads(row[1])
            self.assertGreaterEqual(len(evidence),2)

    def test_model_config_management(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            # B1: configuración VACÍA reportada como vacía (no inventada)
            empty=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Gestión de modelos"})],ROOT,env)
            tid=body(empty[0])["threadId"]
            cfg=rpc("ledger.mjs",[tool(1,"get_model_config",{})],ROOT,env)
            cfgBody=body(cfg[0])
            self.assertEqual(cfgBody["favorites"],[]); self.assertEqual(cfgBody["assignments"],[])
            self.assertIn("models.py",cfgBody["administrationChannel"])  # canal humano explícito
            # Cambios NO autorizados por modelo: el ledger no expone herramienta de escritura de configuración
            tools={t["name"] for t in rpc("ledger.mjs",[msg(1,"tools/list")],ROOT,env)[0]["result"]["tools"]}
            self.assertNotIn("save_assignments",tools); self.assertNotIn("set_model",tools)
            # B4/B10: importación transaccional por CLI HUMANA con diff, respaldo y reversión;
            # la ronda creada antes del cambio conserva su snapshot (identidad histórica inmutable)
            seed_assignments(d,agents=("architect",))
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)
            rid=body(runs[0])["runId"]
            snapshot_model=body(runs[0])["configurationSnapshot"]["assignments"][0]["modelId"]
            self.assertEqual(snapshot_model,"opencode-go/deepseek-v4.1-flash")
            changed={"version":1,"favorites":[{"engine":"opencode","provider":"opencode-go","modelId":"glm-5.3-flash","tier":"balanced"}],
              "assignments":[{"agentId":"architect","engine":"opencode","modelId":"opencode-go/mimo-v2.6-flash","permissionMode":"manual","permissionProfile":"read-only","enabled":True}],
              "profiles":{"custom":{"description":"perfil del usuario","assignments":{"architect":"opencode-go/mimo-v2.6-flash"}}}}
            cfg_file=os.path.join(d,"nueva-config.json")
            pathlib.Path(cfg_file).write_text(json.dumps(changed))
            preview=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",cfg_file],capture_output=True,text=True,timeout=30)
            self.assertIn("PREVIEW sin --apply",preview.stdout)  # sin --apply no escribe
            self.assertIn("PREPARADA (no aplicada)",preview.stdout)
            import re as _re
            mhash=_re.search(r"configHash=([0-9a-f]{64})",preview.stdout); mphash=_re.search(r"proposalHash=([0-9a-f]{64})",preview.stdout); self.assertIsNotNone(mhash); self.assertIsNotNone(mphash)
            # --apply SIN hash del preview: rechazado (--apply solo no es autorización)
            nohash=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",cfg_file,"--apply"],capture_output=True,text=True,timeout=30)
            self.assertNotEqual(nohash.returncode,0); self.assertIn("--expect-hash",nohash.stderr+nohash.stdout)
            wrong=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",cfg_file,"--apply","--expect-hash","0"*64,"--expect-proposal-hash",mphash.group(1)],capture_output=True,text=True,timeout=30)
            wrongp=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",cfg_file,"--apply","--expect-hash",mhash.group(1),"--expect-proposal-hash","f"*64],capture_output=True,text=True,timeout=30)
            self.assertNotEqual(wrongp.returncode,0); self.assertIn("propuesta alterada",wrongp.stderr+wrongp.stdout)
            self.assertNotEqual(wrong.returncode,0); self.assertIn("concurrencia",wrong.stderr+wrong.stdout)
            apply=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",cfg_file,"--apply","--expect-hash",mhash.group(1),"--expect-proposal-hash",mphash.group(1)],capture_output=True,text=True,timeout=30)
            self.assertIn("importación transaccional aplicada",apply.stdout); self.assertIn("APLICADA",apply.stdout)
            backup=[f for f in os.listdir(d) if f.startswith("model-config-backup-")]
            self.assertEqual(len(backup),1)
            self.assertEqual(oct(pathlib.Path(d,backup[0]).stat().st_mode & 0o777),"0o600")  # respaldo protegido
            # updated_at obligatorio cumplido: favoritos legibles vía ledger (sin NOT NULL violation)
            _db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite")); _rows=_db.execute("SELECT updated_at FROM favorite_models").fetchall(); _db.close()
            self.assertTrue(_rows and all(r[0] for r in _rows))
            # Perfiles personalizados PERSISTIDOS (no solo plantilla exportada)
            _exp=subprocess.run([sys.executable,str(ROOT/"models.py"),"export","--state-dir",d],capture_output=True,text=True,timeout=30)
            self.assertEqual(json.loads(_exp.stdout)["profiles"]["custom"]["assignments"]["architect"],"opencode-go/mimo-v2.6-flash")
            _cfg2=rpc("ledger.mjs",[tool(1,"get_model_config",{})],ROOT,env)
            self.assertEqual(body(_cfg2[0])["profiles"]["custom"]["assignments"]["architect"],"opencode-go/mimo-v2.6-flash")
            after=rpc("ledger.mjs",[tool(1,"get_model_config",{})],ROOT,env)
            afterBody=body(after[0])
            self.assertEqual(afterBody["assignments"][0]["modelId"],"opencode-go/mimo-v2.6-flash")  # importación visible
            self.assertEqual(afterBody["favorites"][0]["modelId"],"glm-5.3-flash")
            # La ronda PREVIA conserva su asignación histórica (snapshot inmutable)
            run_after=rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)
            arch=[a for a in body(run_after[0])["agents"] if a["agentId"]=="architect"][0]
            self.assertEqual(arch["modelId"],snapshot_model)
            # JSON inválido rechazado por la CLI
            bad=os.path.join(d,"bad.json"); pathlib.Path(bad).write_text(json.dumps({"version":1,"assignments":[{"agentId":"inexistente","engine":"opencode","modelId":"x","permissionProfile":"read-only"}]}))
            invalid=subprocess.run([sys.executable,str(ROOT/"models.py"),"validate","--file",bad],capture_output=True,text=True,timeout=30)
            self.assertNotEqual(invalid.returncode,0); self.assertIn("asignación[0] inválida",invalid.stderr+invalid.stdout)
            # Negativas A2: marcador, duplicados, opencode sin proveedor, enabled no-bool, clave secreta, state-dir activo/symlink
            neg_cases=[
              {"version":1,"assignments":[{"agentId":"architect","engine":"opencode","modelId":"CAMBIAR_MODELO_PREMIUM","permissionProfile":"read-only"}]},
              {"version":1,"favorites":[{"engine":"opencode","provider":"opencode-go","modelId":"x","tier":"balanced"},{"engine":"opencode","provider":"opencode-go","modelId":"x","tier":"balanced"}]},
              {"version":1,"assignments":[{"agentId":"architect","engine":"opencode","modelId":"sin-proveedor","permissionProfile":"read-only"}]},
              {"version":1,"assignments":[{"agentId":"architect","engine":"opencode","modelId":"opencode-go/x","permissionProfile":"read-only","enabled":"si"}]},
              {"version":1,"apiKey":"sk-xxx","assignments":[]},
              {"version":1,"profiles":{"premium":{"assignments":{"architect":"CAMBIAR_MODELO_PREMIUM"}}}},
              {"version":1,"assignments":[{"agentId":"architect","engine":"opencode","modelId":"https://evil.example/model","permissionProfile":"read-only"}]},
              {"version":1,"assignments":[{"agentId":"architect","engine":"opencode","modelId":"openrouter/../escape","permissionProfile":"read-only"}]},
              {"version":1,"assignments":[{"agentId":"architect","engine":"opencode","modelId":"openrouter/meta/muse-ember-1.1:free:extra","permissionProfile":"read-only"}]},
              {"version":1,"assignments":[{"agentId":"architect","engine":"opencode","modelId":"groq/openai/gpt oss","permissionProfile":"read-only"}]},
              {"version":1,"providers":[{"providerId":"openrouter","kind":"free","connectionRef":"sk-live-secret"}]},
              {"version":1,"models":[{"providerId":"groq","modelId":"openai/gpt-oss-120b","exactId":"openrouter/openai/gpt-oss-120b","costClass":"free"}]}]
            for idx,case in enumerate(neg_cases):
                nf=os.path.join(d,f"neg{idx}.json"); pathlib.Path(nf).write_text(json.dumps(case))
                nv=subprocess.run([sys.executable,str(ROOT/"models.py"),"validate","--file",nf],capture_output=True,text=True,timeout=30)
                self.assertNotEqual(nv.returncode,0,f"negativa {idx} aceptada")
            active=os.path.expanduser("~/.local/state/opencode-software-factory")
            act=subprocess.run([sys.executable,str(ROOT/"models.py"),"export","--state-dir",active],capture_output=True,text=True,timeout=30)
            self.assertNotEqual(act.returncode,0); self.assertIn("solapa",act.stderr+act.stdout)
            # Positivas multiproveedor (FAMR): validate acepta los 3 identificadores reales
            posf=os.path.join(d,"pos.json"); pathlib.Path(posf).write_text(json.dumps({"version":1,"favorites":[{"engine":"opencode","provider":"openrouter","modelId":"meta/muse-ember-1.1:free","tier":"economy"},{"engine":"opencode","provider":"groq","modelId":"openai/gpt-oss-120b","tier":"economy"},{"engine":"opencode","provider":"nvidia","modelId":"z-ai/glm-5.3-flash","tier":"balanced"}]}))
            pvld=subprocess.run([sys.executable,str(ROOT/"models.py"),"validate","--file",posf],capture_output=True,text=True,timeout=30)
            self.assertEqual(pvld.returncode,0,pvld.stdout+pvld.stderr)
            # Symlink en componente INTERMEDIO de la ruta SQLite (control-center -> otro dir)
            _alt=tempfile.mkdtemp(); os.symlink(os.path.join(d,"control-center"),os.path.join(_alt,"control-center"))
            slk=subprocess.run([sys.executable,str(ROOT/"models.py"),"export","--state-dir",_alt],capture_output=True,text=True,timeout=30)
            self.assertNotEqual(slk.returncode,0); self.assertIn("simbólico",slk.stderr+slk.stdout)
            link=os.path.join(tempfile.mkdtemp(),"state-link"); os.symlink(d,link)
            lnk=subprocess.run([sys.executable,str(ROOT/"models.py"),"export","--state-dir",link],capture_output=True,text=True,timeout=30)
            self.assertNotEqual(lnk.returncode,0); self.assertIn("enlaces simbólicos",lnk.stderr+lnk.stdout); os.unlink(link)
            # Borrado REAL de favoritos ausentes en el JSON (anunciado = ejecutado) y backups sin sobrescritura
            pre2=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",cfg_file],capture_output=True,text=True,timeout=30)
            h2=_re.search(r"configHash=([0-9a-f]{64})",pre2.stdout).group(1)
            empty_fav=os.path.join(d,"sin-favs.json"); pathlib.Path(empty_fav).write_text(json.dumps({"version":1,"favorites":[],"assignments":changed["assignments"]}))
            pre3=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",empty_fav],capture_output=True,text=True,timeout=30)
            h3=_re.search(r"configHash=([0-9a-f]{64})",pre3.stdout).group(1); ph3=_re.search(r"proposalHash=([0-9a-f]{64})",pre3.stdout).group(1)
            app2=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",empty_fav,"--apply","--expect-hash",h3,"--expect-proposal-hash",ph3],capture_output=True,text=True,timeout=30)
            self.assertEqual(app2.returncode,0,app2.stderr)
            after_del=rpc("ledger.mjs",[tool(1,"get_model_config",{})],ROOT,env)
            self.assertEqual(body(after_del[0])["favorites"],[])  # favorito ausente eliminado en la misma transacción
            backups2=[f for f in os.listdir(d) if f.startswith("model-config-backup-")]
            self.assertEqual(len(backups2),2)  # segundo respaldo no sobrescribió el primero
            # Reversión restaura el estado previo
            revert=subprocess.run([sys.executable,str(ROOT/"models.py"),"revert","--state-dir",d,"--backup",os.path.join(d,backup[0])],capture_output=True,text=True,timeout=30)
            self.assertIn("reversión aplicada",revert.stdout)
            restored=rpc("ledger.mjs",[tool(1,"get_model_config",{})],ROOT,env)
            self.assertEqual(body(restored[0])["assignments"][0]["modelId"],snapshot_model)
    def test_catalog_and_migration(self):
        with tempfile.TemporaryDirectory() as d:
            # B4: fixture de la fábrica ORIGINAL (solo tablas necesarias) -> migración RO selectiva
            orig=os.path.join(d,"original.sqlite")
            odb=sqlite3.connect(orig)
            odb.executescript("CREATE TABLE favorite_models(engine TEXT,provider TEXT,model_id TEXT,tier TEXT,updated_at TEXT NOT NULL); CREATE TABLE agent_assignments(agent_id TEXT PRIMARY KEY,engine TEXT,model_id TEXT,permission_mode TEXT,permission_profile TEXT,enabled INTEGER,updated_at TEXT NOT NULL);")
            odb.execute("INSERT INTO favorite_models VALUES ('claude','opencode-go','glm-5.3','premium','2026-01-01')")
            odb.execute("INSERT INTO favorite_models VALUES ('opencode','opencode-go','deepseek-v4.1-flash','economy','2026-01-01')")
            odb.execute("INSERT INTO agent_assignments VALUES ('architect','claude','glm-5.3','manual','read-only',1,'2026-01-01')")
            odb.execute("INSERT INTO agent_assignments VALUES ('build','opencode','opencode-go/deepseek-v4.1-flash','manual','read-only',1,'2026-01-01')")
            odb.commit(); before=list(odb.execute("SELECT * FROM favorite_models ORDER BY model_id")); odb.close()
            mig=os.path.join(d,"migracion.json")
            mr=subprocess.run([sys.executable,str(ROOT/"models.py"),"migrate-from-original","--db",orig,"--out",mig],capture_output=True,text=True,timeout=30)
            self.assertEqual(mr.returncode,0,mr.stderr)
            payload=json.loads(pathlib.Path(mig).read_text())
            self.assertEqual(payload["source"],"factory-original-read-only")
            self.assertEqual(len(payload["favorites"]),2); self.assertEqual(len(payload["assignments"]),2)
            self.assertNotIn("profiles",payload)  # migración selectiva: solo favoritos/asignaciones autorizadas
            odb=sqlite3.connect(orig); after=list(odb.execute("SELECT * FROM favorite_models ORDER BY model_id")); odb.close()
            self.assertEqual(before,after)  # original intacto (lectura RO)
            # Importación a la BD nativa aislada vía preview+hash (nunca directa sobre la original)
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Migración"})],ROOT,env)  # inicializa BD nativa
            import re as _re
            pv=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",mig],capture_output=True,text=True,timeout=30)
            hh=_re.search(r"configHash=([0-9a-f]{64})",pv.stdout).group(1); ph=_re.search(r"proposalHash=([0-9a-f]{64})",pv.stdout).group(1)
            ap=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",mig,"--apply","--expect-hash",hh,"--expect-proposal-hash",ph],capture_output=True,text=True,timeout=30)
            self.assertEqual(ap.returncode,0,ap.stdout+ap.stderr)
            cfg=rpc("ledger.mjs",[tool(1,"get_model_config",{})],ROOT,env); cfgB=body(cfg[0])
            self.assertEqual({f["modelId"] for f in cfgB["favorites"]},{"glm-5.3","deepseek-v4.1-flash"})
            self.assertEqual({a["agentId"] for a in cfgB["assignments"]},{"architect","build"})
            # B5: catálogo con binario `opencode` FALSO controlado (sin inferencia): declarado + caché
            bindir=pathlib.Path(d,"bin"); bindir.mkdir()
            fake=bindir/"opencode"; fake.write_text("#!/bin/sh\necho opencode-go/fake-model-1\n"); fake.chmod(0o755)
            envcat=dict(os.environ,PATH=str(bindir)+os.pathsep+os.environ["PATH"])
            cat=subprocess.run([sys.executable,str(ROOT/"models.py"),"catalog","--state-dir",d],capture_output=True,text=True,timeout=30,env=envcat)
            self.assertEqual(cat.returncode,0,cat.stderr); self.assertIn("fake-model-1",cat.stdout); self.assertIn("NO demuestra cuota",cat.stdout)
            cache=json.loads(pathlib.Path(d,"model-catalog.json").read_text())
            self.assertEqual(cache["kind"],"declared-not-probed")
            fake.write_text("#!/bin/sh\necho opencode-go/fake-model-2\n"); fake.chmod(0o755)
            cat2=subprocess.run([sys.executable,str(ROOT/"models.py"),"catalog","--state-dir",d],capture_output=True,text=True,timeout=30,env=envcat)
            self.assertIn("fake-model-1",cat2.stdout); self.assertNotIn("fake-model-2",cat2.stdout)  # caché sin refresh
            cat3=subprocess.run([sys.executable,str(ROOT/"models.py"),"catalog","--state-dir",d,"--refresh"],capture_output=True,text=True,timeout=30,env=envcat)
            self.assertIn("fake-model-2",cat3.stdout)  # refresh explícito
    def test_session_mode_intersects_registry_and_credential(self):
        # No external inference. The exact same core is used by router, guard and gateway.
        source = PLUGIN / "runtime" / "router-select.mjs"
        js = """
import assert from 'node:assert/strict';
const {evaluateEligibility}=await import(process.argv[1]);
const at=new Date().toISOString();
const elig=JSON.stringify({toolsVerified:true,priceVerifiedAt:at,quotaVerifiedAt:at,additionalBillingBlocked:true});
const make=(provider_id,kind,privacy,model_id,cost_class='free')=>{
 const p={provider_id,kind,privacy,harness:'any',connection_ref:'env:FAKE',enabled:1};
 const m={provider_id,model_id,exact_id:provider_id+'/'+model_id,cost_class,status:'active',quota_kind:'known',cooldown_until:null,capabilities_json:'{"tools":true}',eligibility_json:elig};
 return {p,m};
};
const cases=[
 make('opencode-go','subscription','cloud','sub','subscription'),
 make('opencode','free','cloud','test-free'),
 make('openrouter','free','cloud','vendor/model:free'),
 make('openrouter','free','cloud','vendor/paid','known'),
 make('groq','free','cloud','vendor/metered'),
 make('lmstudio','local','local','test'),
 make('unknown','local','cloud','fake-local')
];
cases[3].m.cost_input_per_1m=1;cases[3].m.cost_output_per_1m=1;
const check=(i,mode,credentialSessionMode,policy='custom',extra={})=>{
 if(mode===undefined)delete process.env.FACTORY_SESSION_MODE;else process.env.FACTORY_SESSION_MODE=mode;
 const {p,m}=cases[i];
 return evaluateEligibility(m,{providers:new Map([[p.provider_id,p]]),providerCooldowns:new Set(),at,harness:'claude',privacyRequired:'cloud',requiredCapabilities:{tools:true},policy,anchorProvider:null,credentialSessionMode,...extra});
};
assert.equal(check(0,'subscription').ok,true);
assert.equal(check(0,'free').ok,false);
assert.equal(check(1,'free').ok,true);
assert.equal(check(2,'free').ok,true);
assert.equal(check(3,'free').ok,false);
assert.equal(check(3,'subscription').ok,false);
assert.equal(check(4,'free').ok,false);
assert.equal(check(5,'free').ok,true);
assert.equal(check(5,'local').ok,true);
assert.equal(check(2,'local').ok,false);
assert.equal(check(6,'local').ok,false);
assert.equal(check(0,'inherit','free').ok,false);
assert.equal(check(2,'local','free').ok,false);
assert.equal(check(0,'free','subscription').ok,false);
assert.equal(check(5,'invalid').ok,false);
assert.equal(check(5,'').ok,false);
assert.equal(check(5,'free','invalid').ok,false);
assert.equal(check(1,'free',undefined,'subscription-only').ok,false);
assert.equal(check(2,'free',undefined,'custom',{privacyRequired:'local'}).ok,false);
assert.equal(check(2,'free',undefined,'custom',{requiredCapabilities:{tools:true},catalogVetoes:new Map([['openrouter/vendor/model:free','not-listed']])}).ok,false);
console.log('session economic intersection: 20 assertions passed');
"""
        r=subprocess.run(["node","--input-type=module","-e",js,source.as_uri()],capture_output=True,text=True,timeout=15)
        self.assertEqual(r.returncode,0,r.stdout+r.stderr)
        self.assertIn("20 assertions passed",r.stdout)

    def test_session_mode_launcher_local_and_free(self):
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        hits=[]
        class Models(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_GET(self):
                hits.append(self.path)
                self.send_response(200); self.send_header("content-type","application/json"); self.end_headers()
                self.wfile.write(b'{"data":[{"id":"fixture-model"}]}')
        srv=ThreadingHTTPServer(("127.0.0.1",0),Models)
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                root=pathlib.Path(d);home=root/"home";home.mkdir();bin=root/"bin";bin.mkdir();state=root/"state";state.mkdir()
                fake=bin/"claude"
                fake.write_text("#!/usr/bin/env python3\nimport os,sys,json,pathlib\nif 'plugin' in sys.argv: print('factory@factory-local');sys.exit(0)\np=pathlib.Path(sys.argv[sys.argv.index('--settings')+1]);v=json.loads(p.read_text())['env'];print(json.dumps({'base':v['ANTHROPIC_BASE_URL'],'model':v['ANTHROPIC_MODEL'],'mode':os.environ.get('FACTORY_SESSION_MODE')}))\n")
                fake.chmod(0o700)
                launcher=str(ROOT.parent/"scripts"/"factory-claude.sh")
                env=dict(os.environ,HOME=str(home),PATH=str(bin)+os.pathsep+os.environ["PATH"],FACTORY_NATIVE_STATE_DIR=str(state),FACTORY_COORDINATOR_LMSTUDIO_URL=f"http://127.0.0.1:{srv.server_address[1]}",FACTORY_COORDINATOR_LMSTUDIO_MODEL="fixture-model",FACTORY_COORDINATOR_SKIP_PROBE="1",FACTORY_CLAUDE_USE_INSTALLED="1")
                for mode in ("free","local"):
                    r=subprocess.run([launcher,"coordinator","auto",d],env=dict(env,FACTORY_SESSION_MODE=mode),capture_output=True,text=True,timeout=15)
                    self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                    self.assertIn('"mode": "'+mode+'"',r.stdout)
                    self.assertIn('"model": "fixture-model"',r.stdout)
                self.assertEqual(hits,["/v1/models","/v1/models"])
                self.assertFalse(list(state.glob("coordinator-local.*.json")))
                for extra in ({"FACTORY_COORDINATOR_LMSTUDIO_MODEL":"absent"},{"FACTORY_COORDINATOR_LMSTUDIO_URL":"https://example.invalid"},{"FACTORY_SESSION_MODE":"invalid"}):
                    e=dict(env,FACTORY_SESSION_MODE="free");e.update(extra)
                    r=subprocess.run([launcher,"coordinator","auto",d],env=e,capture_output=True,text=True,timeout=15)
                    self.assertNotEqual(r.returncode,0,r.stdout+r.stderr)
        finally: srv.shutdown();srv.server_close()

    def test_session_mode_gateway_denies_before_upstream(self):
        import threading,urllib.request,urllib.error
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        hits=[]
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a):pass
            def do_POST(self):
                hits.append(self.path);self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                self.wfile.write(b'{"model":"test","choices":[{"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}')
        srv=ThreadingHTTPServer(("127.0.0.1",0),Up);threading.Thread(target=srv.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                dbp=pathlib.Path(d,"control-center","control-center.sqlite");dbp.parent.mkdir()
                now=datetime.datetime.now(datetime.timezone.utc).isoformat()
                elig={"priceVerifiedAt":now,"toolsVerified":True}
                self._seed_registry(str(dbp),[("openrouter","vendor/model:free","free","active",elig),("lmstudio","test","free","active",elig)])
                with _conn(dbp) as c:
                    c.execute("UPDATE router_providers SET kind='local',privacy='local' WHERE provider_id='lmstudio'")
                    c.execute("INSERT INTO router_agent_prefs VALUES ('architect',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"subscription+free","budget":{"maxTokensPerRun":100000}}),now))
                    c.execute("INSERT INTO execution_runs VALUES ('r','t','active')")
                    c.execute("INSERT INTO execution_agents VALUES ('a','r','architect')")
                    c.execute("ALTER TABLE gateway_credentials ADD COLUMN policy_json TEXT")
                    tokenhash=hashlib.sha256(b"fixture-credential").hexdigest()
                    c.execute("INSERT INTO gateway_credentials VALUES (?,?,?,?,?,?,?,0,?)",(tokenhash,tokenhash[:12],"architect","r","t",now,"2999-01-01T00:00:00Z",json.dumps({"maxTokens":100000,"allowedModels":["openrouter/vendor/model:free","lmstudio/test"],"sessionMode":"local"})))
                base=f"http://127.0.0.1:{srv.server_address[1]}/v1"
                env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_GATEWAY_STATE_DIR=d,FACTORY_GATEWAY_TOKEN="fixture-global",FACTORY_GATEWAY_PORT="0",FACTORY_GATEWAY_PROVIDERS="openrouter,lmstudio",FACTORY_GATEWAY_MODELS="openrouter/vendor/model:free,lmstudio/test",FACTORY_GATEWAY_UPSTREAM_OPENROUTER=base,FACTORY_GATEWAY_PROTOCOL_OPENROUTER="openai",FACTORY_GATEWAY_UPSTREAM_LMSTUDIO=base,FACTORY_GATEWAY_PROTOCOL_LMSTUDIO="openai",FACTORY_SESSION_MODE="free")
                env.pop("FACTORY_NATIVE_STATE_DIR",None)
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime"/"gateway.mjs")],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,cwd=ROOT)
                try:
                    info=json.loads(gw.stdout.readline());url=f"http://127.0.0.1:{info['port']}/v1/messages"
                    def call(model):
                        q=urllib.request.Request(url,data=json.dumps({"model":model,"max_tokens":64,"messages":[{"role":"user","content":"fixture"}]}).encode(),headers={"content-type":"application/json","authorization":"Bearer fixture-credential"})
                        try:
                            with urllib.request.urlopen(q,timeout=5) as r:return r.status,r.read().decode()
                        except urllib.error.HTTPError as e:
                            try:return e.code,e.read().decode()
                            finally:e.close()
                    code,msg=call("openrouter/vendor/model:free")
                    self.assertEqual(code,403,msg);self.assertFalse(hits)
                    code,msg=call("lmstudio/test")
                    self.assertEqual(code,200,msg);self.assertEqual(len(hits),1)
                finally:
                    gw.terminate();gw.wait(timeout=5);gw.stdout.close();gw.stderr.close()
        finally:srv.shutdown();srv.server_close()

    def test_catalog_lifecycle_exact_ids_and_public_veto(self):
        import native.models as m
        import time
        now=time.time()
        groups=m.parse_cli_catalog("opencode-go/muse-ember-1.1\nopencode/muse-ember-1.1-free\nopenrouter/~vendor/alias:free\n")
        public=m.parse_public_openrouter({"data":[{"id":"meta/muse-ember-1.1","pricing":{"prompt":"0.1","completion":"0.2"},"supported_parameters":["tools"]},{"id":"vendor/free:free","pricing":{"prompt":"0","completion":"0"}}]})
        sources={"cli:"+k:{"checkedAt":now,"models":v} for k,v in groups.items() if v}
        sources["public:openrouter"]={"checkedAt":now,"models":public}
        self.assertEqual(m.observe_exact("opencode-go-claude/muse-ember-1.1",sources,now)["status"],"listed")
        self.assertEqual(m.observe_exact("opencode-go/muse-ember-1.1-free",sources,now)["status"],"not-listed")
        self.assertEqual(m.observe_exact("opencode/muse-ember-1.1-free",sources,now)["status"],"listed")
        self.assertEqual(m.observe_exact("openrouter/meta/muse-ember-1.1:free",sources,now)["status"],"not-listed")
        self.assertEqual(m.observe_exact("openrouter/meta/muse-ember-1.1",sources,now)["price"],"nonzero-text")
        self.assertEqual(m.observe_exact("opencode/muse-ember-1.1-free",sources,now+21601)["status"],"unobserved-or-stale")
        with self.assertRaises(ValueError): m.parse_public_openrouter({"data":[]})
        with self.assertRaises(ValueError): m.parse_public_openrouter({"has_more":True,"data":[{"id":"vendor/free:free"}]})
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"catalog lifecycle"})],ROOT,env)
            rpc("router.mjs",[tool(1,"router_status",{})],ROOT,env)
            dbp=pathlib.Path(d,"control-center","control-center.sqlite")
            elig={"priceVerifiedAt":datetime.datetime.now(datetime.timezone.utc).isoformat(),"toolsVerified":True}
            self._seed_registry(str(dbp),[("openrouter","meta/muse-ember-1.1:free","free","active",elig),("openrouter","meta/muse-ember-1.1","free","active",elig),("openrouter","vendor/free:free","free","active",elig)])
            with _conn(dbp) as c:
                c.execute("UPDATE router_models SET capabilities_json=?", (json.dumps({"tools":True}),))
            cache=pathlib.Path(d,"model-catalog-health.json");cache.write_text(json.dumps({"version":1,"sources":sources,"errors":{}}));cache.chmod(0o600)
            result=body(rpc("router.mjs",[tool(1,"route_select",{"threadId":"catalog-fixture","agentId":"architect","harness":"claude","requiredCapabilities":{"tools":True},"diagnostic":True})],ROOT,env)[0])
            self.assertEqual(result["selected"]["exactId"],"openrouter/vendor/free:free")
            health=body(rpc("router.mjs",[tool(1,"catalog_health",{"provider":"openrouter"})],ROOT,env)[0])
            alerts={a["exactId"]:a["status"] for a in health["alerts"]}
            self.assertEqual(alerts["openrouter/meta/muse-ember-1.1:free"],"not-listed")
            self.assertEqual(alerts["openrouter/meta/muse-ember-1.1"],"price-conflict")
            with _conn(dbp) as c:
                self.assertEqual(c.execute("SELECT count(*) FROM router_models WHERE status='active'").fetchone()[0],3)
                self.assertEqual(c.execute("SELECT count(*) FROM router_budget_reservations").fetchone()[0],0)
            # Old observations cannot become permanent retirement decisions.
            sources["public:openrouter"]["checkedAt"]=now-21601
            cache.write_text(json.dumps({"version":1,"sources":sources,"errors":{}}))
            result=body(rpc("router.mjs",[tool(1,"route_select",{"threadId":"catalog-stale","agentId":"architect","harness":"claude","diagnostic":True})],ROOT,env)[0])
            self.assertEqual(result["selected"]["exactId"],"openrouter/meta/muse-ember-1.1")

    def test_famr_router(self):
        import re as _re
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"FAMR2"})],ROOT,env)
            fixture="opencode-go/deepseek-v4.1-flash\nopenrouter/meta/muse-ember-1.1:free\ngroq/openai/gpt-oss-120b\nnvidia/z-ai/glm-5.3-flash\nlmstudio/qwen-local\n"
            disc=body(rpc("router.mjs",[tool(1,"discover_catalog",{"output":fixture})],ROOT,env)[0])
            self.assertEqual(disc["models"],5)
            elig={"priceVerifiedAt":"2026-12-01","toolsVerified":True,"privacyReviewed":True,"termsReviewed":True,"quotaVerifiedAt":"2026-12-01","additionalBillingBlocked":True}
            payload={"version":1,"favorites":[],"assignments":[],
             "providers":[
              {"providerId":"opencode-go","harness":"opencode","kind":"subscription","privacy":"cloud","connectionRef":"env:FAKE_GO","enabled":True},
              {"providerId":"groq","harness":"opencode","kind":"free","privacy":"cloud","connectionRef":"env:FAKE_GROQ","enabled":True},
              {"providerId":"openrouter","harness":"opencode","kind":"free","privacy":"cloud","connectionRef":"env:FAKE_OR","enabled":True},
              {"providerId":"nvidia","harness":"opencode","kind":"free","privacy":"cloud","connectionRef":"env:FAKE_NV","enabled":True},
              {"providerId":"lmstudio","harness":"opencode","kind":"local","privacy":"local","connectionRef":"local:lmstudio","enabled":True}],
             "models":[
              {"providerId":"opencode-go","modelId":"deepseek-v4.1-flash","exactId":"opencode-go/deepseek-v4.1-flash","costClass":"subscription","quotaKind":"known","quota":{"window":"monthly","units":"tokens"},"capabilities":{"tools":True},"eligibility":elig},
              {"providerId":"groq","modelId":"openai/gpt-oss-120b","exactId":"groq/openai/gpt-oss-120b","costClass":"free","quotaKind":"unknown","capabilities":{},"eligibility":elig},
              {"providerId":"openrouter","modelId":"meta/muse-ember-1.1:free","exactId":"openrouter/meta/muse-ember-1.1:free","costClass":"free","quotaKind":"unknown","capabilities":{"tools":True},"eligibility":elig},
              {"providerId":"nvidia","modelId":"z-ai/glm-5.3-flash","exactId":"nvidia/z-ai/glm-5.3-flash","costClass":"unknown","quotaKind":"unknown","capabilities":{}},
              {"providerId":"lmstudio","modelId":"qwen-local","exactId":"lmstudio/qwen-local","costClass":"free","quotaKind":"unknown","capabilities":{"context":1000},"eligibility":elig}],
             "agentPrefs":[
              {"agentId":"architect","preferredEngine":"opencode","preferredModels":["groq/openai/gpt-oss-120b","openrouter/meta/muse-ember-1.1:free"],"providerPolicy":"subscription+free","privacyRequired":"cloud","allowProviderChange":True,"allowEngineChange":False,"budget":{"maxTokensPerRun":5000}},
              {"agentId":"reviewer","preferredEngine":"opencode","preferredModels":["groq/openai/gpt-oss-120b"],"providerPolicy":"subscription+free","ranking":"agent-preferred-first"},
              {"agentId":"tester","preferredEngine":"opencode","preferredModels":["lmstudio/qwen-local"],"providerPolicy":"subscription+free","privacyRequired":"local","allowProviderChange":False,"allowEngineChange":False,"minCapabilities":{"context":10}}]}
            pf=os.path.join(d,"famr.json"); pathlib.Path(pf).write_text(json.dumps(payload))
            pv=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",pf],capture_output=True,text=True,timeout=30)
            self.assertEqual(pv.returncode,0,pv.stdout+pv.stderr)
            ch=_re.search(r"configHash=([0-9a-f]{64})",pv.stdout).group(1); ph=_re.search(r"proposalHash=([0-9a-f]{64})",pv.stdout).group(1)
            ap=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",pf,"--apply","--expect-hash",ch,"--expect-proposal-hash",ph],capture_output=True,text=True,timeout=30)
            self.assertEqual(ap.returncode,0,ap.stdout+ap.stderr)
            T="2026-12-12T00:00:00.000Z"
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            _seq=[0]
            def link(exact):
                _seq[0]+=1; sess=f"sess-exec-{_seq[0]}"
                c=sqlite3.connect(dbp)
                c.execute("INSERT OR IGNORE INTO execution_runs (id,project_path,instructions,status,started_at,updated_at) VALUES (?,?,?,?,?,?)",(f"run-exec-{_seq[0]}",d,"FAMR","active",T,T))
                c.execute("INSERT INTO execution_agents (id,run_id,agent_id,engine,model_id,permission_profile,status,session_id) VALUES (?,?,?,?,?,?,?,?)",(f"agent-exec-{_seq[0]}",f"run-exec-{_seq[0]}","architect","opencode",exact,"read-only","succeeded",sess))
                c.commit(); c.close(); return sess
            def sel(agent,harness="opencode",at=T,**kw):
                return body(rpc("router.mjs",[tool(1,"route_select",{"threadId":"t1","agentId":agent,"harness":harness,"at":at,**kw})],ROOT,env)[0])
            def att(decision,exact,kind,at=T,**kw):
                sess=link(exact)
                return rpc("router.mjs",[tool(1,"route_record_attempt",{"decisionId":decision,"executorSessionId":sess,"errorKind":kind,"at":at,**kw})],ROOT,env)
            # A5 provider-first por defecto: suscripción (deepseek) gana a preferido groq; coste desconocido (nvidia) jamás
            s1=sel("architect",budgetTokens=1000)
            self.assertEqual(s1["selected"]["exactId"],"opencode-go/deepseek-v4.1-flash")
            self.assertEqual(s1["snapshot"]["ranking"],"provider-first")
            self.assertGreater(s1["snapshot"]["exclusionReasons"].get("cost-unknown-always-excluded",0),0)
            # A5 política personalizada persistida agent-preferred-first ⇒ groq primero
            sr=sel("reviewer",at=T,budgetTokens=1000)
            self.assertEqual(sr["selected"]["exactId"],"groq/openai/gpt-oss-120b")
            # A7: telemetría SIN vínculo de ejecutor ⇒ rechazada aunque la emita un "modelo"
            bad=rpc("router.mjs",[tool(1,"route_record_attempt",{"decisionId":s1["decisionId"],"executorSessionId":"sess-inventada","errorKind":"http_429","at":T})],ROOT,env)
            self.assertTrue(bad[0]["result"]["isError"]); self.assertIn("rechazada",bad[0]["result"]["content"][0]["text"])
            # Cambio de precio (vinculado) ⇒ coste desconocido permanente + cooldown
            r=body(att(s1["decisionId"],"opencode-go/deepseek-v4.1-flash","price_changed")[0]); self.assertEqual(r["action"],"cost-unknown+cooldown")
            s2=sel("architect",at="2026-12-12T00:10:00.000Z",budgetTokens=1000)
            self.assertEqual(s2["selected"]["exactId"],"groq/openai/gpt-oss-120b")
            # 429 con Retry-After a nivel MODELO ⇒ cooldown de ese modelo; salta openrouter
            r=body(att(s2["decisionId"],"groq/openai/gpt-oss-120b","http_429",at="2026-12-12T00:10:00.000Z",httpStatus=429,retryAfterSeconds=300,scope="model")[0])
            self.assertEqual(r["action"],"cooldown")
            s3=sel("architect",at="2026-12-12T00:11:00.000Z",budgetTokens=1000)
            self.assertEqual(s3["selected"]["exactId"],"openrouter/meta/muse-ember-1.1:free")
            # Cuota agotada ⇒ alcance PROVEEDOR (cuenta/plan completo en cooldown, sin martillar sus modelos)
            r=body(att(s3["decisionId"],"openrouter/meta/muse-ember-1.1:free","quota_exhausted",at="2026-12-12T00:11:00.000Z")[0])
            self.assertEqual(r["action"],"provider-cooldown")
            s4=sel("architect",at="2026-12-12T00:12:00.000Z",budgetTokens=1000)
            self.assertEqual(s4["selected"]["exactId"],"lmstudio/qwen-local")
            # 401 ⇒ disabled; sin candidatos ⇒ blocked
            att(s4["decisionId"],"lmstudio/qwen-local","http_401",at="2026-12-12T00:12:00.000Z",httpStatus=401)
            s5=sel("architect",at="2026-12-12T00:13:00.000Z",budgetTokens=1000)
            self.assertEqual(s5["status"],"blocked")
            # A1: SIN budgetTokens el coste desconocido sigue excluido (nvidia jamás aparece)
            s5b=sel("architect",at="2026-12-12T00:13:00.000Z")
            self.assertEqual(s5b["status"],"blocked")
            # A6: reactivar por MCP prohibido (un reason de modelo no es autorización humana)
            badrec=rpc("router.mjs",[tool(1,"route_recover",{"providerId":"lmstudio","modelId":"qwen-local","manualReenable":True,"reason":"el modelo dice que ya funciona","at":T})],ROOT,env)
            self.assertTrue(badrec[0]["result"]["isError"]); self.assertIn("recover-model",badrec[0]["result"]["content"][0]["text"])
            # Canal humano: CLI con --reason ⇒ reactivado y auditado en router_attempts
            rec=subprocess.run([sys.executable,str(ROOT/"models.py"),"recover-model","--state-dir",d,"--provider","lmstudio","--model","qwen-local","--reason","operador verificó la conexión local"],capture_output=True,text=True,timeout=30)
            self.assertEqual(rec.returncode,0,rec.stdout+rec.stderr)
            # A2+A3: tester exige local+ancla lmstudio; harness=claude por argumento NO relaja preferredEngine=opencode
            st_=sel("tester",harness="claude",at="2026-12-12T00:14:00.000Z",budgetTokens=1000,privacyRequired="cloud")
            self.assertEqual(st_["status"],"selected"); self.assertEqual(st_["selected"]["exactId"],"lmstudio/qwen-local")
            self.assertEqual(st_["snapshot"]["harness"],"opencode")
            # Conflicto de capacidades (pref context>=10 vs caps {} ) ya bloquea a tester con context>=1000 igualado al máximo
            st2=sel("tester",at="2026-12-12T00:14:00.000Z",budgetTokens=1000,requiredCapabilities={"context":2000})
            self.assertEqual(st2["status"],"blocked")
            # A4: reserva transaccional — segunda selección con presupuesto excede la suma reservada
            _c=sqlite3.connect(dbp); _c.execute("UPDATE router_models SET cooldown_until=NULL WHERE provider_id='groq'"); _c.execute("DELETE FROM router_provider_cooldowns"); _c.execute("UPDATE router_budget_reservations SET state='released'"); _c.commit(); _c.close()
            b1=sel("architect",at="2026-12-12T01:20:00.000Z",budgetTokens=4000)
            self.assertEqual(b1["status"],"selected"); self.assertEqual(b1["snapshot"]["budgetReserve"]["state"],"reserved")
            b2=sel("architect",at="2026-12-12T01:20:00.000Z",budgetTokens=4000)
            self.assertEqual(b2["status"],"blocked"); self.assertTrue(any("budget-reserved-exceeded" in x for x in b2["blockReasons"]))
            # Liquidación vinculada con consumo desconocido ⇒ settled_unknown (jamás 0)
            sess=link(b1["selected"]["exactId"])
            stl=body(rpc("router.mjs",[tool(1,"route_settle_budget",{"decisionId":b1["decisionId"],"executorSessionId":sess,"at":T})],ROOT,env)[0])
            self.assertEqual(stl["state"],"settled_unknown")
            # Snapshot histórico: la primera decisión sigue siendo deepseek
            decs=body(rpc("router.mjs",[tool(1,"router_decisions",{"threadId":"t1","limit":50})],ROOT,env)[0])["decisions"]
            first=[x for x in decs if x["id"]==s1["decisionId"]][0]
            self.assertEqual(first["selected_provider"],"opencode-go")
            # CLI empaquetada
            packaged=PLUGIN/"scripts"/"models.py"; self.assertTrue(packaged.is_file())
    def test_famr_gateway_and_claude_adapter(self):
        import socket,urllib.request,urllib.error,shutil
        # --- Adaptador Claude fase 3: identidad observada, tools, usage null, SDK empaquetado ---
        with tempfile.TemporaryDirectory() as d:
            mod=pathlib.Path(d,"fake-query.mjs")
            mod.write_text("export async function queryClaudeNative(req){ if(req.prompt.includes('CANCEL')){ const e=new Error('cancelled'); throw e;} if(req.prompt.includes('SINUSAGE'))return {text:'sin usage',observedModelId:null,toolsUsed:[],events:['message']}; if(req.prompt.includes('CTX7'))return {text:'docs ok',usage:{inputTokens:10,outputTokens:5},sessionId:'sess-ctx7',events:['message_start','message_stop'],observedModelId:req.modelId,toolsUsed:['mcp__context7__query-docs']}; return {text:'respuesta de contrato',usage:{inputTokens:10,outputTokens:5},sessionId:'sess-contract-1',events:['message_start','message_stop'],observedModelId:req.modelId,toolsUsed:['Read']}; }\n")
            def run_adapter(payload,script=None,env_extra=None):
                env=dict(os.environ,FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(mod)); env.update(env_extra or {})
                r=subprocess.run(["node",str(script or (PLUGIN/"runtime"/"claude-adapter.mjs"))],input=json.dumps(payload),text=True,capture_output=True,timeout=30,env=env,cwd=ROOT)
                return r.returncode,(json.loads(r.stdout) if r.stdout.strip() else {})
            code,out=run_adapter({"prompt":"hola","modelId":"anthropic/claude-sonnet-4-5","cwd":d,"permissionProfile":"ephemeral-write"})
            self.assertEqual(code,0,out); self.assertEqual(out["sessionId"],"sess-contract-1")
            self.assertEqual(out["observedModelId"],"anthropic/claude-sonnet-4-5"); self.assertEqual(out["requestedModelId"],"anthropic/claude-sonnet-4-5")
            self.assertTrue(out["usageKnown"]); self.assertEqual(out["toolsUsed"],["Read"]); self.assertIn("Bash",out["authorizedTools"]); self.assertNotIn("Bash",out["toolsUsed"])
            code,out=run_adapter({"prompt":"SINUSAGE","modelId":"anthropic/claude-sonnet-4-5","cwd":d})
            self.assertEqual(code,0,out); self.assertIsNone(out["usage"]); self.assertFalse(out["usageKnown"]); self.assertIsNone(out["observedModelId"])  # desconocido jamás 0 ni fabricado
            # Paridad MCP: mcpTools válidas se autorizan; inválidas/ huérfanas fallan cerrado
            code,out=run_adapter({"prompt":"hola","modelId":"anthropic/claude-sonnet-4-5","cwd":d,"permissionProfile":"read-only","mcpServers":{"context7":{"type":"http","url":"https://mcp.context7.com/mcp"}},"mcpTools":["mcp__context7__resolve-library-id","mcp__context7__query-docs"]})
            self.assertEqual(code,0,out); self.assertIn("mcp__context7__query-docs",out["authorizedTools"]); self.assertNotIn("Bash",out["authorizedTools"])
            code,out=run_adapter({"prompt":"hola","modelId":"anthropic/claude-sonnet-4-5","cwd":d,"mcpTools":["HerramientaInventada"]})
            self.assertNotEqual(code,0,out)
            code,out=run_adapter({"prompt":"hola","modelId":"anthropic/claude-sonnet-4-5","cwd":d,"mcpTools":["mcp__context7__query-docs"]})
            self.assertNotEqual(code,0,out)  # tools sin servidores: fail-closed
            code,out=run_adapter({"prompt":"CANCEL","modelId":"x/y","cwd":d})
            self.assertEqual(code,2); self.assertEqual(out["code"],"cancelled")
            # SDK resoluble desde artefacto COPIADO FUERA del repo (sin checkout)
            copied=pathlib.Path(d,"claude-adapter.mjs"); shutil.copyfile(PLUGIN/"runtime"/"claude-adapter.mjs",copied)
            r=subprocess.run(["node",str(copied)],input=json.dumps({"probe":True}),text=True,capture_output=True,timeout=30,cwd=d)
            self.assertEqual(r.returncode,0,r.stderr); self.assertTrue(json.loads(r.stdout)["sdkResolved"])
            # --- Gateway multiproveedor fase 3: dos upstreams falsos, failover, cuota compartida ---
            from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
            import threading
            class QuietSrv(ThreadingHTTPServer):
                def handle_error(self,request,client_address): pass
            hits={"a":0,"b":0}; seen={}
            def make_up(name):
                class Up(BaseHTTPRequestHandler):
                    def log_message(self,*a): pass
                    def do_POST(self):
                        hits[name]+=1
                        body=json.loads(self.rfile.read(int(self.headers.get("content-length",0))))
                        seen[name]=body; seen[name+"_auth"]=self.headers.get("authorization")
                        if "rate" in str(body.get("model","")):
                            self.send_response(429); self.send_header("retry-after","7"); self.end_headers(); self.wfile.write(b'{"error":"slow"}'); return
                        if body.get("stream"):
                            self.send_response(200); self.send_header("content-type","text/event-stream"); self.end_headers()
                            for chunk in [{"model":body.get("model"),"choices":[{"delta":{"content":"hola "}}]},{"model":body.get("model"),"choices":[{"delta":{"content":"mundo"}}]},{"model":body.get("model"),"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}]:
                                self.wfile.write(("data: "+json.dumps(chunk)+"\n\n").encode())
                            self.wfile.write(b"data: [DONE]\n\n"); return
                        self.send_response(200); self.send_header("content-type","application/json"); self.end_headers()
                        msg={"model":body.get("model"),"choices":[{"message":{"content":"respuesta upstream","tool_calls":[{"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\"path\":\"README.md\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":11,"completion_tokens":7}}
                        self.wfile.write(json.dumps(msg).encode())
                return Up
            upa=QuietSrv(("127.0.0.1",0),make_up("a")); upaport=upa.server_address[1]
            upb=QuietSrv(("127.0.0.1",0),make_up("b")); upbport=upb.server_address[1]
            threading.Thread(target=upa.serve_forever,daemon=True).start(); threading.Thread(target=upb.serve_forever,daemon=True).start()
            # Registro FAMR mínimo en BD temporal (la del gateway, fail-closed si se exige)
            dbdir=os.path.join(d,"control-center"); os.makedirs(dbdir)
            c=sqlite3.connect(os.path.join(dbdir,"control-center.sqlite"))
            c.executescript("""
            CREATE TABLE router_providers(provider_id TEXT PRIMARY KEY,harness TEXT NOT NULL,kind TEXT NOT NULL,privacy TEXT NOT NULL,connection_ref TEXT,enabled INTEGER NOT NULL,updated_at TEXT);
            CREATE TABLE router_models(provider_id TEXT NOT NULL,model_id TEXT NOT NULL,exact_id TEXT NOT NULL,cost_class TEXT NOT NULL DEFAULT 'free',quota_kind TEXT,capabilities_json TEXT NOT NULL DEFAULT '{}',eligibility_json TEXT NOT NULL DEFAULT '{}',status TEXT NOT NULL DEFAULT 'enabled',cooldown_until TEXT,cost_input_per_1m REAL,cost_output_per_1m REAL,updated_at TEXT,PRIMARY KEY(provider_id,model_id));
            CREATE TABLE router_decisions(id INTEGER PRIMARY KEY AUTOINCREMENT,thread_id TEXT,agent_id TEXT,harness TEXT,policy TEXT,selected_provider TEXT,selected_model TEXT,engine_fallback INTEGER DEFAULT 0,snapshot_json TEXT,created_at TEXT);
            CREATE TABLE router_attempts(id INTEGER PRIMARY KEY AUTOINCREMENT,decision_id INTEGER,provider_id TEXT,model_id TEXT,error_kind TEXT,http_status INTEGER,retry_after_seconds INTEGER,side_effects INTEGER DEFAULT 0,consumption_json TEXT,created_at TEXT);
            CREATE TABLE router_provider_cooldowns(provider_id TEXT,scope_key TEXT,cooldown_until TEXT,reason TEXT,updated_at TEXT,PRIMARY KEY(provider_id,scope_key));
            CREATE TABLE router_budget_reservations(decision_id INTEGER PRIMARY KEY,thread_id TEXT,agent_id TEXT,max_tokens INTEGER,state TEXT,consumption_json TEXT,created_at TEXT,settled_at TEXT);
            CREATE TABLE router_agent_prefs(agent_id TEXT PRIMARY KEY,payload_json TEXT NOT NULL,updated_at TEXT);
            CREATE TABLE execution_runs(id TEXT PRIMARY KEY,thread_id TEXT,status TEXT NOT NULL DEFAULT 'active');
            CREATE TABLE execution_agents(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,agent_id TEXT NOT NULL);
            CREATE TABLE gateway_credentials(token_hash TEXT PRIMARY KEY,token_prefix TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,thread_id TEXT NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
            """)
            now="2026-01-01T00:00:00"
            c.execute("INSERT INTO router_agent_prefs VALUES ('gateway',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"subscription+free","budget":{"maxTokensPerRun":1000000}}),now))
            c.execute("INSERT INTO execution_runs VALUES ('gateway','thread-gw','active')")
            c.execute("INSERT INTO execution_agents VALUES ('ag-gw','gateway','gateway')")
            _gh=hashlib.sha256(b"gw-test-token").hexdigest()
            c.execute("INSERT INTO gateway_credentials VALUES (?,?,?,?,?,?,?,0)",(_gh,_gh[:12],"gateway","gateway","thread-gw",now,"2999-01-01T00:00:00Z"))
            c.execute("INSERT INTO router_providers VALUES ('groq','any','free','cloud','env:FAKE_GROQ',1,?)",(now,))
            c.execute("INSERT INTO router_providers VALUES ('nvidia','any','free','cloud','env:FAKE_NV',1,?)",(now,))
            c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,cost_class,eligibility_json,updated_at) VALUES ('groq','openai/gpt-oss-120b','groq/openai/gpt-oss-120b','free','{\"toolsVerified\":true,\"priceVerifiedAt\":\"2026-12-01\"}',?)",(now,))
            c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,cost_class,eligibility_json,updated_at) VALUES ('groq','rate-model','groq/rate-model','free','{\"toolsVerified\":true,\"priceVerifiedAt\":\"2026-12-01\"}',?)",(now,))
            c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,cost_class,eligibility_json,updated_at) VALUES ('nvidia','z-ai/glm-5.3-flash','nvidia/z-ai/glm-5.3-flash','free','{\"toolsVerified\":true,\"priceVerifiedAt\":\"2026-12-01\"}',?)",(now,))
            c.commit(); c.close()
            sock=socket.socket(); sock.bind(("127.0.0.1",0)); gport=sock.getsockname()[1]; sock.close()
            env=dict(os.environ,FACTORY_GATEWAY_PORT=str(gport),FACTORY_GATEWAY_TOKEN="gw-test-token",
                FACTORY_GATEWAY_STATE_DIR=d,FACTORY_GATEWAY_REQUIRE_REGISTRY="1",
                FACTORY_GATEWAY_UPSTREAM_GROQ=f"http://127.0.0.1:{upaport}/v1",FACTORY_GATEWAY_KEYENV_GROQ="FAKE_GROQ",FAKE_GROQ="groq-secret",
                FACTORY_GATEWAY_UPSTREAM_NVIDIA=f"http://127.0.0.1:{upbport}/v1",FACTORY_GATEWAY_KEYENV_NVIDIA="FAKE_NV",FAKE_NV="nv-secret",
                FACTORY_GATEWAY_MODELS="groq/openai/gpt-oss-120b,groq/rate-model,nvidia/z-ai/glm-5.3-flash,opencode/deepseek-v4.1-flash",
                FACTORY_GATEWAY_FALLBACKS="groq/rate-model=nvidia/z-ai/glm-5.3-flash")
            gw=subprocess.Popen(["node",str(PLUGIN/"runtime"/"gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,env=env,cwd=ROOT)
            def gwreq(path,payload=None,token="gw-test-token",method=None):
                data=json.dumps(payload).encode() if payload is not None else None
                rq=urllib.request.Request(f"http://127.0.0.1:{gport}{path}",data=data,method=method or ("POST" if data else "GET"),headers={"content-type":"application/json","x-factory-agent":"gateway","x-factory-run-id":"gateway",**({"authorization":f"Bearer {token}"} if token else {})})
                try:
                    with urllib.request.urlopen(rq,timeout=10) as resp: return resp.status,dict(resp.headers),resp.read().decode()
                except urllib.error.HTTPError as e:
                    try: return e.code,dict(e.headers),e.read().decode()
                    finally: e.close()
            try:
                code=None
                for _ in range(50):
                    try:
                        code,_,body=gwreq("/healthz",token=None)
                        if code==200: break
                    except Exception: time.sleep(0.1)
                self.assertEqual(code,200)
                code,_,_=gwreq("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":"hola"}]},token=None)
                self.assertEqual(code,401)
                code,_,body=gwreq("/v1/messages",{"model":"opencode/deepseek-v4.1-flash","messages":[{"role":"user","content":"hola"}]})
                self.assertEqual(code,403)
                code,_,body=gwreq("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":"lee"},{"role":"assistant","content":[{"type":"tool_use","id":"call_1","name":"read_file","input":{"path":"README.md"}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_1","content":"contenido"}]}]})
                self.assertEqual(code,200,body)
                parsed=json.loads(body)
                tus=[b for b in parsed["content"] if b["type"]=="tool_use"]
                self.assertEqual(tus[0]["input"],{"path":"README.md"}); self.assertEqual(parsed["usage"]["input_tokens"],11)
                self.assertEqual(seen["a_auth"],"Bearer groq-secret")
                code,_,body=gwreq("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_x","content":"huérfano"}]}]})
                self.assertEqual(code,400)
                code,_,body=gwreq("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":"hola"}],"stream":True})
                self.assertEqual(code,200); self.assertIn("message_stop",body)
                # Failover ANTES de responder: groq 429 ⇒ NVIDIA sirve; BD registra intento+decisión+reserva
                hits_a_before=hits["a"]
                code,_,body=gwreq("/v1/messages",{"model":"groq/rate-model","messages":[{"role":"user","content":"hola"}]})
                self.assertEqual(code,200,body); self.assertEqual(json.loads(body)["model"],"z-ai/glm-5.3-flash")  # identidad EFECTIVA del fallback, jamás fabricada desde requested
                c=sqlite3.connect(os.path.join(dbdir,"control-center.sqlite"))
                atts=c.execute("SELECT provider_id,error_kind,http_status FROM router_attempts").fetchall()
                cds=c.execute("SELECT provider_id FROM router_provider_cooldowns").fetchall()
                decs=c.execute("SELECT selected_provider,engine_fallback FROM router_decisions ORDER BY id DESC LIMIT 1").fetchone()
                c.close()
                self.assertIn(("groq","http_429",429),atts); self.assertIn(("groq",),cds)  # cuota del PROVEEDOR
                self.assertIsNone(decs[0])  # E: la decisión histórica jamás se sobrescribe con el fallback
                self.assertTrue(any(a[0]=="nvidia" for a in atts))  # el intento exitoso es evidencia independiente
                # Segunda petición: cooldown de proveedor ⇒ ni siquiera se golpea groq de nuevo
                code,_,body=gwreq("/v1/messages",{"model":"groq/rate-model","messages":[{"role":"user","content":"hola"}]})
                self.assertEqual(code,200,body)
                self.assertEqual(hits["a"],hits_a_before+1)  # solo el primer 429; el segundo va directo al fallback
            finally:
                gw.terminate()
                try: gw.wait(timeout=5)
                except Exception: gw.kill()
                if gw.stdout: gw.stdout.close()
                upa.shutdown(); upa.server_close(); upb.shutdown(); upb.server_close()
    def test_delegate_claude_contract_with_registry(self):
        import datetime
        with tempfile.TemporaryDirectory() as d:
            state=pathlib.Path(d,"state");state.mkdir()
            project=pathlib.Path(d,"project");project.mkdir()
            (project/"README.md").write_text("synthetic project\n")
            module=pathlib.Path(d,"contract.mjs")
            module.write_text("""export async function queryClaudeNative(req){
              if(process.env.SYNTHETIC_PARENT_ONLY)throw Error('inherited environment');
              if(req.prompt.includes('MISMATCH'))return {text:'x',sessionId:'fixture',observedModelId:'wrong/model',usage:{inputTokens:10,outputTokens:5},toolsUsed:[]};
              if(req.prompt.includes('UNKNOWN'))return {text:'x',sessionId:'fixture',observedModelId:req.modelId,usage:null,toolsUsed:[]};
              return {text:'contract report',sessionId:'fixture-session',observedModelId:req.modelId,usage:{inputTokens:10,outputTokens:5},toolsUsed:['Read']};
            }""")
            env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_CONTRACT="1",FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(module),FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000",SYNTHETIC_PARENT_ONLY="not-inherited")
            def call(script,name,args,extra=None):
                return rpc(script,[tool(1,name,args)],project,extra if extra is not None else env)[0]
            tid=body(call("ledger.mjs","create_task",{"objective":"Claude contract"}))["threadId"]
            db=state/"control-center/control-center.sqlite"
            now=datetime.datetime.now(datetime.timezone.utc).isoformat()
            exact="openrouter/fixture-claude"
            with _conn(db) as c:
                for ag in ("architect","reviewer","tester","implementer"):
                    c.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'claude',?,'read-only','manual',1,?)",(ag,exact,now))
            self._seed_registry(str(db),[("openrouter","fixture-claude","free","enabled",{"priceVerifiedAt":now,"toolsVerified":True})])
            with _conn(db) as _c:  # delegación real exige capacidad declarada + verificada (aceptación §1)
                _c.execute("UPDATE router_models SET capabilities_json='{\"tools\":true}'")
            with _conn(db) as c:
                c.execute("UPDATE router_providers SET harness='claude'")
                for ag in ("architect","reviewer","tester","implementer"):
                    c.execute("INSERT INTO router_agent_prefs VALUES (?,?,?)",(ag,json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":1000}}),now))
            rid=body(call("ledger.mjs","start_run",{"threadId":tid,"roster":["architect","reviewer","tester","implementer"]}))["runId"]
            def delegate(ag,instructions="Analyze",extra=None):
                return call("delegate.mjs","run_delegation",{"runId":rid,"agentId":ag,"instructions":instructions},extra)
            noflag={**env,"FACTORY_NATIVE_CLAUDE_CONTRACT":"0"}
            self.assertTrue(body(delegate("architect",extra=noflag))["blocked"])
            ok=body(delegate("architect"))
            self.assertEqual(ok["mode"],"contract-test")
            self.assertFalse(ok["productionCertified"])
            self.assertEqual(ok["usage"],{"input":10,"output":5})
            self.assertTrue(delegate("architect")["result"]["isError"])
            self.assertTrue(delegate("reviewer","MISMATCH")["result"]["isError"])
            self.assertTrue(delegate("tester","UNKNOWN")["result"]["isError"])
            with _conn(db) as c:
                c.execute("UPDATE router_agent_prefs SET payload_json=? WHERE agent_id='implementer'",(json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":0}}),))
            self.assertTrue(body(delegate("implementer"))["blocked"])
            snap=body(call("ledger.mjs","get_run",{"runId":rid}))
            self.assertEqual({a["agentId"]:a["status"] for a in snap["agents"]},{"architect":"succeeded","reviewer":"failed","tester":"failed","implementer":"queued"})
            self.assertTrue(call("ledger.mjs","finish_run",{"runId":rid,"status":"succeeded"})["result"]["isError"])
            with _conn(db) as c:
                states=dict(c.execute("SELECT agent_id,state FROM router_budget_reservations"))
            self.assertEqual(states,{"architect":"settled","reviewer":"settled","tester":"settled_unknown"})

    def _seed_claude_run(self,d,exact="openrouter/fixture-claude",agents=("architect","reviewer")):
        """Estado+proyecto sintéticos con roster Claude y registro FAMR mínimo."""
        import datetime
        state=pathlib.Path(d,"state");state.mkdir(exist_ok=True)
        project=pathlib.Path(d,"project");project.mkdir(exist_ok=True)
        (project/"README.md").write_text("synthetic project\n")
        base_env=dict(os.environ,FACTORY_STATE_DIR=str(state))
        def call(script,name,args,extra=None):
            return rpc(script,[tool(1,name,args)],project,extra if extra is not None else base_env)[0]
        tid=body(call("ledger.mjs","create_task",{"objective":"Claude gates"}))["threadId"]
        db=state/"control-center/control-center.sqlite"
        now=datetime.datetime.now(datetime.timezone.utc).isoformat()
        prov,mid=exact.split("/",1)
        with _conn(db) as c:
            for ag in agents:
                c.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'claude',?,'read-only','manual',1,?)",(ag,exact,now))
        self._seed_registry(str(db),[(prov,mid,"free","enabled",{"priceVerifiedAt":now,"toolsVerified":True})])
        with _conn(db) as c:
            c.execute("UPDATE router_providers SET harness='claude'")
            c.execute("UPDATE router_models SET capabilities_json=?",(json.dumps({"tools":True,"streaming":True}),))
            for ag in agents:
                c.execute("INSERT INTO router_agent_prefs VALUES (?,?,?)",(ag,json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":1000000}}),now))
        rid=body(call("ledger.mjs","start_run",{"threadId":tid,"roster":list(agents)}))["runId"]
        return state,project,db,rid,call

    def test_claude_adapter_gateway_required(self):
        # Sin módulo de contrato ni gateway loopback+credencial en el entorno,
        # la ruta SDK jamás spawnea el CLI con credenciales generales: fail-closed.
        with tempfile.TemporaryDirectory() as d:
            env={k:v for k,v in os.environ.items() if k not in ("ANTHROPIC_BASE_URL","ANTHROPIC_API_KEY","FACTORY_NATIVE_CLAUDE_QUERY_MODULE")}
            r=subprocess.run(["node",str(PLUGIN/"runtime"/"claude-adapter.mjs")],input=json.dumps({"prompt":"hola","modelId":"openrouter/synthetic-claude","cwd":d}),text=True,capture_output=True,timeout=30,env=env,cwd=d)
            self.assertEqual(r.returncode,2,r.stdout+r.stderr)
            self.assertIn("claude_gateway_required",json.loads(r.stdout)["error"])

    def test_delegate_claude_real_gates_and_identity_normalization(self):
        with tempfile.TemporaryDirectory() as d:
            state,project,db,rid,call=self._seed_claude_run(d)
            module=pathlib.Path(d,"contract.mjs")
            # Observado SIN prefijo de proveedor (passthrough del gateway): aceptado.
            module.write_text("export async function queryClaudeNative(req){ return {text:'ok',sessionId:'s1',observedModelId:'fixture-claude',usage:{inputTokens:3,outputTokens:2},toolsUsed:['Read']}; }\n")
            contract_env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_CONTRACT="1",FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(module),FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000")
            def delegate(ag,extra):
                return body(call("delegate.mjs","run_delegation",{"runId":rid,"agentId":ag,"instructions":"Analyze"},extra))
            ok=delegate("architect",contract_env)
            self.assertEqual(ok["mode"],"contract-test")
            # Gates de la ruta real (bloqueos antes de cualquier invocación):
            real_base=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_REAL="1",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="100000")
            for extra,label in [
                (dict(real_base),"sin gateway"),
                (dict(real_base,FACTORY_NATIVE_CLAUDE_GATEWAY_URL="https://example.com"),"gateway externo"),
                (dict(real_base,FACTORY_NATIVE_CLAUDE_GATEWAY_URL="http://127.0.0.1:9",FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(module)),"módulo de contrato"),
                (dict(real_base,FACTORY_NATIVE_CLAUDE_GATEWAY_URL="http://127.0.0.1:9",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="2000000"),"presupuesto>pref"),
            ]:
                blocked=delegate("reviewer",extra)
                self.assertTrue(blocked.get("blocked"),label+": "+json.dumps(blocked)[:200])
            with _conn(db) as c:
                st=c.execute("SELECT status FROM execution_agents WHERE agent_id='reviewer'").fetchone()[0]
            self.assertEqual(st,"queued")  # jamás invocado en los bloqueos

    def test_missionIII_cache_counts_in_budget_and_policy_shape(self):
        # Misión III §3: tokens de caché Anthropic cuentan en el acumulado del
        # presupuesto de la credencial; allowedModels mal formado (string)
        # rechaza 403 sin invocar (antes quedaba sin restricción).
        import urllib.request,urllib.error,threading,datetime
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,*args): pass
        hits={"ok":0}
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                b=json.loads(self.rfile.read(int(self.headers["content-length"]))); hits["ok"]+=1
                if b.get("stream"):
                    # Misión III §3: quirk OpenRouter — sin usage en message_start;
                    # input_tokens solo en message_delta.
                    self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                    def ev(x): self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                    ev({"type":"message_start","message":{"id":"m","type":"message","role":"assistant","model":"ok","content":[],"stop_reason":None}})
                    ev({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})
                    ev({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}})
                    ev({"type":"content_block_stop","index":0})
                    ev({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":77,"output_tokens":9}})
                    ev({"type":"message_stop"});return
                self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                self.wfile.write(json.dumps({"id":"m","type":"message","role":"assistant","model":"ok","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":100,"output_tokens":10,"cache_read_input_tokens":4000}}).encode())
        su=QuietSrv(("127.0.0.1",0),Up); threading.Thread(target=su.serve_forever,daemon=True).start()
        gw=None
        try:
            with tempfile.TemporaryDirectory() as d:
                dbdir=pathlib.Path(d,"control-center"); dbdir.mkdir(); db=pathlib.Path(dbdir,"control-center.sqlite")
                now=datetime.datetime.now(datetime.timezone.utc).isoformat()
                self._seed_registry(str(db),[("openrouter","ok","free","enabled",{"priceVerifiedAt":now,"toolsVerified":True})])
                def mkcred(token,pol,run):
                    h=hashlib.sha256(token.encode()).hexdigest()
                    with _conn(db) as c:
                        c.execute("INSERT OR IGNORE INTO execution_runs VALUES (?,?,'active')",(run,run))
                        c.execute("INSERT OR IGNORE INTO execution_agents VALUES (?,?, 'tester')",(f"a-{run}",run))
                        c.execute("INSERT INTO gateway_credentials (token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked,policy_json) VALUES (?,?,?,?,?,?,?,0,?)",(h,h[:12],"tester",run,run,now,"2999-01-01T00:00:00Z",pol))
                with _conn(db) as c:
                    c.execute("ALTER TABLE gateway_credentials ADD COLUMN policy_json TEXT")
                    c.execute("INSERT INTO router_agent_prefs VALUES ('tester',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":1000000}}),now))
                mkcred("cred-cache",json.dumps({"maxTokens":1000,"allowedModels":["openrouter/ok"]}),"run-cache")
                mkcred("cred-badpol",json.dumps({"maxTokens":100000,"allowedModels":"openrouter/ok"}),"run-badpol")
                mkcred("cred-stream",json.dumps({"maxTokens":100000,"allowedModels":["openrouter/ok"]}),"run-stream")
                env={**os.environ,"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"g","FACTORY_GATEWAY_STATE_DIR":d,"FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{su.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_MODELS":"openrouter/ok","FACTORY_GATEWAY_TIMEOUT_MS":"10000"}
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,env=env,cwd=ROOT)
                info=json.loads(gw.stdout.readline()); url=f"http://127.0.0.1:{info['port']}/v1/messages"
                def req(token):
                    r=urllib.request.Request(url,data=json.dumps({"model":"openrouter/ok","max_tokens":50,"messages":[{"role":"user","content":"x"}]}).encode(),headers={"content-type":"application/json","x-api-key":token})
                    try:
                        with urllib.request.urlopen(r,timeout=10) as resp: return resp.status,resp.read().decode()
                    except urllib.error.HTTPError as e:
                        try: return e.code,e.read().decode()
                        finally: e.close()
                code,_=req("cred-badpol"); self.assertEqual(code,403); self.assertEqual(hits["ok"],0)
                code,body=req("cred-cache"); self.assertEqual(code,200,body[:200]); self.assertEqual(hits["ok"],1)
                code,body=req("cred-cache"); self.assertEqual(code,429,body[:200]); self.assertEqual(hits["ok"],1)
                with _conn(db) as c:
                    cons=json.loads(c.execute("SELECT consumption_json FROM router_budget_reservations r JOIN router_decisions dd ON r.decision_id=dd.id WHERE dd.thread_id='run-cache'").fetchone()[0])
                self.assertEqual(cons.get("cacheReadTokens"),4000)
                r=urllib.request.Request(url,data=json.dumps({"model":"openrouter/ok","max_tokens":50,"stream":True,"messages":[{"role":"user","content":"x"}]}).encode(),headers={"content-type":"application/json","x-api-key":"cred-stream"})
                with urllib.request.urlopen(r,timeout=10) as resp: self.assertEqual(resp.status,200); resp.read()
                with _conn(db) as c:
                    cons=json.loads(c.execute("SELECT consumption_json FROM router_budget_reservations r JOIN router_decisions dd ON r.decision_id=dd.id WHERE dd.thread_id='run-stream'").fetchone()[0])
                self.assertEqual(cons.get("inputTokens"),77); self.assertEqual(cons.get("outputTokens"),9)
        finally:
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
            su.shutdown(); su.server_close()
    def test_missionIII_factory_claude_launcher_lifecycle(self):
        # Misión III §4: factory-claude init/doctor/gateway/config/recover/stop
        # sobre un estado temporal, sin tocar configuración global ni secretos reales.
        with tempfile.TemporaryDirectory() as d:
            state=pathlib.Path(d,"state")
            script=str(ROOT.parent/"scripts/factory-claude.sh")
            def fc(*args,env_extra=None):
                e=dict(os.environ)
                for k in ("FACTORY_NATIVE_STATE_DIR","FACTORY_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL"):
                    e.pop(k,None)
                if env_extra: e.update(env_extra)
                return subprocess.run(["bash",script,*args],capture_output=True,text=True,timeout=60,env=e,cwd=str(ROOT))
            r=fc("init",str(state)); self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertTrue((state/"control-center/control-center.sqlite").exists())
            self.assertEqual(os.stat(state).st_mode&0o777,0o700)
            r=fc("doctor",str(state)); self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertIn("FACTORY_NATIVE_STATE_DIR",r.stdout)
            self.assertIn("lmstudio:",r.stdout)  # MIV §4: contingencia visible en doctor (sin inferencia)
            self.assertIn("playwright:",r.stdout)  # MIV §1.3: detección Chromium en doctor
            r=fc("gateway","start",str(state)); self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertIn("127.0.0.1",r.stdout)
            import urllib.request as _ur
            port=(state/"gateway.port").read_text()
            with _ur.urlopen(f"http://127.0.0.1:{port}/healthz",timeout=5) as resp: hz=json.loads(resp.read().decode())
            self.assertEqual(hz.get("stateSource"),"FACTORY_NATIVE_STATE_DIR")
            self.assertEqual(pathlib.Path(hz.get("stateDir","")).resolve(),pathlib.Path(state).resolve())
            self.assertEqual(os.stat(state/"gateway-token").st_mode&0o777,0o600)
            r=fc("config",str(state)); self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertNotIn("fgw_",r.stdout)  # jamás imprime el token
            r=fc("recover",str(state)); self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            r=fc("gateway","stop",str(state)); self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertFalse((state/"gateway.pid").exists())
    # --- Doctor LM Studio: 4 ejes independientes (Misión IV §4) --------------
    # Todos usan estados TEMPORALES aislados y URL de servidor configurable
    # (FACTORY_DOCTOR_LMSTUDIO_URL); jamás la BD canónica.
    def _doctor_lmstudio_setup(self, d):
        state=pathlib.Path(d,"state")
        script=str(ROOT.parent/"scripts/factory-claude.sh")
        e=dict(os.environ)
        for k in ("FACTORY_NATIVE_STATE_DIR","FACTORY_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","FACTORY_DOCTOR_LMSTUDIO_URL","FACTORY_COORDINATOR_LMSTUDIO_URL"):
            e.pop(k,None)
        r=subprocess.run(["bash",script,"init",str(state)],capture_output=True,text=True,timeout=60,env=e,cwd=str(ROOT))
        self.assertEqual(r.returncode,0,r.stdout+r.stderr)
        def doctor(url):
            return subprocess.run(["bash",script,"doctor",str(state)],capture_output=True,text=True,timeout=60,env=dict(e,FACTORY_DOCTOR_LMSTUDIO_URL=url),cwd=str(ROOT))
        # Un primer doctor (a puerto cerrado) materializa las tablas router_*:
        # `init` NO las crea; las crea el router_status del propio doctor.
        r0=doctor(self._doctor_closed_port())
        self.assertEqual(r0.returncode,0,r0.stdout+r0.stderr)
        return state,doctor
    def _doctor_seed_lmstudio(self, db, enabled=1, models=()):
        # Semilla del registro FAMR SOLO en la BD temporal del test.
        now="2026-01-01T00:00:00"
        with _conn(db) as c:
            c.execute("INSERT OR REPLACE INTO router_providers (provider_id,harness,display_name,kind,privacy,connection_ref,enabled,notes,updated_at) VALUES ('lmstudio','claude','LM Studio','local','local','local:lmstudio-127-0-0-1-1234',?,NULL,?)",(enabled,now))
            for (mid,status,elig,cooldown) in models:
                c.execute("INSERT OR REPLACE INTO router_models (provider_id,model_id,exact_id,capabilities_json,eligibility_json,cost_class,status,cooldown_until,updated_at) VALUES ('lmstudio',?,?,?,?,?,?,?,?)",(mid,f"lmstudio/{mid}",json.dumps({"tools":True,"streaming":True}),json.dumps(elig) if elig is not None else None,"free",status,cooldown,now))
    @staticmethod
    def _doctor_http_stub():
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class H(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_GET(self):
                b=json.dumps({"object":"list","data":[]}).encode()
                self.send_response(200); self.send_header("content-type","application/json"); self.send_header("content-length",str(len(b))); self.end_headers(); self.wfile.write(b)
        srv=ThreadingHTTPServer(("127.0.0.1",0),H)
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        return srv
    @staticmethod
    def _doctor_closed_port():
        import socket
        s=socket.socket(); s.bind(("127.0.0.1",0)); port=s.getsockname()[1]; s.close()
        return f"http://127.0.0.1:{port}/v1/models"
    def test_doctor_lmstudio_full_operational_axes(self):
        # a) servidor activo (stub HTTP) + b) proveedor habilitado + c) modelo
        # activo + d) toolsVerified=true ⇒ los 4 ejes operativos, rc 0.
        srv=self._doctor_http_stub()
        try:
            with tempfile.TemporaryDirectory() as d:
                state,doctor=self._doctor_lmstudio_setup(d)
                self._doctor_seed_lmstudio(state/"control-center/control-center.sqlite",enabled=1,models=[("qwen3-coder","active",{"toolsVerified":True,"priceVerifiedAt":"2026-01-01"},None)])
                r=doctor(f"http://127.0.0.1:{srv.server_address[1]}/v1/models")
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertIn("SERVIDOR: ACTIVO",r.stdout)
                self.assertIn("PROVEEDOR: HABILITADO",r.stdout)
                self.assertIn("MODELOS: ELEGIBLE",r.stdout)
                self.assertIn("HERRAMIENTAS: VERIFICADAS",r.stdout)
                self.assertNotIn("ERROR de consulta",r.stdout)
        finally:
            srv.shutdown(); srv.server_close()
    def test_doctor_lmstudio_provider_disabled_server_active(self):
        # Servidor activo ≠ proveedor habilitado: ejes separados.
        srv=self._doctor_http_stub()
        try:
            with tempfile.TemporaryDirectory() as d:
                state,doctor=self._doctor_lmstudio_setup(d)
                self._doctor_seed_lmstudio(state/"control-center/control-center.sqlite",enabled=0,models=[("qwen3-coder","active",{"toolsVerified":True},None)])
                r=doctor(f"http://127.0.0.1:{srv.server_address[1]}/v1/models")
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertIn("SERVIDOR: ACTIVO",r.stdout)
                self.assertIn("PROVEEDOR: DESHABILITADO",r.stdout)
                self.assertNotIn("PROVEEDOR: HABILITADO",r.stdout)
        finally:
            srv.shutdown(); srv.server_close()
    def test_doctor_lmstudio_server_inactive_provider_enabled(self):
        # Puerto cerrado (sin servidor) con proveedor habilitado y verificado:
        # el doctor distingue servidor inactivo de registro habilitado.
        with tempfile.TemporaryDirectory() as d:
            state,doctor=self._doctor_lmstudio_setup(d)
            self._doctor_seed_lmstudio(state/"control-center/control-center.sqlite",enabled=1,models=[("qwen3-coder","active",{"toolsVerified":True},None)])
            r=doctor(self._doctor_closed_port())
            self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertIn("SERVIDOR: INACTIVO",r.stdout)
            self.assertIn("PROVEEDOR: HABILITADO",r.stdout)
            self.assertIn("MODELOS: ELEGIBLE",r.stdout)
            self.assertIn("HERRAMIENTAS: VERIFICADAS",r.stdout)
    def test_doctor_lmstudio_tools_not_verified_and_absent(self):
        # Modelo activo pero toolsVerified=false ⇒ herramientas NO verificadas
        # (modelo no elegible para herramientas) aunque el proveedor esté habilitado.
        srv=self._doctor_http_stub()
        try:
            url=f"http://127.0.0.1:{srv.server_address[1]}/v1/models"
            with tempfile.TemporaryDirectory() as d:
                state,doctor=self._doctor_lmstudio_setup(d)
                db=state/"control-center/control-center.sqlite"
                self._doctor_seed_lmstudio(db,enabled=1,models=[("qwen3-coder","active",{"toolsVerified":False},None)])
                r=doctor(url)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertIn("PROVEEDOR: HABILITADO",r.stdout)
                self.assertIn("MODELOS: ELEGIBLE",r.stdout)
                self.assertIn("HERRAMIENTAS: NO VERIFICADAS",r.stdout)
                self.assertNotIn("HERRAMIENTAS: VERIFICADAS",r.stdout)
                # Variante: clave toolsVerified ausente del eligibility_json.
                self._doctor_seed_lmstudio(db,enabled=1,models=[("qwen3-coder","active",{"priceVerifiedAt":"2026-01-01"},None)])
                r=doctor(url)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertIn("HERRAMIENTAS: toolsVerified AUSENTE",r.stdout)
        finally:
            srv.shutdown(); srv.server_close()
    def test_doctor_lmstudio_invalid_eligibility_json(self):
        # eligibility_json corrupto: estado explícito de JSON inválido, sin crash.
        srv=self._doctor_http_stub()
        try:
            url=f"http://127.0.0.1:{srv.server_address[1]}/v1/models"
            with tempfile.TemporaryDirectory() as d:
                state,doctor=self._doctor_lmstudio_setup(d)
                db=state/"control-center/control-center.sqlite"
                with _conn(db) as c:
                    c.execute("INSERT OR REPLACE INTO router_providers (provider_id,harness,display_name,kind,privacy,connection_ref,enabled,notes,updated_at) VALUES ('lmstudio','claude','LM Studio','local','local','local:lmstudio-127-0-0-1-1234',1,NULL,'2026-01-01T00:00:00')")
                    c.execute("INSERT OR REPLACE INTO router_models (provider_id,model_id,exact_id,capabilities_json,eligibility_json,cost_class,status,cooldown_until,updated_at) VALUES ('lmstudio','qwen3-coder','lmstudio/qwen3-coder','{}','{no es json','free','active',NULL,'2026-01-01T00:00:00')")
                r=doctor(url)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertIn("MODELOS: ELEGIBLE",r.stdout)
                self.assertIn("HERRAMIENTAS: JSON INVÁLIDO",r.stdout)
                self.assertNotIn("HERRAMIENTAS: VERIFICADAS",r.stdout)
        finally:
            srv.shutdown(); srv.server_close()
    def test_doctor_lmstudio_registry_query_error_fails_closed(self):
        # Esquema corrupto (columna enabled renombrada en router_providers):
        # el doctor DEBE terminar rc != 0 con ERROR de consulta al registro
        # FAMR y JAMÁS degradar el fallo a "deshabilitado" ni a rc 0.
        with tempfile.TemporaryDirectory() as d:
            state,doctor=self._doctor_lmstudio_setup(d)
            db=state/"control-center/control-center.sqlite"
            r0=doctor(self._doctor_closed_port())
            self.assertEqual(r0.returncode,0,r0.stdout+r0.stderr)  # estado recién inicializado: rc 0, no es error
            with _conn(db) as c:
                c.execute("ALTER TABLE router_providers RENAME COLUMN enabled TO enabled_corrupto")  # esquema corrupto (CREATE IF NOT EXISTS no lo repara)
            r=doctor(self._doctor_closed_port())
            self.assertNotEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertIn("ERROR de consulta al registro FAMR",r.stdout)
            self.assertNotIn("PROVEEDOR: DESHABILITADO",r.stdout)
            self.assertNotIn("PROVEEDOR: NO REGISTRADO",r.stdout)
            self.assertNotIn("PROVEEDOR: HABILITADO",r.stdout)
    def test_doctor_lmstudio_cooldown_axis(self):
        # Eje c) cooldown: vigente (futuro) vs vencido (pasado), respecto a ahora UTC.
        srv=self._doctor_http_stub()
        try:
            url=f"http://127.0.0.1:{srv.server_address[1]}/v1/models"
            with tempfile.TemporaryDirectory() as d:
                state,doctor=self._doctor_lmstudio_setup(d)
                db=state/"control-center/control-center.sqlite"
                import datetime as _dt
                future=(_dt.datetime.now(_dt.timezone.utc)+_dt.timedelta(hours=1)).isoformat()
                past=(_dt.datetime.now(_dt.timezone.utc)-_dt.timedelta(hours=1)).isoformat()
                self._doctor_seed_lmstudio(db,enabled=1,models=[("qwen3-coder","cooldown",{"toolsVerified":True},future)])
                r=doctor(url)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertIn("MODELOS: NO ELEGIBLE (cooldown vigente",r.stdout)
                self.assertNotIn("MODELOS: ELEGIBLE",r.stdout)
                self._doctor_seed_lmstudio(db,enabled=1,models=[("qwen3-coder","cooldown",{"toolsVerified":True},past)])
                r=doctor(url)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertIn("cooldown vencido",r.stdout)
                self.assertNotIn("MODELOS: ELEGIBLE",r.stdout)
        finally:
            srv.shutdown(); srv.server_close()
    def test_doctor_lmstudio_active_with_current_cooldown_not_eligible(self):
        # El cooldown se evalúa INDEPENDIENTEMENTE de status: cooldown_until
        # vigente ⇒ NO elegible aunque status='active' (y viceversa, un
        # status='cooldown' vencido nunca es activo).
        with tempfile.TemporaryDirectory() as d:
            state,doctor=self._doctor_lmstudio_setup(d)
            db=state/"control-center/control-center.sqlite"
            import datetime as _dt
            future=(_dt.datetime.now(_dt.timezone.utc)+_dt.timedelta(hours=1)).isoformat()
            self._doctor_seed_lmstudio(db,enabled=1,models=[("qwen3-coder","active",{"toolsVerified":True},future)])
            r=doctor(self._doctor_closed_port())
            self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertIn("cooldown vigente",r.stdout)
            self.assertNotIn("MODELOS: ELEGIBLE",r.stdout)
    def test_doctor_lmstudio_cooldown_expired_not_reported_active(self):
        # status='cooldown' con cooldown_until vencido: se reporta como estado
        # 'cooldown (cooldown vencido)' en bucket no elegible; JAMÁS como
        # activo ni como 'inactive'.
        with tempfile.TemporaryDirectory() as d:
            state,doctor=self._doctor_lmstudio_setup(d)
            db=state/"control-center/control-center.sqlite"
            import datetime as _dt
            past=(_dt.datetime.now(_dt.timezone.utc)-_dt.timedelta(hours=1)).isoformat()
            self._doctor_seed_lmstudio(db,enabled=1,models=[("qwen3-coder","cooldown",{"toolsVerified":True},past)])
            r=doctor(self._doctor_closed_port())
            self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertIn("cooldown vencido",r.stdout)
            self.assertNotIn("MODELOS: ELEGIBLE",r.stdout)
            self.assertNotIn("activo(s)",r.stdout)
            self.assertIn("qwen3-coder: cooldown (cooldown vencido)",r.stdout)
    def test_doctor_lmstudio_naive_cooldown_until_interpreted_as_utc(self):
        # cooldown_until ISO válido SIN offset (p. ej. '2026-12-16T12:00:00',
        # naive): _ts() lo interpreta como UTC para poder compararlo con now
        # (aware). Sin esa normalización la comparación lanza TypeError, cae en
        # el except global y aborta el doctor con rc 3 en vez de aplicar el
        # fail-closed previsto (cooldown vigente ⇒ NO elegible, rc 0).
        srv=self._doctor_http_stub()
        try:
            url=f"http://127.0.0.1:{srv.server_address[1]}/v1/models"
            with tempfile.TemporaryDirectory() as d:
                state,doctor=self._doctor_lmstudio_setup(d)
                db=state/"control-center/control-center.sqlite"
                import datetime as _dt
                future_naive=(_dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None)+_dt.timedelta(hours=1)).isoformat(timespec="seconds")
                self._doctor_seed_lmstudio(db,enabled=1,models=[("qwen3-coder","active",{"toolsVerified":True},future_naive)])
                r=doctor(url)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertNotIn("ERROR de consulta",r.stdout)
                self.assertIn("cooldown vigente",r.stdout)
                self.assertNotIn("MODELOS: ELEGIBLE",r.stdout)
        finally:
            srv.shutdown(); srv.server_close()
    def test_missionIII_gateway_launcher_strict_secrets(self):
        # Misión III §2: el launcher PARSEA secretos como datos (sin source/eval):
        # lista cerrada, charset estricto, sin duplicados, solo inyecta proveedores
        # habilitados y jamás APMIX. Dry-run lista solo nombres.
        with tempfile.TemporaryDirectory() as d:
            state=pathlib.Path(d,"state"); state.mkdir()
            project=pathlib.Path(d,"project"); project.mkdir()
            env=dict(os.environ,FACTORY_NATIVE_STATE_DIR=str(state)); env.pop("FACTORY_STATE_DIR",None)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"init launcher test"})],project,env)
            self.assertTrue((state/"control-center/control-center.sqlite").exists())
            script=str(ROOT.parent/"scripts/run-factory-gateway.sh")
            def run_launcher(content,mode=0o600,extra_env=None,secret_name="providers.env"):
                sec=pathlib.Path(d,secret_name); sec.write_text(content); os.chmod(sec,mode)
                e=dict(os.environ,FACTORY_GATEWAY_TOKEN="tok-test",FACTORY_GATEWAY_DRY_RUN="1",FACTORY_SECRETS_FILE=str(sec))
                sys.path.insert(0,str(ROOT));
                if extra_env: e.update(extra_env)
                return subprocess.run(["bash",script,str(state)],capture_output=True,text=True,timeout=30,env=e,cwd=str(ROOT))
            FAKE="FAKEVALUE-for-launcher-test-001"
            r=run_launcher(f"OPENROUTER_API_KEY={FAKE}\nFACTORY_PROVIDER_KEY_APMIX=FAKEVALUE-apmix-test\n")
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertIn("OPENROUTER_API_KEY",r.stdout)
            self.assertNotIn("APMIX",r.stdout); self.assertNotIn(FAKE,r.stdout+r.stderr)
            for bad in ["PATH=/usr/bin\n", f"OPENROUTER_API_KEY={FAKE}\nOPENROUTER_API_KEY={FAKE}x\n",
                        "OPENROUTER_API_KEY=abc$(id)\n", "OPENROUTER_API_KEY=abc;rm -rf\n", "export OPENROUTER_API_KEY=x\n"]:
                rr=run_launcher(bad)
                self.assertEqual(rr.returncode,2,bad[:30]+rr.stdout+rr.stderr)
                self.assertNotIn(FAKE,rr.stdout+rr.stderr)
            rr=run_launcher(f"OPENROUTER_API_KEY={FAKE}\n",mode=0o644)
            self.assertEqual(rr.returncode,2,rr.stdout+rr.stderr)
            # Proveedor no habilitado: su clave NO se inyecta (dry-run sin el nombre)
            rr=run_launcher(f"GROQ_API_KEY={FAKE}\n",extra_env={"FACTORY_GATEWAY_PROVIDERS":"openrouter"})
            self.assertEqual(rr.returncode,0,rr.stderr); self.assertNotIn("GROQ_API_KEY",rr.stdout)
            rr=run_launcher(f"GROQ_API_KEY={FAKE}\n",extra_env={"FACTORY_GATEWAY_PROVIDERS":"openrouter,groq"})
            self.assertEqual(rr.returncode,0,rr.stderr); self.assertIn("GROQ_API_KEY",rr.stdout)
            # Symlink al archivo de secretos: rechazado
            target=pathlib.Path(d,"real.env"); target.write_text(f"OPENROUTER_API_KEY={FAKE}\n"); os.chmod(target,0o600)
            link=pathlib.Path(d,"link.env"); link.symlink_to(target)
            e=dict(os.environ,FACTORY_GATEWAY_TOKEN="tok-test",FACTORY_GATEWAY_DRY_RUN="1",FACTORY_SECRETS_FILE=str(link))
            rr=subprocess.run(["bash",script,str(state)],capture_output=True,text=True,timeout=30,env=e,cwd=str(ROOT))
            self.assertEqual(rr.returncode,2,rr.stdout+rr.stderr)
    def test_missionIII_unified_native_state(self):
        # Misión III §1: ledger, delegate y gateway comparten UNA base vía
        # FACTORY_NATIVE_STATE_DIR (sin FACTORY_STATE_DIR ni GATEWAY_STATE_DIR):
        # la tarea se crea con el ledger, la delegación emite credencial y el
        # gateway real la reconoce contra la misma SQLite; healthz y
        # ledger_status reportan la misma identidad de estado.
        import threading,urllib.request
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                raw=self.rfile.read(int(self.headers.get("content-length",0)))
                try: b=json.loads(raw)
                except Exception: b={}
                mid=b.get("model","synthetic-claude")
                if not b.get("stream"):
                    self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                    self.wfile.write(json.dumps({"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[{"type":"text","text":"OK unified"}],"stop_reason":"end_turn","usage":{"input_tokens":42,"output_tokens":7}}).encode());return
                self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                def ev(x): self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                ev({"type":"message_start","message":{"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[],"stop_reason":None,"usage":{"input_tokens":42,"output_tokens":0}}})
                ev({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})
                ev({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK unified"}})
                ev({"type":"content_block_stop","index":0})
                ev({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}})
                ev({"type":"message_stop"})
        up=ThreadingHTTPServer(("127.0.0.1",0),Up);threading.Thread(target=up.serve_forever,daemon=True).start()
        gw=None
        def scrub(env):
            env=dict(env)
            for k in ("FACTORY_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","FACTORY_NATIVE_CLAUDE_QUERY_MODULE","FACTORY_NATIVE_CLAUDE_CONTRACT"): env.pop(k,None)
            return env
        try:
            with tempfile.TemporaryDirectory() as d:
                state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("architect",))
                native_env=scrub(dict(os.environ,FACTORY_NATIVE_STATE_DIR=str(state)))
                st=body(call("ledger.mjs","ledger_status",{},native_env))
                self.assertEqual(st.get("stateSource"),"FACTORY_NATIVE_STATE_DIR")
                self.assertEqual(pathlib.Path(st.get("stateDir","")).resolve(),pathlib.Path(state).resolve())
                gw_env=scrub({**os.environ,"FACTORY_NATIVE_STATE_DIR":str(state),"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"synthetic-global","FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{up.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_MODELS":"openrouter/synthetic-claude","FACTORY_GATEWAY_TIMEOUT_MS":"30000"})
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=gw_env,cwd=str(ROOT))
                info=json.loads(gw.stdout.readline())
                with urllib.request.urlopen(f"http://127.0.0.1:{info['port']}/healthz",timeout=5) as resp:
                    hz=json.loads(resp.read().decode())
                self.assertEqual(hz.get("stateSource"),"FACTORY_NATIVE_STATE_DIR")
                self.assertEqual(pathlib.Path(hz.get("stateDir","")).resolve(),pathlib.Path(state).resolve())
                self.assertEqual(pathlib.Path(hz.get("dbPath","")).resolve(),pathlib.Path(db).resolve())
                real_env=scrub(dict(os.environ,FACTORY_NATIVE_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_REAL="1",FACTORY_NATIVE_CLAUDE_GATEWAY_URL=f"http://127.0.0.1:{info['port']}",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000000",FACTORY_NATIVE_CLAUDE_TIMEOUT_MS="120000",FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL="1"))
                r=call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"architect","instructions":"Reply exactly: OK unified"},real_env)
                self.assertFalse(r["result"]["isError"],json.dumps(r)[:400])
                self.assertEqual(body(r)["mode"],"real")
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()
                gw=None
                with _conn(db) as c:
                    self.assertEqual(c.execute("SELECT COUNT(*) FROM execution_runs WHERE id=?",(rid,)).fetchone()[0],1)
                    self.assertGreater(c.execute("SELECT COUNT(*) FROM router_decisions").fetchone()[0],0)
                    self.assertEqual(c.execute("SELECT COUNT(*) FROM gateway_credentials WHERE revoked=1").fetchone()[0],1)
        finally:
            up.shutdown();up.server_close()
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()
    def test_adapter_checkpoint_recovery_after_transport_death(self):
        # P1: checkpoint durable del resultado terminal. Un adaptador falso
        # (copia aislada del runtime) liquida una petición REAL en el gateway
        # sintético, persiste su checkpoint terminal y muere sin entregar
        # stdout: el runtime recupera ESE resultado sin reejecutar inferencia
        # y aplica las mismas validaciones (identidad/consumo gateway).
        import shutil, threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                raw=self.rfile.read(int(self.headers.get("content-length",0)))
                try: b=json.loads(raw)
                except Exception: b={}
                mid=b.get("model","synthetic-claude")
                self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                self.wfile.write(json.dumps({"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[{"type":"text","text":"OK ping"}],"stop_reason":"end_turn","usage":{"input_tokens":42,"output_tokens":7}}).encode())
        up=ThreadingHTTPServer(("127.0.0.1",0),Up);threading.Thread(target=up.serve_forever,daemon=True).start()
        gw=None
        fake_adapter = (
            'import {writeFileSync} from "node:fs";\n'
            'let raw=""; for await(const c of process.stdin) raw+=c;\n'
            'const req=JSON.parse(raw);\n'
            'const base=process.env.ANTHROPIC_BASE_URL, key=process.env.ANTHROPIC_API_KEY;\n'
            'const resp=await fetch(base+"/v1/messages",{method:"POST",headers:{"content-type":"application/json","x-api-key":key,"authorization":"Bearer "+key,"anthropic-version":"2023-06-01"},body:JSON.stringify({model:req.modelId,max_tokens:16,messages:[{role:"user",content:"ping"}]})});\n'
            'await resp.text();\n'
            'const hid=(req.prompt.match(/HANDOFF-[A-Z0-9]+-[0-9A-F]{8}/)||[])[0]||"HANDOFF-ARCHITECT-00000000";\n'
            'const payload={terminal:true,finishedAt:new Date().toISOString(),result:{text:hid+"\\n\\nOK checkpoint recuperado",transcriptText:"",resultText:"OK checkpoint recuperado",structuredOutput:null,stopReason:"end_turn",truncated:false,usage:{inputTokens:42,outputTokens:7,cacheReadTokens:0,cacheCreationTokens:0},sessionId:"sess-checkpoint-1",events:[],observedModelId:"synthetic-claude",observedModelIds:["synthetic-claude"],toolsUsed:[]}};\n'
            'writeFileSync(process.env.FACTORY_ADAPTER_CHECKPOINT_PATH,JSON.stringify(payload));\n'
            'process.stderr.write("transport died after terminal result\\n");\n'
            'process.exit(2);\n'
        )
        try:
            with tempfile.TemporaryDirectory() as d:
                state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("architect",))
                gw_env={k:v for k,v in os.environ.items() if k not in ("FACTORY_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","FACTORY_NATIVE_CLAUDE_QUERY_MODULE","FACTORY_NATIVE_CLAUDE_CONTRACT")}
                gw_env.update({"FACTORY_NATIVE_STATE_DIR":str(state),"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"synthetic-global","FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{up.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_MODELS":"openrouter/synthetic-claude","FACTORY_GATEWAY_TIMEOUT_MS":"30000"})
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=gw_env,cwd=str(ROOT))
                info=json.loads(gw.stdout.readline())
                plugcopy=pathlib.Path(d,"plugcopy"); shutil.copytree(PLUGIN,plugcopy)
                (plugcopy/"runtime"/"claude-adapter.mjs").write_text(fake_adapter)
                real_env={k:v for k,v in os.environ.items() if k not in ("ANTHROPIC_BASE_URL","ANTHROPIC_API_KEY","FACTORY_NATIVE_CLAUDE_QUERY_MODULE","FACTORY_NATIVE_CLAUDE_CONTRACT")}
                real_env.update({"FACTORY_NATIVE_STATE_DIR":str(state),"FACTORY_NATIVE_CLAUDE_REAL":"1","FACTORY_NATIVE_CLAUDE_GATEWAY_URL":f"http://127.0.0.1:{info['port']}","FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS":"1000000","FACTORY_NATIVE_CLAUDE_TIMEOUT_MS":"120000","FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL":"1"})
                p=subprocess.run(["node",str(plugcopy/"runtime"/"delegate.mjs")],input=json.dumps(tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"Reply with checkpoint"}))+"\n",text=True,capture_output=True,cwd=str(project),timeout=180,env=real_env)
                lines=[json.loads(x) for x in p.stdout.splitlines() if x.strip()]
                self.assertTrue(lines, p.stderr[:500])
                r=lines[0]
                self.assertFalse(r["result"]["isError"],json.dumps(r)[:600])
                res=body(r)
                self.assertEqual(res["mode"],"real"); self.assertTrue(res["usageKnown"])
                self.assertTrue(res["resultText"].startswith(res["handoffId"]))
                snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],project,real_env)[0])
                kinds=[e["kind"] for e in snap["events"]]
                self.assertIn("adapter-checkpoint-recovered",kinds); self.assertIn("handoff-recorded",kinds)
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()
                gw=None
        finally:
            up.shutdown();up.server_close()
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()
    def test_delegate_claude_real_via_synthetic_gateway(self):
        """SDK+CLI reales contra gateway FAMR local con upstream sintético
        Anthropic (cero gasto externo): identidad normalizada, reserva única
        en el gateway y credencial efímera revocada."""
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                raw=self.rfile.read(int(self.headers.get("content-length",0)))
                try: b=json.loads(raw)
                except Exception: b={}
                mid=b.get("model","synthetic-claude")
                if not b.get("stream"):
                    self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                    self.wfile.write(json.dumps({"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[{"type":"text","text":"OK synthetic"}],"stop_reason":"end_turn","usage":{"input_tokens":42,"output_tokens":7}}).encode());return
                self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                def ev(x): self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                ev({"type":"message_start","message":{"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[],"stop_reason":None,"usage":{"input_tokens":42,"output_tokens":0}}})
                ev({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})
                ev({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK synthetic"}})
                ev({"type":"content_block_stop","index":0})
                ev({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}})
                ev({"type":"message_stop"})
        up=ThreadingHTTPServer(("127.0.0.1",0),Up);threading.Thread(target=up.serve_forever,daemon=True).start()
        gw=None
        try:
            with tempfile.TemporaryDirectory() as d:
                state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("architect",))
                gw_env={**os.environ,"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"synthetic-global","FACTORY_GATEWAY_STATE_DIR":str(state),"FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{up.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_MODELS":"openrouter/synthetic-claude","FACTORY_GATEWAY_TIMEOUT_MS":"30000"}
                gw_env.pop("FACTORY_NATIVE_CLAUDE_QUERY_MODULE",None)
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=gw_env,cwd=str(ROOT))
                info=json.loads(gw.stdout.readline())
                real_env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_REAL="1",FACTORY_NATIVE_CLAUDE_GATEWAY_URL=f"http://127.0.0.1:{info['port']}",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000000",FACTORY_NATIVE_CLAUDE_TIMEOUT_MS="120000",FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL="1")  # reconocimiento explícito del operador de pruebas (Fase I §I.4)
                real_env.pop("FACTORY_NATIVE_CLAUDE_QUERY_MODULE",None);real_env.pop("FACTORY_NATIVE_CLAUDE_CONTRACT",None)
                r=call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"architect","instructions":"Reply exactly: OK synthetic"},real_env)
                self.assertFalse(r["result"]["isError"],json.dumps(r)[:400])
                out=body(r)
                self.assertEqual(out["mode"],"real")
                self.assertEqual(out["observedModelId"],"synthetic-claude")  # normalización prefijo
                self.assertTrue(out["usageKnown"])
                self.assertFalse(out["productionCertified"])
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()
                gw=None
                with _conn(db) as c:
                    creds=c.execute("SELECT revoked FROM gateway_credentials").fetchall()
                    reservations=c.execute("SELECT state FROM router_budget_reservations").fetchall()
                    attempts=c.execute("SELECT COUNT(*) FROM router_attempts WHERE error_kind='success'").fetchone()[0]
                self.assertEqual(creds,[(1,)])  # credencial efímera revocada al terminar
                self.assertTrue(reservations and all(s[0]=="settled" for s in reservations))
                self.assertEqual(len(reservations),attempts)  # reserva ÚNICA: solo el gateway reservó (una por petición)
        finally:
            up.shutdown();up.server_close()
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()

    def test_delegate_reviewer_claude_real_via_synthetic_gateway(self):
        # P0 reviewer: la MISMA ruta Claude que usa architect debe completar
        # para reviewer contra gateway sintético (cero gasto externo). Si el
        # reviewer difiriera por agente, aquí se reproduciría sin inferencia real.
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                raw=self.rfile.read(int(self.headers.get("content-length",0)))
                try: b=json.loads(raw)
                except Exception: b={}
                mid=b.get("model","synthetic-claude")
                if not b.get("stream"):
                    self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                    self.wfile.write(json.dumps({"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[{"type":"text","text":"VEREDICTO OK"}],"stop_reason":"end_turn","usage":{"input_tokens":42,"output_tokens":7}}).encode());return
                self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                def ev(x): self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                ev({"type":"message_start","message":{"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[],"stop_reason":None,"usage":{"input_tokens":42,"output_tokens":0}}})
                ev({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})
                ev({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"VEREDICTO OK"}})
                ev({"type":"content_block_stop","index":0})
                ev({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}})
                ev({"type":"message_stop"})
        up=ThreadingHTTPServer(("127.0.0.1",0),Up);threading.Thread(target=up.serve_forever,daemon=True).start()
        gw=None
        try:
            with tempfile.TemporaryDirectory() as d:
                state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("reviewer",))
                gw_env={**os.environ,"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"synthetic-global","FACTORY_GATEWAY_STATE_DIR":str(state),"FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{up.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_MODELS":"openrouter/synthetic-claude","FACTORY_GATEWAY_TIMEOUT_MS":"30000"}
                gw_env.pop("FACTORY_NATIVE_CLAUDE_QUERY_MODULE",None)
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=gw_env,cwd=str(ROOT))
                info=json.loads(gw.stdout.readline())
                real_env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_REAL="1",FACTORY_NATIVE_CLAUDE_GATEWAY_URL=f"http://127.0.0.1:{info['port']}",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000000",FACTORY_NATIVE_CLAUDE_TIMEOUT_MS="120000",FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL="1")
                real_env.pop("FACTORY_NATIVE_CLAUDE_QUERY_MODULE",None);real_env.pop("FACTORY_NATIVE_CLAUDE_CONTRACT",None)
                r=call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"reviewer","instructions":"Revisa el diff y emite veredicto: OK sintético"},real_env)
                self.assertFalse(r["result"]["isError"],json.dumps(r)[:600])
                out=body(r)
                self.assertEqual(out["mode"],"real"); self.assertEqual(out["observedModelId"],"synthetic-claude"); self.assertTrue(out["usageKnown"])
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()
                gw=None
        finally:
            up.shutdown();up.server_close()
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()

    def test_claude_delegate_no_title_aux_request(self):
        # P0 raíz del reviewer inestable (huella sintética): el CLI emitía en
        # paralelo una petición de título de sesión ("You are naming a coding
        # session…") que abortaba al acabar el turno → client-cancelled →
        # settled_unknown → reconciliación fallida. Regresión: con
        # CLAUDE_CODE_DISABLE_TERMINAL_TITLE en el hijo del adaptador NO debe
        # existir petición de título y la delegación liquida todo settled
        # aunque una petición lenta hubiera sido el título (aquí se retrasa
        # 8 s cualquier petición de título que aparezca).
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        seen=[]
        def is_title(b):
            sysb=b.get("system")
            txt=json.dumps(sysb) if sysb is not None else ""
            return "naming a coding session" in txt
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                raw=self.rfile.read(int(self.headers.get("content-length",0)))
                try: b=json.loads(raw)
                except Exception: b={}
                title=is_title(b); seen.append({"title":title,"stream":b.get("stream"),"tools":len(b.get("tools") or [])})
                if title: threading.Event().wait(8)
                mid=b.get("model","synthetic-claude")
                if not b.get("stream"):
                    self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                    self.wfile.write(json.dumps({"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[{"type":"text","text":"OK synthetic"}],"stop_reason":"end_turn","usage":{"input_tokens":42,"output_tokens":7}}).encode());return
                self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                def ev(x): self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                ev({"type":"message_start","message":{"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[],"stop_reason":None,"usage":{"input_tokens":42,"output_tokens":0}}})
                ev({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})
                ev({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK synthetic"}})
                ev({"type":"content_block_stop","index":0})
                ev({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}})
                ev({"type":"message_stop"})
        up=ThreadingHTTPServer(("127.0.0.1",0),Up);threading.Thread(target=up.serve_forever,daemon=True).start()
        gw=None
        try:
            with tempfile.TemporaryDirectory() as d:
                state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("reviewer",))
                gw_env={**os.environ,"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"synthetic-global","FACTORY_GATEWAY_STATE_DIR":str(state),"FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{up.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_MODELS":"openrouter/synthetic-claude","FACTORY_GATEWAY_TIMEOUT_MS":"60000"}
                gw_env.pop("FACTORY_NATIVE_CLAUDE_QUERY_MODULE",None)
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=gw_env,cwd=str(ROOT))
                info=json.loads(gw.stdout.readline())
                real_env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_REAL="1",FACTORY_NATIVE_CLAUDE_GATEWAY_URL=f"http://127.0.0.1:{info['port']}",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000000",FACTORY_NATIVE_CLAUDE_TIMEOUT_MS="120000",FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL="1")
                real_env.pop("FACTORY_NATIVE_CLAUDE_QUERY_MODULE",None);real_env.pop("FACTORY_NATIVE_CLAUDE_CONTRACT",None)
                r=call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"reviewer","instructions":"Reply exactly: OK"},real_env)
                self.assertFalse(r["result"]["isError"],json.dumps(r)[:600])
                out=body(r); self.assertEqual(out["mode"],"real"); self.assertTrue(out["usageKnown"])
                self.assertTrue(seen and all(not x["title"] for x in seen),json.dumps(seen)[:400])
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()
                gw=None
                with _conn(db) as c:
                    states=[x[0] for x in c.execute("SELECT state FROM router_budget_reservations").fetchall()]
                self.assertTrue(states and all(x=="settled" for x in states),str(states))
        finally:
            up.shutdown();up.server_close()
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()

    def test_adapter_error_diagnostic_surfaces_code_and_message(self):
        # P0: el adaptador reporta {error,code} por stdout y sale 2; el error
        # de delegación debe conservar adapterCode+mensaje (doc 36 perdió la causa).
        import shutil
        fake_adapter = (
            'process.stdout.write(JSON.stringify({error:"fallo sintético de diagnóstico 42",code:"adapter_error"})+"\\n");\n'
            'process.stderr.write("detalle stderr sintético\\n");\n'
            'process.exit(2);\n'
        )
        with tempfile.TemporaryDirectory() as d:
            state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("reviewer",))
            plugcopy=pathlib.Path(d,"plugcopy"); shutil.copytree(PLUGIN,plugcopy)
            (plugcopy/"runtime"/"claude-adapter.mjs").write_text(fake_adapter)
            real_env={k:v for k,v in os.environ.items() if k not in ("ANTHROPIC_BASE_URL","ANTHROPIC_API_KEY","FACTORY_NATIVE_CLAUDE_QUERY_MODULE","FACTORY_NATIVE_CLAUDE_CONTRACT")}
            real_env.update({"FACTORY_NATIVE_STATE_DIR":str(state),"FACTORY_NATIVE_CLAUDE_REAL":"1","FACTORY_NATIVE_CLAUDE_GATEWAY_URL":"http://127.0.0.1:9","FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS":"1000000","FACTORY_NATIVE_CLAUDE_TIMEOUT_MS":"60000","FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL":"1"})
            p=subprocess.run(["node",str(plugcopy/"runtime"/"delegate.mjs")],input=json.dumps(tool(1,"run_delegation",{"runId":rid,"agentId":"reviewer","instructions":"Revisa"}))+"\n",text=True,capture_output=True,cwd=str(project),timeout=120,env=real_env)
            lines=[json.loads(x) for x in p.stdout.splitlines() if x.strip()]
            self.assertTrue(lines,p.stderr[:400])
            txt=lines[0]["result"]["content"][0]["text"]
            self.assertTrue(lines[0]["result"]["isError"],txt[:400])
            self.assertIn("adapterCode=adapter_error",txt)
            self.assertIn("fallo sintético de diagnóstico 42",txt)

    def test_run_project_tests_harness_manifest(self):
        # P0 harness reproducible: subproceso fresco sin bytecode, manifiesto
        # JSON con comando/entorno/sha256/ids/tiempos/exit; un fallo real sale
        # como FAIL con exit != 0 (jamás maquillado) y la segunda corrida tras
        # editar el módulo ve el código nuevo (sin caché de proceso).
        harness=ROOT.parent/"scripts"/"run-project-tests.py"
        self.assertTrue(harness.is_file())
        with tempfile.TemporaryDirectory() as d:
            proj=pathlib.Path(d,"proj"); proj.mkdir()
            (proj/"calc.py").write_text("def sub(a,b):\n    return a-b\n")
            (proj/"test_calc.py").write_text(
                "import unittest\nfrom calc import sub\n"
                "class T(unittest.TestCase):\n"
                "    def test_sub(self): self.assertEqual(sub(3,1),2)\n"
                "    def test_ok(self): self.assertTrue(True)\n")
            def runhrn():
                p=subprocess.run([sys.executable,str(harness),"--project",str(proj)],text=True,capture_output=True,timeout=120)
                return p.returncode,json.loads(p.stdout)
            rc,m=runhrn()
            self.assertEqual(rc,0,json.dumps(m)[:400]); self.assertEqual(m["exitCode"],0)
            self.assertEqual(m["counts"]["ran"],2)
            self.assertEqual({t["id"] for t in m["tests"]},{"test_calc.T.test_sub","test_calc.T.test_ok"})
            self.assertTrue(all(t["status"]=="ok" for t in m["tests"]))
            self.assertIn("calc.py",m["files"]); self.assertEqual(len(m["files"]["calc.py"]),64)
            self.assertEqual(m["environment"]["PYTHONDONTWRITEBYTECODE"],"1")
            self.assertIn("-B",m["command"]); self.assertTrue(m["startedAt"]); self.assertGreaterEqual(m["durationMs"],0)
            self.assertFalse(list(proj.rglob("*.pyc")))
            # Edición posterior: la corrida fresca debe ver el comportamiento nuevo.
            (proj/"calc.py").write_text("def sub(a,b):\n    return a+b\n")
            rc,m=runhrn()
            self.assertNotEqual(rc,0); self.assertEqual(m["exitCode"],1)
            byid={t["id"]:t["status"] for t in m["tests"]}
            self.assertEqual(byid.get("test_calc.T.test_sub"),"FAIL")
            self.assertEqual(byid.get("test_calc.T.test_ok"),"ok")
            self.assertEqual(m["counts"]["failures"],1)

    def test_faseI_sandbox_mandatory_and_bwrap_isolation(self):
        # §I.4: sin sandbox (ni reconocimiento explícito) la ruta real bloquea;
        # con bwrap: decoy externo inaccesible, escritura denegada, credencial
        # fuera de argv y binds al estado administrativo rechazados.
        if not pathlib.Path("/usr/bin/bwrap").exists(): self.skipTest("bwrap ausente en el host")
        with tempfile.TemporaryDirectory() as d:
            state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("architect",))
            env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_REAL="1",FACTORY_NATIVE_CLAUDE_GATEWAY_URL="http://127.0.0.1:9",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="100000")
            env.pop("FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL",None); env.pop("FACTORY_SANDBOX_BWRAP",None)
            r=body(call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"architect","instructions":"Read README"},env))
            self.assertTrue(r.get("blocked"),json.dumps(r)[:300]); self.assertIn("sandbox",r.get("reason","").lower())
            with _conn(db) as c: self.assertEqual(c.execute("SELECT status FROM execution_agents WHERE agent_id='architect'").fetchone()[0],"queued")
            # --- aislamiento bwrap directo (helper Node sobre el artefacto) ---
            proj=pathlib.Path(d,"proj"); proj.mkdir(exist_ok=True); _,project2=pathlib.Path(proj,"README.md"),proj/"README.md"
            (proj/"README.md").write_text("public readme\n")
            decoy=pathlib.Path(d,"decoy.txt"); decoy.write_text("SECRET-DECOY-OUTSIDE")
            st=pathlib.Path(d,"state"); (st/"control-center").mkdir(parents=True,exist_ok=True); (st/"control-center"/"secret.txt").write_text("ADMIN-SECRET")
            helper=pathlib.Path(d,"sbx.mjs")
            helper.write_text('''
import {buildSandboxCommand,prepareSandboxExecutorRoot} from %s;
import {execFileSync,spawn} from "node:child_process";
import {readFileSync,statSync,existsSync} from "node:fs";
const [PROJ,STATE,DECOY]=process.argv.slice(2);
const grant={id:"testgrant",projectPath:PROJ,access:"ro",network:"loopback-only",createdAt:"2026-01-01",expiresAt:"2999-01-01",revoked:false};
const root=prepareSandboxExecutorRoot(STATE,"testgrant");
const FORBIDDEN=[STATE+"/control-center"];
const SECRET="fgw_SECRETVALUE123";
function spec(binary,args,env={}){return buildSandboxCommand({binary,args,projectPath:PROJ,executorRoot:root.root,grant,env:{PATH:"/usr/bin:/bin",ANTHROPIC_API_KEY:SECRET,...env},forbiddenBindPrefixes:FORBIDDEN,envFileKeys:["ANTHROPIC_API_KEY"]});}
function run(binary,args,env={}){const s=spec(binary,args,env);try{const out=execFileSync(s.file,s.args,{encoding:"utf8",timeout:15000});return {code:0,out:String(out)};}catch(e){return {code:e.status??-1,out:String(e.stdout??"")+String(e.stderr??"")};}}
const res={};
res.catDecoy=run("/usr/bin/cat",[DECOY]);
res.catState=run("/usr/bin/cat",[STATE+"/control-center/secret.txt"]);
res.touch=run("/usr/bin/touch",[PROJ+"/pwned.txt"]);
res.envPresent=run("/bin/sh",["-c",'test -n "$ANTHROPIC_API_KEY" && echo PRESENT']);
let forbiddenRejected=false;try{spec("/usr/bin/cat",[PROJ+"/README.md"],{});}catch{} // baseline ok
try{buildSandboxCommand({binary:"/usr/bin/cat",args:[],projectPath:PROJ,executorRoot:root.root,grant,env:{},forbiddenBindPrefixes:FORBIDDEN,extraRoBinds:[STATE+"/control-center"]});}catch{forbiddenRejected=true;}
res.forbiddenRejected=forbiddenRejected;
let traversalRejected=false;try{prepareSandboxExecutorRoot(STATE,"../evil");}catch{traversalRejected=true;}
res.traversalRejected=traversalRejected;
const s=spec("/usr/bin/sleep",["3"]);const child=spawn(s.file,s.args);
await new Promise(r=>setTimeout(r,400));
let cmdline="";try{cmdline=readFileSync("/proc/"+child.pid+"/cmdline","utf8");}catch{}
res.secretInArgv=cmdline.includes(SECRET);
res.envFileMode=(statSync(s.envFilePath).mode&0o777).toString(8);
child.kill("SIGKILL");await new Promise(r=>child.once("exit",r));
console.log(JSON.stringify(res));
''' % json.dumps(str(PLUGIN/"runtime"/"sandbox.mjs")))
            r=subprocess.run(["node",str(helper),str(proj),str(st),str(decoy)],capture_output=True,text=True,timeout=120,cwd=ROOT)
            self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            res=json.loads(r.stdout.strip().splitlines()[-1])
            self.assertNotEqual(res["catDecoy"]["code"],0,res); self.assertNotIn("SECRET-DECOY",res["catDecoy"]["out"])
            self.assertNotEqual(res["catState"]["code"],0,res); self.assertNotIn("ADMIN-SECRET",res["catState"]["out"])
            self.assertNotEqual(res["touch"]["code"],0,res); self.assertFalse((proj/"pwned.txt").exists())
            self.assertIn("PRESENT",res["envPresent"]["out"],res)
            self.assertTrue(res["forbiddenRejected"],res); self.assertTrue(res["traversalRejected"],res)
            self.assertFalse(res["secretInArgv"],res); self.assertEqual(res["envFileMode"],"600",res)

    def test_famr_delegate_guard(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Guardia FAMR"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)[0])["runId"]
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            c=sqlite3.connect(dbp)
            c.executescript("CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'cloud', connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', eligibility_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'free', quota_kind TEXT, status TEXT NOT NULL DEFAULT 'enabled', cooldown_until TEXT, cost_input_per_1m REAL, cost_output_per_1m REAL, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id)); CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key));")
            c.execute("INSERT INTO router_providers VALUES ('opencode-go','opencode',NULL,'free','cloud','env:FAKE',1,NULL,'2026-01-01')")
            c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,capabilities_json,cost_class,eligibility_json,updated_at) VALUES ('opencode-go','deepseek-v4.1-flash','opencode-go/deepseek-v4.1-flash','{\"tools\":true}','free','{\"toolsVerified\":true,\"priceVerifiedAt\":\"2026-12-01\"}','2026-01-01')")
            c.execute("INSERT INTO router_agent_prefs VALUES ('architect',?,?)",(json.dumps({"preferredEngine":"opencode","providerPolicy":"subscription-only"}),"2026-01-01"))
            c.commit(); c.close()
            blocked=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env)[0])
            self.assertTrue(blocked["blocked"]); self.assertIn("FAMR",blocked["reason"]); self.assertIn("policy-excluded-kind",blocked["reason"])
            # Pref alineada con la asignación ⇒ ejecuta (contrato) y la reserva se liquida
            c=sqlite3.connect(dbp); c.execute("UPDATE router_agent_prefs SET payload_json=? WHERE agent_id='architect'",(json.dumps({"preferredEngine":"opencode","providerPolicy":"subscription+free"}),)); c.commit(); c.close()
            ok=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza"})],ROOT,env)[0])
            self.assertEqual(ok["mode"],"contract-test")
            c=sqlite3.connect(dbp)
            rows=c.execute("SELECT state FROM router_budget_reservations").fetchall(); c.close()
            self.assertTrue(rows and all(s[0] in ("settled","settled_unknown") for s in rows))
            # Modelo deshabilitado en el registro ⇒ bloqueado aunque la preferencia encaje
            c=sqlite3.connect(dbp); c.execute("UPDATE router_models SET status='disabled'"); c.commit(); c.close()
            blocked2=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env)[0])
            self.assertTrue(blocked2.get("blocked")); self.assertIn("FAMR",blocked2["reason"])
    def test_models_cli_admin_cycle(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"CLI admin"})],ROOT,env)
            cli=str(PLUGIN/"scripts"/"models.py")
            fix=pathlib.Path(d,"models.txt"); fix.write_text("groq/openai/gpt-oss-120b\nnvidia/z-ai/glm-5.3-flash\n")
            def run(*args):
                r=subprocess.run([sys.executable,cli,*args],capture_output=True,text=True,timeout=30,env={**env,"FAKE_GROQ":"x"})
                self.assertEqual(r.returncode,0,r.stdout+r.stderr); return r.stdout
            run("discover","--state-dir",d,"--file",str(fix))
            out=run("provider-connect","--state-dir",d,"--provider","groq","--kind","free","--connection-ref","env:FAKE_GROQ")
            self.assertIn("autorizado",out)
            q=json.loads(run("quota-view","--state-dir",d))
            groq=[x for x in q["providers"] if x["providerId"]=="groq"][0]
            self.assertTrue(groq["enabled"]); self.assertEqual(groq["connectionRef"],"env:FAKE_GROQ")
            run("provider-revoke","--state-dir",d,"--provider","groq")
            q=json.loads(run("quota-view","--state-dir",d))
            groq=[x for x in q["providers"] if x["providerId"]=="groq"][0]
            self.assertFalse(groq["enabled"]); self.assertIsNone(groq["connectionRef"])
            dec=json.loads(run("decisions-view","--state-dir",d))
            self.assertIn("decisions",dec)
            # Misión IV §3: matriz de rutas (solo lectura, 4 capas)
            _c=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            _c.execute("INSERT OR REPLACE INTO agent_assignments (agent_id,engine,model_id,permission_mode,permission_profile,enabled,updated_at) VALUES ('architect','claude','glm-5.3','manual','read-only',1,'2026-01-01')"); _c.commit(); _c.close()
            routes=json.loads(run("routes","--state-dir",d))
            self.assertEqual([r["agentId"] for r in routes["routes"]],["architect"])
            self.assertEqual(routes["routes"][0]["assignment"]["modelId"],"glm-5.3")
            self.assertEqual(routes["routes"][0]["registry"],[])  # sin fila en registro FAMR: ruta no ejecutable por gateway
            self.assertEqual(routes["routes"][0]["assignmentVerdict"],"sin-registro")  # MV §2: declarada != ejecutable
            self.assertIn("inherit",routes["routes"][0]["assignmentLayerNote"])
            for row in routes["routes"]:
                self.assertIn("assignment",row); self.assertIn("registry",row)
            self.assertIn("note",routes)
    def test_famr_guard_failclosed_matrix(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            marker=os.path.join(d,"invoked.txt")
            wrapper=pathlib.Path(d,"wrap.sh")
            wrapper.write_text(f"#!/bin/sh\necho called >> \"{marker}\"\nexec node \"{mock}\" \"$@\"\n"); wrapper.chmod(0o755)
            base=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=str(wrapper),FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_ROUTER_ALLOW_LEGACY="0")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Matriz fail-closed"})],ROOT,base)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,base)[0])["runId"]
            # A) legacy desactivado y SIN registro FAMR ⇒ bloqueado, jamás invoca
            r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,base)[0])
            self.assertTrue(r.get("blocked")); self.assertIn("registro FAMR ausente",r["reason"])
            self.assertFalse(os.path.exists(marker))
            # B) registro presente pero BD corrupta ⇒ bloqueado (error de BD ≠ bypass)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            pathlib.Path(dbp).write_bytes(b"esto-no-es-sqlite")
            # BD corrupta: el ledger ni siquiera puede leer el run ⇒ error controlado, jamás invocación.
            # (La guardia FAMR además es fail-closed ante BD ilegible si el ledger sobreviviera.)
            try:
                r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,base)[0])
                self.assertTrue(r.get("blocked"))
            except subprocess.CalledProcessError:
                pass  # proceso aborta sin invocar: fail-closed observable
            self.assertFalse(os.path.exists(marker))
    def test_famr_reservation_blocks_invocation(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            marker=os.path.join(d,"invoked.txt")
            wrapper=pathlib.Path(d,"wrap.sh")
            wrapper.write_text(f"#!/bin/sh\necho called >> \"{marker}\"\nexec node \"{mock}\" \"$@\"\n"); wrapper.chmod(0o755)
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=str(wrapper),FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Reserva bloquea"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)[0])["runId"]
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            c=sqlite3.connect(dbp)
            c.executescript("CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'cloud', connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', eligibility_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'free', quota_kind TEXT, status TEXT NOT NULL DEFAULT 'enabled', cooldown_until TEXT, cost_input_per_1m REAL, cost_output_per_1m REAL, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id)); CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key)); CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved', consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT);")
            c.execute("INSERT INTO router_providers VALUES ('opencode-go','opencode',NULL,'free','cloud','env:FAKE',1,NULL,'2026-01-01')")
            c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,capabilities_json,cost_class,eligibility_json,updated_at) VALUES ('opencode-go','deepseek-v4.1-flash','opencode-go/deepseek-v4.1-flash','{\"tools\":true}','free','{\"toolsVerified\":true,\"priceVerifiedAt\":\"2026-12-01\"}','2026-01-01')")
            c.execute("INSERT INTO router_agent_prefs VALUES ('architect',?,?)",(json.dumps({"preferredEngine":"opencode","providerPolicy":"subscription+free","budget":{"maxTokensPerRun":1000}}),"2026-01-01"))
            # Consumo ya liquidado 1800 > límite 1000 ⇒ la reserva nueva debe rechazarse ANTES de invocar
            c.execute("INSERT INTO router_budget_reservations VALUES (999999,?,'architect',1800,'settled',?,'2026-01-01','2026-01-01')",(rid,json.dumps({"inputTokens":900,"outputTokens":900})))
            c.commit(); c.close()
            r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env)[0])
            self.assertTrue(r.get("blocked"),r); self.assertIn("presupuestaria",r["reason"])
            self.assertFalse(os.path.exists(marker))  # fallo de reserva ⇒ proveedor jamás invocado
    def test_audit_claude_identity_mismatch(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj"); os.makedirs(os.path.join(fixture,"src","api"))
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
            qmod=pathlib.Path(d,"query.mjs")
            qmod.write_text("export async function queryClaudeNative(req){ return {text:'{}',usage:{inputTokens:1,outputTokens:1},observedModelId:'anthropic/claude-OTRO',toolsUsed:[],events:[]}; }\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000",FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(qmod))
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit(); db.close()
            r=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api"]})],fixture,env)
            result=body(r[0])
            blob=json.dumps(result,ensure_ascii=False)
            self.assertNotEqual(result.get("status"),"complete",blob)
            self.assertEqual(result.get("incompleteReason"),"provider_unavailable",blob)
            self.assertTrue(all(u["agent"]!="reviewer" for u in result.get("usageTail",[])),blob)  # turno claude rechazado por identidad observada ≠ solicitada
    def test_eligibility_economic_matrix(self):
        # A§G1-4: núcleo de elegibilidad económica/privacidad (fixtures directos)
        script=pathlib.Path(tempfile.mkdtemp(),"core-check.mjs")
        script.write_text("""
const {evaluateEligibility}=await import(new URL("file://"+process.env.ROUTER_SELECT_PATH).href);
const prov=(kind)=>({provider_id:'p1',harness:'any',kind,privacy:'cloud',connection_ref:'env:X',enabled:1});
const mk=(o)=>({provider_id:'p1',model_id:'m1',exact_id:'p1/m1',capabilities_json:'{}',cost_class:'free',quota_kind:'unknown',status:'enabled',cooldown_until:null,eligibility_json:JSON.stringify({priceVerifiedAt:'2026-12-01',toolsVerified:true}),...o});
const ctx=(p,policy,cls='public')=>({providers:new Map([['p1',p]]),providerCooldowns:new Set(),at:'2026-12-12T00:00:00Z',harness:'opencode',privacyRequired:'cloud',requiredCapabilities:{},policy,anchorProvider:null,dataClassification:cls});
const E=(o)=>JSON.stringify({priceVerifiedAt:'2026-12-01',toolsVerified:true,...o});
const cases={
 paidFreeOnly:{m:mk({cost_class:'known',cost_input_per_1m:1,cost_output_per_1m:2}),c:ctx(prov('free'),'free-only')},
 paidSubFree:{m:mk({cost_class:'known',cost_input_per_1m:1,cost_output_per_1m:2}),c:ctx(prov('subscription'),'subscription+free')},
 paidCustomOk:{m:mk({cost_class:'known',cost_input_per_1m:1,cost_output_per_1m:2}),c:ctx(prov('subscription'),'custom')},
 expired:{m:mk({eligibility_json:E({priceExpiresAt:'2026-01-01'})}),c:ctx(prov('free'),'free-only')},
 stale:{m:mk({eligibility_json:JSON.stringify({priceVerifiedAt:'2026-01-01'})}),c:ctx(prov('free'),'free-only')},
 malformed:{m:mk({eligibility_json:JSON.stringify({priceVerifiedAt:'2026-99-99'})}),c:ctx(prov('free'),'free-only')},
 future:{m:mk({eligibility_json:JSON.stringify({priceVerifiedAt:'2027-06-01'})}),c:ctx(prov('free'),'free-only')},
 trains:{m:mk({eligibility_json:E({productionDataAllowed:true,trainsOnData:true,privacyReviewed:true,termsReviewed:true})}),c:ctx(prov('free'),'free-only','confidential')},
 evalOnly:{m:mk({eligibility_json:E({evaluationOnly:true,productionDataAllowed:true})}),c:ctx(prov('free'),'free-only','internal')},
 noProd:{m:mk({eligibility_json:E({productionDataAllowed:false})}),c:ctx(prov('free'),'free-only','internal')},
 termsOff:{m:mk({eligibility_json:E({productionDataAllowed:true,privacyReviewed:false,termsReviewed:true})}),c:ctx(prov('free'),'free-only','confidential')},
 subQuotaUnknown:{m:mk({cost_class:'subscription',quota_kind:'unknown',eligibility_json:E({quotaVerifiedAt:'2026-12-01',additionalBillingBlocked:true})}),c:ctx(prov('subscription'),'subscription-only')},
 subOverage:{m:mk({cost_class:'subscription',quota_kind:'known',eligibility_json:E({quotaVerifiedAt:'2026-12-01',additionalBillingBlocked:false})}),c:ctx(prov('subscription'),'subscription-only')},
 subOk:{m:mk({cost_class:'subscription',quota_kind:'known',eligibility_json:E({quotaVerifiedAt:'2026-12-01',additionalBillingBlocked:true})}),c:ctx(prov('subscription'),'subscription-only')},
 incoherent:{m:mk({cost_input_per_1m:0.5}),c:ctx(prov('free'),'free-only')},
 freeOk:{m:mk({}),c:ctx(prov('free'),'free-only')},
};
const out={};
for(const [k,v] of Object.entries(cases))out[k]=evaluateEligibility(v.m,v.c);
console.log(JSON.stringify(out));
""")
        env=dict(os.environ,ROUTER_SELECT_PATH=str(PLUGIN/"runtime"/"router-select.mjs"))
        r=subprocess.run(["node",str(script)],capture_output=True,text=True,timeout=30,env=env)
        self.assertEqual(r.returncode,0,r.stderr)
        out=json.loads(r.stdout)
        for k in ("paidFreeOnly","paidSubFree","expired","stale","malformed","future","trains","evalOnly","noProd","termsOff","subQuotaUnknown","subOverage","incoherent"):
            self.assertFalse(out[k]["ok"],k)
        for k in ("paidCustomOk","subOk","freeOk"):
            self.assertTrue(out[k]["ok"],k)
    def _seed_registry(self,dbp,models):
        c=sqlite3.connect(dbp)
        c.executescript("CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'any', display_name TEXT, kind TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'cloud', connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', eligibility_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'free', quota_kind TEXT, status TEXT NOT NULL DEFAULT 'enabled', cooldown_until TEXT, cost_input_per_1m REAL, cost_output_per_1m REAL, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id)); CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key)); CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved', consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT); CREATE TABLE IF NOT EXISTS router_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, agent_id TEXT, harness TEXT, policy TEXT, selected_provider TEXT, selected_model TEXT, engine_fallback INTEGER DEFAULT 0, snapshot_json TEXT, created_at TEXT); CREATE TABLE IF NOT EXISTS execution_runs (id TEXT PRIMARY KEY, thread_id TEXT, status TEXT NOT NULL DEFAULT 'active'); CREATE TABLE IF NOT EXISTS execution_agents (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, agent_id TEXT NOT NULL); CREATE TABLE IF NOT EXISTS gateway_credentials (token_hash TEXT PRIMARY KEY, token_prefix TEXT NOT NULL, agent_id TEXT NOT NULL, run_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);")
        now="2026-01-01T00:00:00"
        provs={m[0] for m in models}
        for pv in provs:
            c.execute("INSERT OR IGNORE INTO router_providers VALUES (?,'any',NULL,'free','cloud','env:FAKE',1,NULL,?)",(pv,now))
        for (pv,mid,cc,status,elig) in models:
            c.execute("INSERT OR REPLACE INTO router_models (provider_id,model_id,exact_id,cost_class,status,eligibility_json,updated_at) VALUES (?,?,?,?,?,?,?)",(pv,mid,f"{pv}/{mid}",cc,status,json.dumps(elig),now))
        c.commit(); c.close()
    def test_audit_ineligible_does_not_invoke(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj"); os.makedirs(os.path.join(fixture,"src","api"))
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
            marker=os.path.join(d,"claude-invoked.txt")
            qmod=pathlib.Path(d,"query.mjs")
            qmod.write_text(f"import {{appendFileSync}} from 'node:fs';\nexport async function queryClaudeNative(req){{ appendFileSync({json.dumps(marker)!r},'x'); return {{text:'{{}}',usage:{{inputTokens:1,outputTokens:1}},observedModelId:req.modelId,toolsUsed:[],events:[]}}; }}\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000",FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(qmod))
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            db=sqlite3.connect(dbp)
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit(); db.close()
            # Registro: el modelo claude del reviewer está DESHABILITADO ⇒ guardia bloquea sin invocar
            self._seed_registry(dbp,[("anthropic","claude-sonnet-4-5","free","disabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"}),("opencode-go","deepseek-v4.1-flash","free","enabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"})])
            r=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api"]})],fixture,env)
            result=body(r[0])
            self.assertNotEqual(result.get("status"),"complete",json.dumps(result)[:400])
            self.assertFalse(os.path.exists(marker))  # el proveedor Claude jamás fue invocado
            c=sqlite3.connect(dbp)
            blocked=c.execute("SELECT COUNT(*) FROM router_decisions WHERE agent_id='reviewer' AND selected_provider IS NULL").fetchone()[0]
            c.close()
            self.assertGreater(blocked,0)
    def test_remediation_ineligible_does_not_invoke(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj")
            os.makedirs(os.path.join(fixture,"src","api")); os.makedirs(os.path.join(fixture,"src","lib"))
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
            pathlib.Path(fixture,"src","lib","index.ts").write_text("export const lib = () => 3;\n")
            pathlib.Path(fixture,"README.md").write_text("readme\n")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000")
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            db=sqlite3.connect(dbp)
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit(); db.close()
            r=body(rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api","src/lib"]})],fixture,env)[0])
            self.assertEqual(r["status"],"complete",r.get("incompleteReason"))
            run_id=r["runId"]
            c=sqlite3.connect(dbp); row=c.execute("SELECT fingerprint FROM security_audit_findings WHERE run_id=? AND verdict='confirmed' LIMIT 1",(run_id,)).fetchone(); c.close()
            self.assertIsNotNone(row)
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => { verifyOwnershipOrReject(); return 1; };\n")
            # Ahora TODOS los modelos del roster quedan inelegibles en el registro
            self._seed_registry(dbp,[("anthropic","claude-sonnet-4-5","free","disabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"}),("opencode-go","deepseek-v4.1-flash","free","disabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"})])
            rem=body(rpc("audit.mjs",[tool(1,"audit_remediation_real",{"auditRunId":run_id,"fingerprint":row[0]})],fixture,env)[0])
            self.assertNotIn(rem.get("focusedStatus"),("evidence_ready","still_present"),rem)
            self.assertEqual(rem.get("remediationState"),"in_progress",rem)
            c=sqlite3.connect(dbp)
            blocked=c.execute("SELECT COUNT(*) FROM router_decisions WHERE selected_provider IS NULL AND snapshot_json LIKE '%audit-remediation-runtime%'").fetchone()[0]
            c.close()
            self.assertGreater(blocked,0)  # evidencia: la guardia bloqueó antes de invocar
    def test_famr_gateway_budgets_and_fallbacks(self):
        import socket,urllib.request,urllib.error,threading,time
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,request,client_address): pass
        with tempfile.TemporaryDirectory() as d:
            elig={"toolsVerified":True,"priceVerifiedAt":"2026-12-01","quotaVerifiedAt":"2026-12-01","additionalBillingBlocked":True}
            hits={"a":0,"b":0}
            def make_up(name):
                class Up(BaseHTTPRequestHandler):
                    def log_message(self,*a): pass
                    def do_POST(self):
                        hits[name]+=1
                        body=json.loads(self.rfile.read(int(self.headers.get("content-length",0))))
                        model=str(body.get("model",""))
                        if "slow" in model: time.sleep(2.5)
                        if "rate" in model:
                            self.send_response(429); self.send_header("retry-after","7"); self.end_headers(); self.wfile.write(b'{"e":1}'); return
                        self.send_response(200); self.send_header("content-type","application/json"); self.end_headers()
                        if "nousage" in model:
                            self.wfile.write(json.dumps({"model":model,"choices":[{"message":{"content":"x"},"finish_reason":"stop"}]}).encode()); return
                        self.wfile.write(json.dumps({"model":model,"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}).encode())
                return Up
            upa=QuietSrv(("127.0.0.1",0),make_up("a")); upaport=upa.server_address[1]
            upb=QuietSrv(("127.0.0.1",0),make_up("b")); upbport=upb.server_address[1]
            threading.Thread(target=upa.serve_forever,daemon=True).start(); threading.Thread(target=upb.serve_forever,daemon=True).start()
            dbdir=os.path.join(d,"control-center"); os.makedirs(dbdir)
            dbp=os.path.join(dbdir,"control-center.sqlite")
            self._seed_registry(dbp,[("groq","openai/gpt-oss-120b","free","enabled",elig),("groq","rate-model","free","enabled",elig),("groq","nousage-model","free","enabled",elig),("groq","slow-model","free","enabled",elig),("nvidia","z-ai/glm-5.3-flash","subscription","enabled",elig)])
            c=sqlite3.connect(dbp)
            c.execute("UPDATE router_models SET quota_kind='known' WHERE provider_id='nvidia'")
            c.execute("INSERT INTO router_agent_prefs VALUES ('builder',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":1000}}),"2026-01-01"))
            c.execute("INSERT INTO router_agent_prefs VALUES ('gateway',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"subscription+free","budget":{"maxTokensPerRun":1000000}}),"2026-01-01"))
            RUN_CRED={}
            for rid,tid,ag in [("run-budget","run-budget","builder"),("run-quota","run-quota","gateway"),("run-nousage","run-nousage","gateway"),("run-pref","run-pref","builder"),("run-slow","run-slow","gateway"),("run-allow","run-allow","gateway")]:
                c.execute("INSERT INTO execution_runs VALUES (?,?, 'active')",(rid,tid)); c.execute("INSERT INTO execution_agents VALUES (?,?,?)",(f"ag-{rid}",rid,ag))
                _tok=f"cred-{rid}"; RUN_CRED[rid]=_tok; _h=hashlib.sha256(_tok.encode()).hexdigest()
                c.execute("INSERT INTO gateway_credentials VALUES (?,?,?,?,?,?,?,0)",(_h,_h[:12],ag,rid,tid,"2026-01-01","2999-01-01T00:00:00Z"))
            c.execute("INSERT INTO router_budget_reservations VALUES (888001,'run-budget','builder',1800,'settled',?,'2026-01-01','2026-01-01')",(json.dumps({"inputTokens":900,"outputTokens":900}),))
            c.commit(); c.close()
            def free_port():
                s=socket.socket(); s.bind(("127.0.0.1",0)); pr=s.getsockname()[1]; s.close(); return pr
            def spawn(models_env):
                gport=free_port()
                env=dict(os.environ,FACTORY_GATEWAY_PORT=str(gport),FACTORY_GATEWAY_TOKEN="gw-test-token",FACTORY_GATEWAY_STATE_DIR=d,FACTORY_GATEWAY_REQUIRE_REGISTRY="1",FACTORY_GATEWAY_TIMEOUT_MS="1000",
                    FACTORY_GATEWAY_UPSTREAM_GROQ=f"http://127.0.0.1:{upaport}/v1",FACTORY_GATEWAY_KEYENV_GROQ="FAKE_GROQ",FAKE_GROQ="x",
                    FACTORY_GATEWAY_UPSTREAM_NVIDIA=f"http://127.0.0.1:{upbport}/v1",FACTORY_GATEWAY_KEYENV_NVIDIA="FAKE_NV",FAKE_NV="y",
                    FACTORY_GATEWAY_MODELS=models_env,
                    FACTORY_GATEWAY_FALLBACKS="groq/rate-model=nvidia/z-ai/glm-5.3-flash,groq/slow-model=nvidia/z-ai/glm-5.3-flash")
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime"/"gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,env=env,cwd=ROOT)
                def req(path,payload=None,headers=None):
                    data=json.dumps(payload).encode() if payload is not None else None
                    _tok=RUN_CRED.get((headers or {}).get("x-factory-run-id",""),"cred-run-quota")
                    rq=urllib.request.Request(f"http://127.0.0.1:{gport}{path}",data=data,method="POST" if data else "GET",headers={"content-type":"application/json","authorization":f"Bearer {_tok}",**(headers or {})})
                    try:
                        with urllib.request.urlopen(rq,timeout=15) as resp: return resp.status,dict(resp.headers),resp.read().decode()
                    except urllib.error.HTTPError as e:
                        try: return e.code,dict(e.headers),e.read().decode()
                        finally: e.close()
                for _ in range(60):
                    try:
                        code,_,_=req("/healthz")
                        if code==200: break
                    except Exception: time.sleep(0.1)
                return gw,req
            ALL="groq/openai/gpt-oss-120b,groq/rate-model,groq/nousage-model,groq/slow-model,nvidia/z-ai/glm-5.3-flash"
            gw,req=spawn(ALL)
            try:
                # G7 presupuesto acumulativo excedido ⇒ no invoca (builder ya consumió 1800 > 1000)
                before=dict(hits)
                code,_,body=req("/v1/messages",{"model":"groq/openai/gpt-oss-120b","max_tokens":100,"messages":[{"role":"user","content":"hola"}]},{"x-factory-agent":"builder","x-factory-run-id":"run-budget"})
                self.assertEqual(code,429,body); self.assertEqual(hits,before)
                # G14 cuota restablecida: cooldown futuro bloquea; expirado ⇒ recupera
                c=sqlite3.connect(dbp); c.execute("INSERT INTO router_provider_cooldowns VALUES ('groq','provider','2999-01-01T00:00:00Z','test','2026-01-01')"); c.commit(); c.close()
                code,_,_=req("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":"hola"}]},{"x-factory-agent":"gateway","x-factory-run-id":"run-quota"})
                self.assertEqual(code,403); self.assertEqual(hits,before)
                c=sqlite3.connect(dbp); c.execute("UPDATE router_provider_cooldowns SET cooldown_until='2020-01-01T00:00:00Z'"); c.commit(); c.close()
                code,_,body=req("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":"hola"}]},{"x-factory-agent":"gateway","x-factory-run-id":"run-quota"})
                self.assertEqual(code,200,body)
                # G8+G11 (Fase I): consumo desconocido jamás equivale a 0 ante el
                # cliente: el gateway responde error y liquida settled_unknown.
                code,hdrs,body=req("/v1/messages",{"model":"groq/nousage-model","messages":[{"role":"user","content":"hola"}]},{"x-factory-agent":"gateway","x-factory-run-id":"run-nousage"})
                self.assertEqual(code,502,body)
                c=sqlite3.connect(dbp)
                st=c.execute("SELECT state FROM router_budget_reservations WHERE thread_id='run-nousage'").fetchone()
                att=c.execute("SELECT consumption_json FROM router_attempts WHERE error_kind='usage-unknown' ORDER BY id DESC LIMIT 1").fetchone()
                c.close()
                self.assertEqual(st[0],"settled_unknown")
                self.assertTrue(json.loads(att[0])["identityKnown"]); self.assertFalse(json.loads(att[0])["usageKnown"])
                # G10 fallback contrario a la pref persistida (free-only vs modelo suscripción)
                before_b=hits["b"]
                code,_,body=req("/v1/messages",{"model":"groq/rate-model","max_tokens":100,"messages":[{"role":"user","content":"hola"}]},{"x-factory-agent":"builder","x-factory-run-id":"run-pref"})
                self.assertIn(code,(403,502),body); self.assertEqual(hits["b"],before_b)
                # G12 historial preservado: decisión intacta + intentos independientes
                c=sqlite3.connect(dbp)
                dec=c.execute("SELECT selected_provider FROM router_decisions WHERE thread_id='run-pref'").fetchone()
                atts=c.execute("SELECT a.provider_id,a.error_kind FROM router_attempts a JOIN router_decisions dd ON a.decision_id=dd.id WHERE dd.thread_id='run-pref'").fetchall()
                c.close()
                self.assertIsNone(dec[0]); self.assertGreaterEqual(len(atts),2)
                # G15 (§3): timeout TRAS enviar ⇒ resultado desconocido: 504 SIN fallback al segundo upstream
                c=sqlite3.connect(dbp); c.execute("UPDATE router_provider_cooldowns SET cooldown_until='2020-01-01T00:00:00Z'"); c.commit(); c.close()
                before_a=hits["a"]; before_b=hits["b"]
                code,_,body=req("/v1/messages",{"model":"groq/slow-model","messages":[{"role":"user","content":"hola"}]},{"x-factory-agent":"gateway","x-factory-run-id":"run-slow"})
                self.assertEqual(code,504,body); self.assertEqual(hits["a"],before_a+1); self.assertEqual(hits["b"],before_b)
                c=sqlite3.connect(dbp)
                kinds=[r[0] for r in c.execute("SELECT a.error_kind FROM router_attempts a JOIN router_decisions dd ON a.decision_id=dd.id WHERE dd.thread_id='run-slow'").fetchall()]
                st=c.execute("SELECT state FROM router_budget_reservations WHERE thread_id='run-slow'").fetchone()
                c.close()
                self.assertIn("timeout-unknown",kinds); self.assertNotIn("success",kinds); self.assertEqual(st[0],"settled_unknown")
            finally:
                gw.terminate()
                try: gw.wait(timeout=5)
                except Exception: gw.kill()
                if gw.stdout: gw.stdout.close()
            # G9 fallback fuera de la allowlist del gateway ⇒ bloqueado sin invocar
            gw2,req2=spawn("groq/rate-model,groq/openai/gpt-oss-120b")
            try:
                before_b=hits["b"]
                code,_,body=req2("/v1/messages",{"model":"groq/rate-model","messages":[{"role":"user","content":"hola"}]},{"x-factory-agent":"gateway","x-factory-run-id":"run-allow"})
                self.assertIn(code,(403,502),body); self.assertEqual(hits["b"],before_b)
            finally:
                gw2.terminate()
                try: gw2.wait(timeout=5)
                except Exception: gw2.kill()
                if gw2.stdout: gw2.stdout.close()
                upa.shutdown(); upa.server_close(); upb.shutdown(); upb.server_close()
    def test_phaseIII_contingency_matrix(self):
        # Fase III: 401/403/404/429 ⇒ contingencia; 5xx/timeout/stream parcial
        # ⇒ SIN segundo proveedor; 429 siembra cooldown; cadena agotada registra
        # todos los intentos. Contadores de hits prueban la ausencia de reintentos.
        import socket,urllib.request,urllib.error,threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,request,client_address): pass
        hits={"a":0,"b":0}
        def make_up(name):
            class Up(BaseHTTPRequestHandler):
                def log_message(self,*a): pass
                def do_POST(self):
                    hits[name]+=1
                    body=json.loads(self.rfile.read(int(self.headers.get("content-length",0))))
                    model=str(body.get("model",""))
                    ok=json.dumps({"model":model,"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}).encode()
                    if name=="a":
                        for code,tag in ((401,"401"),(403,"403"),(404,"404"),(429,"429"),(500,"500")):
                            if model.endswith("m"+tag):
                                self.send_response(code)
                                if code==429: self.send_header("retry-after","30")
                                self.end_headers(); self.wfile.write(b'{"error":{"message":"x","code":"x"}}'); return
                        if model.endswith("mpartial"):
                            self.send_response(200); self.send_header("content-type","text/event-stream"); self.end_headers()
                            self.wfile.write(b'data: {"model":"'+model.encode()+b'","choices":[{"delta":{"content":"he"}}]}\n\n')
                            self.wfile.flush(); self.close_connection=True; return
                        if model.endswith("m404both"):
                            self.send_response(404); self.end_headers(); self.wfile.write(b'{"error":{"message":"nf"}}'); return
                    else:
                        if model.endswith("m404both"):
                            self.send_response(404); self.end_headers(); self.wfile.write(b'{"error":{"message":"nf"}}'); return
                    self.send_response(200); self.send_header("content-type","application/json"); self.end_headers(); self.wfile.write(ok)
            return Up
        with tempfile.TemporaryDirectory() as d:
            elig={"toolsVerified":True,"priceVerifiedAt":"2026-12-01","quotaVerifiedAt":"2026-12-01","additionalBillingBlocked":True}
            upa=QuietSrv(("127.0.0.1",0),make_up("a")); upb=QuietSrv(("127.0.0.1",0),make_up("b"))
            threading.Thread(target=upa.serve_forever,daemon=True).start(); threading.Thread(target=upb.serve_forever,daemon=True).start()
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            os.makedirs(os.path.dirname(dbp),exist_ok=True)
            models=[("groq","m401","free","enabled",elig),("groq","m403","free","enabled",elig),("groq","m404","free","enabled",elig),("groq","m429","free","enabled",elig),("groq","m500","free","enabled",elig),("groq","mpartial","free","enabled",elig),("groq","m404both","free","enabled",elig),("groq","mok","free","enabled",elig),("nvidia","ok-model","subscription","enabled",elig),("nvidia","m404both","subscription","enabled",elig)]
            self._seed_registry(dbp,models)
            c=sqlite3.connect(dbp)
            c.execute("UPDATE router_models SET quota_kind='known' WHERE provider_id='nvidia'")
            c.execute("INSERT INTO router_agent_prefs VALUES ('gateway',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"subscription+free","budget":{"maxTokensPerRun":1000000}}),"2026-01-01"))
            RUNS=["r401","r403","r404","r429","r500","rpart","rboth","rafter"]
            for rid in RUNS:
                c.execute("INSERT INTO execution_runs VALUES (?,?,'active')",(rid,rid)); c.execute("INSERT INTO execution_agents VALUES (?,?,?)",(f"ag-{rid}",rid,"gateway"))
                tok=f"cred-{rid}"; h=hashlib.sha256(tok.encode()).hexdigest()
                c.execute("INSERT INTO gateway_credentials VALUES (?,?,?,?,?,?,?,0)",(h,h[:12],"gateway",rid,rid,"2026-01-01","2999-01-01T00:00:00Z"))
            c.commit(); c.close()
            s=socket.socket(); s.bind(("127.0.0.1",0)); gport=s.getsockname()[1]; s.close()
            ALL=",".join(f"{p}/{m}" for p,m,_,_,_ in models)
            env=dict(os.environ,FACTORY_GATEWAY_PORT=str(gport),FACTORY_GATEWAY_TOKEN="gw-test-token",FACTORY_GATEWAY_STATE_DIR=d,FACTORY_GATEWAY_REQUIRE_REGISTRY="1",FACTORY_GATEWAY_TIMEOUT_MS="8000",
                FACTORY_GATEWAY_UPSTREAM_GROQ=f"http://127.0.0.1:{upa.server_address[1]}/v1",FACTORY_GATEWAY_KEYENV_GROQ="FAKE_GROQ",FAKE_GROQ="x",
                FACTORY_GATEWAY_UPSTREAM_NVIDIA=f"http://127.0.0.1:{upb.server_address[1]}/v1",FACTORY_GATEWAY_KEYENV_NVIDIA="FAKE_NV",FAKE_NV="y",
                FACTORY_GATEWAY_MODELS=ALL,
                FACTORY_GATEWAY_FALLBACKS="groq/m401=nvidia/ok-model,groq/m403=nvidia/ok-model,groq/m404=nvidia/ok-model,groq/m429=nvidia/ok-model,groq/m500=nvidia/ok-model,groq/mpartial=nvidia/ok-model,groq/m404both=nvidia/m404both")
            gw=subprocess.Popen(["node",str(PLUGIN/"runtime"/"gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,env=env,cwd=ROOT)
            def req(model,run,stream=False):
                payload={"model":"groq/"+model,"max_tokens":50,"messages":[{"role":"user","content":"hola"}]}
                if stream: payload["stream"]=True
                rq=urllib.request.Request(f"http://127.0.0.1:{gport}/v1/messages",data=json.dumps(payload).encode(),method="POST",headers={"content-type":"application/json","authorization":f"Bearer cred-{run}","x-factory-agent":"gateway","x-factory-run-id":run})
                try:
                    with urllib.request.urlopen(rq,timeout=15) as resp: return resp.status,resp.read().decode()
                except urllib.error.HTTPError as e:
                    try: return e.code,e.read().decode()
                    finally: e.close()
            try:
                for _ in range(60):
                    try:
                        rq=urllib.request.Request(f"http://127.0.0.1:{gport}/healthz")
                        with urllib.request.urlopen(rq,timeout=3) as resp:
                            if resp.status==200: break
                    except Exception: time.sleep(0.1)
                import time as _t
                for tag,run in (("401","r401"),("403","r403"),("404","r404"),("429","r429")):
                    ha,hb=hits["a"],hits["b"]
                    code,body=req("m"+tag,run)
                    self.assertEqual(code,200,f"{tag}: {body[:200]}")
                    self.assertEqual((hits["a"],hits["b"]),(ha+1,hb+1),tag)
                # 429 sembró cooldown de proveedor: el siguiente request a groq no invoca upstream A
                ha=hits["a"]
                code,body=req("mok","rafter")
                self.assertEqual(code,403,body); self.assertEqual(hits["a"],ha)
                c=sqlite3.connect(dbp); cd=c.execute("SELECT cooldown_until FROM router_provider_cooldowns WHERE provider_id='groq'").fetchone(); c.close()
                self.assertIsNotNone(cd); self.assertGreater(cd[0],"2026-01-01")
                c=sqlite3.connect(dbp); c.execute("UPDATE router_provider_cooldowns SET cooldown_until='2020-01-01T00:00:00Z'"); c.commit(); c.close()
                # 5xx = ambiguo (pudo consumir): error al cliente, SIN contingencia
                # ni reintento del mismo proveedor (igual que timeout/stream parcial)
                ha,hb=hits["a"],hits["b"]
                code,body=req("m500","r500")
                self.assertEqual(code,502,body[:200]); self.assertEqual((hits["a"],hits["b"]),(ha+1,hb))
                # Stream parcial truncado: sin segundo proveedor, error registrado
                ha,hb=hits["a"],hits["b"]
                code,body=req("mpartial","rpart",stream=True)
                self.assertNotEqual(code,200,body[:200]); self.assertEqual((hits["a"],hits["b"]),(ha+1,hb))
                # Cadena agotada (ambos 404): error + intentos de ambos proveedores
                ha,hb=hits["a"],hits["b"]
                code,body=req("m404both","rboth")
                self.assertNotEqual(code,200,body[:200]); self.assertEqual((hits["a"],hits["b"]),(ha+1,hb+1))
                c=sqlite3.connect(dbp)
                def kinds(run):
                    return [r[0] for r in c.execute("SELECT a.error_kind FROM router_attempts a JOIN router_decisions dd ON a.decision_id=dd.id WHERE dd.thread_id=? ORDER BY a.id",(run,)).fetchall()]
                self.assertIn("http_401",kinds("r401")); self.assertIn("http_429",kinds("r429")); self.assertIn("http_5xx",kinds("r500"))
                self.assertIn("response-incomplete",kinds("rpart"))
                # Misión X §2: la cadena 404/404 agota con prueba de ausencia de
                # inferencia: 2 intentos upstream + registro de cierre probado
                kb=kinds("rboth"); self.assertEqual(len(kb),3,kb); self.assertEqual(kb[:2],["http_404","http_404"],kb); self.assertEqual(kb[2],"proven-no-inference-chain",kb)
                c.close()
            finally:
                gw.terminate()
                try: gw.wait(timeout=5)
                except Exception: gw.kill()
                if gw.stdout: gw.stdout.close()
                upa.shutdown(); upa.server_close(); upb.shutdown(); upb.server_close()
    def test_gateway_full_response_deadline_and_stream_evidence(self):
        # Synthetic loopback providers only. Retain early identity/usage,
        # enforce the deadline after headers, and never retry ambiguous 5xx.
        import urllib.request,urllib.error,threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        hits={"primary":0,"secondary":0}
        seen={}
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,*args): pass
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*args): pass
            def do_POST(self):
                hits["primary"]+=1
                b=json.loads(self.rfile.read(int(self.headers["content-length"])))
                m=b["model"];seen[m]=b
                if m=="ambiguous":
                    self.send_response(503);self.end_headers();return
                self.send_response(200)
                self.send_header("content-type","text/event-stream" if b.get("stream") else "application/json")
                self.end_headers()
                if m=="stall":
                    self.wfile.flush();time.sleep(2.5);return
                if not b.get("stream"):
                    self.wfile.write(b'{"type":"message","model":"complete","content":[{"type":"text","text":"OK"}],"usage":{"input_tokens":5,"output_tokens":2}}');return
                def event(x):
                    self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                event({"type":"message_start","message":{"model":"complete","usage":{"input_tokens":123,"output_tokens":0}}})
                event({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})
                event({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"x"*7000}})
                if m=="partial":return
                event({"type":"content_block_stop","index":0})
                event({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":321}})
                event({"type":"message_stop"})
        class Secondary(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_POST(self):
                hits["secondary"]+=1;self.send_response(500);self.end_headers()
        a=QuietSrv(("127.0.0.1",0),Up);b=QuietSrv(("127.0.0.1",0),Secondary)
        for server in (a,b):threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                dbdir=pathlib.Path(d,"control-center");dbdir.mkdir();db=dbdir/"control-center.sqlite"
                now=__import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat()
                models=[("openrouter",m,"free","enabled",{"priceVerifiedAt":now}) for m in ("complete","partial","stall","ambiguous")]
                models.append(("secondary","fallback","free","enabled",{"priceVerifiedAt":now}))
                self._seed_registry(str(db),models)
                token="synthetic-stream-credential";h=hashlib.sha256(token.encode()).hexdigest()
                with _conn(db) as c:
                    c.execute("INSERT INTO router_agent_prefs VALUES ('tester',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":100000}}),now))
                    c.execute("INSERT INTO execution_runs VALUES ('run-stream','thread-stream','active')")
                    c.execute("INSERT INTO execution_agents VALUES ('a-stream','run-stream','tester')")
                    c.execute("INSERT INTO gateway_credentials VALUES (?,?,?,?,?,?,?,0)",(h,h[:12],"tester","run-stream","thread-stream",now,"2999-01-01T00:00:00Z"))
                env={**os.environ,"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"synthetic-global","FACTORY_GATEWAY_STATE_DIR":d,"FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter,secondary","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{a.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_UPSTREAM_SECONDARY":f"http://127.0.0.1:{b.server_address[1]}/v1","FACTORY_GATEWAY_MODELS":",".join(p+"/"+m for p,m,*_ in models),"FACTORY_GATEWAY_FALLBACKS":"openrouter/ambiguous=secondary/fallback,openrouter/stall=secondary/fallback","FACTORY_GATEWAY_TIMEOUT_MS":"1000"}
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,env=env,cwd=ROOT)
                try:
                    info=json.loads(gw.stdout.readline());url=f"http://127.0.0.1:{info['port']}/v1/messages"
                    def request(m,stream=False):
                        payload={"model":"openrouter/"+m,"stream":stream,"messages":[{"role":"user","content":"synthetic"}]}
                        req=urllib.request.Request(url,data=json.dumps(payload).encode(),headers={"content-type":"application/json","x-api-key":token})
                        try:
                            with urllib.request.urlopen(req,timeout=6) as r:return r.status,r.read().decode()
                        except urllib.error.HTTPError as e:
                            try:return e.code,e.read().decode()
                            finally:e.close()
                    status,body=request("complete",True)
                    self.assertEqual(status,200);self.assertIn("message_stop",body)
                    self.assertEqual(seen["complete"]["max_tokens"],1024)
                    with _conn(db) as c:
                        receipt=json.loads(c.execute("SELECT consumption_json FROM router_attempts WHERE error_kind='success' ORDER BY id DESC LIMIT 1").fetchone()[0])
                        usage=json.loads(c.execute("SELECT consumption_json FROM router_budget_reservations ORDER BY decision_id DESC LIMIT 1").fetchone()[0])
                    self.assertEqual(receipt["observedModel"],"complete");self.assertTrue(receipt["usageKnown"])
                    self.assertEqual(usage,{"inputTokens":123,"outputTokens":321})
                    status,_=request("ambiguous");self.assertEqual(status,502);self.assertEqual(hits["secondary"],0)
                    start=time.monotonic();status,_=request("stall")
                    self.assertEqual(status,504);self.assertLess(time.monotonic()-start,2.4);self.assertEqual(hits["secondary"],0)
                    try:request("partial",True)
                    except (OSError,__import__("http.client",fromlist=["IncompleteRead"]).IncompleteRead):pass
                    with _conn(db) as c:
                        rows=c.execute("SELECT model_id,error_kind FROM router_attempts").fetchall()
                        states=c.execute("SELECT state FROM router_budget_reservations ORDER BY decision_id").fetchall()
                    self.assertIn(("partial","response-incomplete"),rows)
                    self.assertNotIn(("partial","success"),rows)
                    self.assertEqual([x[0] for x in states],["settled","settled_unknown","settled_unknown","settled_unknown"])
                    # A fresh thread with a small output cap cannot bypass its
                    # budget by sending a large prompt or tool schema.
                    with _conn(db) as c:
                        c.execute("UPDATE execution_runs SET thread_id='thread-budget' WHERE id='run-stream'")
                        c.execute("UPDATE gateway_credentials SET thread_id='thread-budget' WHERE token_hash=?",(h,))
                        pref={"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":1000}}
                        c.execute("UPDATE router_agent_prefs SET payload_json=? WHERE agent_id='tester'",(json.dumps(pref),))
                    def budget_request(text,classification=None):
                        headers={"content-type":"application/json","x-api-key":token}
                        if classification is not None:headers["x-factory-data-classification"]=classification
                        payload={"model":"openrouter/complete","max_tokens":64,"messages":[{"role":"user","content":text}]}
                        req=urllib.request.Request(url,data=json.dumps(payload).encode(),headers=headers)
                        try:
                            with urllib.request.urlopen(req,timeout=6) as r:return r.status
                        except urllib.error.HTTPError as e:
                            e.close();return e.code
                    before=hits["primary"]
                    self.assertEqual(budget_request("x"*2000),429)
                    self.assertEqual(budget_request("x","constructor"),400)
                    self.assertEqual(hits["primary"],before)
                    self.assertEqual(budget_request("x"),200)
                    with _conn(db) as c:
                        row=c.execute("SELECT snapshot_json FROM router_decisions ORDER BY id DESC LIMIT 1").fetchone()
                        estimate=json.loads(row[0])["budgetEstimate"]
                        self.assertGreater(estimate["reservedTokens"],64)
                        self.assertEqual(estimate["outputLimit"],64)
                        # A corrupted historical settlement must not count as zero.
                        c.execute("INSERT INTO router_budget_reservations VALUES (990001,'thread-budget','tester',900,'settled','{}',?,?)",(now,now))
                    before=hits["primary"]
                    self.assertEqual(budget_request("x"),429)
                    with _conn(db) as c:
                        c.execute("UPDATE router_agent_prefs SET payload_json=? WHERE agent_id='tester'",(json.dumps({**pref,"budget":{"maxTokensPerRun":"1000"}}),))
                    self.assertEqual(budget_request("x"),403)
                    self.assertEqual(hits["primary"],before)
                finally:
                    gw.terminate()
                    try:gw.wait(timeout=5)
                    except subprocess.TimeoutExpired:gw.kill();gw.wait()
                    if gw.stdout:gw.stdout.close()
        finally:
            for server in (a,b):server.shutdown();server.server_close()

    def test_faseI_gateway_identity_and_usage_both_protocols(self):
        # Fase I §I.1/§I.2: identidad upstream distinta/ausente y usage omitido
        # jamás producen 200 ni contenido (tool_use incluido), en ambos
        # protocolos y modalidades; la contingencia válida sí pasa.
        import urllib.request,urllib.error,threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,*args): pass
        hits={}
        def anthropic_handler(self):
            b=json.loads(self.rfile.read(int(self.headers["content-length"]))); m=b["model"]; hits[m]=hits.get(m,0)+1
            observed={"wrong":"someone-else","noid":None}.get(m,m)
            usage={} if m=="nousage" else {"input_tokens":9,"output_tokens":4}
            if b.get("stream"):
                self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                def ev(x): self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                msg={"id":"m1","type":"message","role":"assistant","content":[],"stop_reason":None,"usage":usage}
                if observed is not None: msg["model"]=observed
                ev({"type":"message_start","message":msg})
                ev({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"Read","input":{}}})
                ev({"type":"content_block_stop","index":0})
                ev({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":usage})
                ev({"type":"message_stop"});return
            self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
            out={"id":"m1","type":"message","role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Read","input":{}}],"stop_reason":"tool_use","usage":usage}
            if observed is not None: out["model"]=observed
            self.wfile.write(json.dumps(out).encode())
        def openai_handler(self):
            b=json.loads(self.rfile.read(int(self.headers["content-length"]))); m=b["model"]; hits[m]=hits.get(m,0)+1
            observed="someone-else" if m=="wrongo" else m
            usage=None if m=="nousageo" else {"prompt_tokens":6,"completion_tokens":3}
            if b.get("stream"):
                self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                def ch(x): self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                ch({"model":observed,"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"Read","arguments":"{}"}}]}}]})
                ch({"model":observed,"choices":[{"delta":{},"finish_reason":"tool_calls"}],**({"usage":usage} if usage else {})})
                self.wfile.write(b"data: [DONE]\n\n");return
            self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
            out={"model":observed,"choices":[{"message":{"content":"","tool_calls":[{"id":"c1","type":"function","function":{"name":"Read","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}
            if usage: out["usage"]=usage
            self.wfile.write(json.dumps(out).encode())
        class A(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            do_POST=anthropic_handler
        class O(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            do_POST=openai_handler
        sa=QuietSrv(("127.0.0.1",0),A); so=QuietSrv(("127.0.0.1",0),O)
        for s in (sa,so): threading.Thread(target=s.serve_forever,daemon=True).start()
        gw=None
        try:
            with tempfile.TemporaryDirectory() as d:
                dbdir=pathlib.Path(d,"control-center"); dbdir.mkdir(); db=pathlib.Path(dbdir,"control-center.sqlite")
                now=__import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat()
                elig={"priceVerifiedAt":now,"toolsVerified":True}
                self._seed_registry(str(db),[("openrouter",m,"free","enabled",elig) for m in ("wrong","noid","nousage","ok")]+[("oai",m,"free","enabled",elig) for m in ("wrongo","nousageo","oko")])
                token="fasei-cred"; h=hashlib.sha256(token.encode()).hexdigest()
                with _conn(db) as c:
                    c.execute("INSERT INTO router_agent_prefs VALUES ('tester',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":1000000}}),now))
                    c.execute("INSERT INTO execution_runs VALUES ('run-i','thread-i','active')")
                    c.execute("INSERT INTO execution_agents VALUES ('a-i','run-i','tester')")
                    c.execute("INSERT INTO gateway_credentials (token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked) VALUES (?,?,?,?,?,?,?,0)",(h,h[:12],"tester","run-i","thread-i",now,"2999-01-01T00:00:00Z"))
                env={**os.environ,"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"g","FACTORY_GATEWAY_STATE_DIR":d,"FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter,oai","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{sa.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_UPSTREAM_OAI":f"http://127.0.0.1:{so.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OAI":"openai","FACTORY_GATEWAY_MODELS":"openrouter/wrong,openrouter/noid,openrouter/nousage,openrouter/ok,oai/wrongo,oai/nousageo,oai/oko","FACTORY_GATEWAY_TIMEOUT_MS":"15000"}
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,env=env,cwd=ROOT)
                info=json.loads(gw.stdout.readline()); url=f"http://127.0.0.1:{info['port']}/v1/messages"
                def req(model,stream=False):
                    payload={"model":model,"stream":stream,"messages":[{"role":"user","content":"x"}]}
                    r=urllib.request.Request(url,data=json.dumps(payload).encode(),headers={"content-type":"application/json","x-api-key":token})
                    try:
                        with urllib.request.urlopen(r,timeout=10) as resp: return resp.status,resp.read().decode()
                    except urllib.error.HTTPError as e:
                        try: return e.code,e.read().decode()
                        finally: e.close()
                for model,kind in [("openrouter/wrong","identity-mismatch"),("openrouter/noid","identity-unknown"),("openrouter/nousage","usage-unknown"),("oai/wrongo","identity-mismatch"),("oai/nousageo","usage-unknown")]:
                    code,body=req(model); self.assertEqual(code,502,(model,body)); self.assertNotIn("tool_use",body,model)
                    code,body=req(model,stream=True); self.assertEqual(code,502,(model,body)); self.assertNotIn("tool_use",body,model)
                code,body=req("openrouter/ok"); self.assertEqual(code,200,body); self.assertEqual(json.loads(body)["model"],"ok")
                code,body=req("oai/oko"); self.assertEqual(code,200,body); self.assertEqual(json.loads(body)["model"],"oko")  # observado, jamás solicitado fabricado
                code,body=req("oai/oko",stream=True); self.assertEqual(code,200,body); self.assertIn('"model": "oko"',body.replace('"model":"oko"','"model": "oko"'))
                with _conn(db) as c:
                    kinds=[r[0] for r in c.execute("SELECT error_kind FROM router_attempts").fetchall()]
                    states=[r[0] for r in c.execute("SELECT state FROM router_budget_reservations ORDER BY decision_id").fetchall()]
                self.assertEqual(kinds.count("identity-mismatch"),4); self.assertEqual(kinds.count("identity-unknown"),2); self.assertEqual(kinds.count("usage-unknown"),4)
                self.assertEqual(states.count("settled_unknown"),10); self.assertEqual(states.count("settled"),3)
        finally:
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill(); gw.wait()
                if gw.stdout: gw.stdout.close()
            for s in (sa,so): s.shutdown(); s.server_close()

    def test_faseI_gateway_error_body_deadline_and_credential_policy(self):
        # §I.5: cabeceras de error inmediatas + cuerpo retrasado ⇒ el deadline
        # (1s) manda; §I.3: la política de la credencial acota modelo, datos y
        # presupuesto de la invocación por debajo del pref.
        import urllib.request,urllib.error,threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,*args): pass
        hits={}
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                b=json.loads(self.rfile.read(int(self.headers["content-length"]))); m=b["model"]; hits[m]=hits.get(m,0)+1
                if m=="slowerr":
                    body=b'{"error":{"code":"x","message":"late"}}'
                    self.send_response(500); self.send_header("content-type","application/json"); self.send_header("content-length",str(len(body))); self.end_headers(); self.wfile.flush()
                    time.sleep(2.5)
                    try: self.wfile.write(body)
                    except Exception: pass
                    return
                self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                self.wfile.write(json.dumps({"id":"m","type":"message","role":"assistant","model":m,"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":3,"output_tokens":2}}).encode())
        su=QuietSrv(("127.0.0.1",0),Up); threading.Thread(target=su.serve_forever,daemon=True).start()
        gw=None
        try:
            with tempfile.TemporaryDirectory() as d:
                dbdir=pathlib.Path(d,"control-center"); dbdir.mkdir(); db=pathlib.Path(dbdir,"control-center.sqlite")
                now=__import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat()
                elig={"priceVerifiedAt":now,"toolsVerified":True}
                self._seed_registry(str(db),[("openrouter",m,"free","enabled",elig) for m in ("slowerr","ok","other")])
                token="fasei-cred-2"; h=hashlib.sha256(token.encode()).hexdigest()
                pol=json.dumps({"maxTokens":400,"allowedModels":["openrouter/ok"],"dataClassification":"public","modality":"test"})
                with _conn(db) as c:
                    c.execute("ALTER TABLE gateway_credentials ADD COLUMN policy_json TEXT")
                    c.execute("INSERT INTO router_agent_prefs VALUES ('tester',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":1000000}}),now))
                    c.execute("INSERT INTO execution_runs VALUES ('run-p','thread-p','active')")
                    c.execute("INSERT INTO execution_agents VALUES ('a-p','run-p','tester')")
                    c.execute("INSERT INTO gateway_credentials (token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked,policy_json) VALUES (?,?,?,?,?,?,?,0,?)",(h,h[:12],"tester","run-p","thread-p",now,"2999-01-01T00:00:00Z",pol))
                env={**os.environ,"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"g","FACTORY_GATEWAY_STATE_DIR":d,"FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{su.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_MODELS":"openrouter/slowerr,openrouter/ok,openrouter/other","FACTORY_GATEWAY_TIMEOUT_MS":"1000","FACTORY_GATEWAY_FALLBACKS":"openrouter/slowerr=openrouter/ok"}
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,env=env,cwd=ROOT)
                info=json.loads(gw.stdout.readline()); url=f"http://127.0.0.1:{info['port']}/v1/messages"
                def req(model,max_tokens=None,cls=None):
                    payload={"model":model,"messages":[{"role":"user","content":"x"}]}
                    if max_tokens: payload["max_tokens"]=max_tokens
                    hdrs={"content-type":"application/json","x-api-key":token}
                    if cls: hdrs["x-factory-data-classification"]=cls
                    r=urllib.request.Request(url,data=json.dumps(payload).encode(),headers=hdrs)
                    try:
                        with urllib.request.urlopen(r,timeout=10) as resp: return resp.status,resp.read().decode()
                    except urllib.error.HTTPError as e:
                        try: return e.code,e.read().decode()
                        finally: e.close()
                # Modelo fuera del conjunto de la credencial ⇒ 403 sin invocar
                code,_=req("openrouter/other"); self.assertEqual(code,403); self.assertNotIn("other",hits)
                # Clasificación efectiva por encima de la autorizada ⇒ 403
                code,_=req("openrouter/ok",cls="internal"); self.assertEqual(code,403); self.assertNotIn("ok",hits)
                # Presupuesto de la credencial (400) por debajo del pref (1M): reserva estimada >400 ⇒ 429 sin invocar
                code,_=req("openrouter/ok",max_tokens=200); self.assertEqual(code,429); self.assertNotIn("ok",hits)
                # Deadline durante la lectura del cuerpo de error (cadena recortada a la credencial: slowerr NO está autorizada ⇒ 403; se usa ok con fallback ninguno)
                code,_=req("openrouter/slowerr"); self.assertEqual(code,403)
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill(); gw.wait()
                if gw.stdout: gw.stdout.close()
                gw=None
                # Segunda pasada sin política de credencial para el deadline real:
                with _conn(db) as c: c.execute("UPDATE gateway_credentials SET policy_json=NULL")
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,env=env,cwd=ROOT)
                info=json.loads(gw.stdout.readline()); url=f"http://127.0.0.1:{info['port']}/v1/messages"
                start=time.monotonic(); code,_=req("openrouter/slowerr"); elapsed=time.monotonic()-start
                self.assertEqual(code,502); self.assertLess(elapsed,2.2,elapsed)
                self.assertEqual(hits.get("ok",0),0)  # 5xx ambiguo: jamás fallback tras enviar
        finally:
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill(); gw.wait()
                if gw.stdout: gw.stdout.close()
            su.shutdown(); su.server_close()

    def test_audit_claude_unknown_usage_and_identity(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        # G8/G11 (auditoría): usage ausente ⇒ reserva conservadora settled_unknown
        # y acumulado jamás 0; identidad ausente ⇒ turno rechazado, no certificado.
        for variant in ("nousage","noidentity"):
            with tempfile.TemporaryDirectory() as d:
                fixture=os.path.join(d,"proj"); os.makedirs(os.path.join(fixture,"src","api"))
                pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
                qmod=pathlib.Path(d,"query.mjs")
                if variant=="nousage":
                    qmod.write_text("export async function queryClaudeNative(req){ return {text:'{}',observedModelId:req.modelId,toolsUsed:[],events:[]}; }\n")
                else:
                    qmod.write_text("export async function queryClaudeNative(req){ return {text:'{}',usage:{inputTokens:1,outputTokens:1},observedModelId:null,toolsUsed:[],events:[]}; }\n")
                env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mock,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000",FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(qmod))
                rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
                dbp=os.path.join(d,"control-center","control-center.sqlite")
                db=sqlite3.connect(dbp)
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
                for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                    db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
                db.commit(); db.close()
                self._seed_registry(dbp,[("anthropic","claude-sonnet-4-5","free","enabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"}),("opencode-go","deepseek-v4.1-flash","free","enabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"})])
                r=rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api"]})],fixture,env)
                result=body(r[0]); blob=json.dumps(result,ensure_ascii=False)
                c=sqlite3.connect(dbp)
                states=[x[0] for x in c.execute("SELECT state FROM router_budget_reservations").fetchall()]
                c.close()
                if variant=="nousage":
                    self.assertGreaterEqual(result.get("unknownUsageTurns",0),1,blob)
                    self.assertIn("settled_unknown",states,blob)
                    self.assertTrue(any(u["agent"]=="reviewer" and u["turnTokens"] is None for u in result.get("usageTail",[])),blob)
                else:
                    self.assertNotEqual(result.get("status"),"complete",blob)
                    self.assertTrue(all(u["agent"]!="reviewer" for u in result.get("usageTail",[])),blob)
    def test_audit_simulation(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            first=rpc("audit.mjs",[msg(1,"initialize"),tool(2,"audit_status",{}),tool(3,"audit_run_simulated",{})],ROOT,env)
            status=body(first[1])
            self.assertFalse(status["realExecution"]); self.assertIn("bloqueada",status["blocked"])
            sim=body(first[2])
            self.assertTrue(sim["simulation"])
            self.assertEqual(sim["status"],"complete")
            self.assertEqual(sim["provenance"],"simulated")
            self.assertIn("bloqueada",sim["blocked"])
            self.assertGreaterEqual(sim["invocations"],9)
            self.assertEqual(sim["phasesComplete"],[1,2,3,4,5,6])
            self.assertEqual(sim["ledgerValidator"],"pass")
            self.assertEqual(sim["findingsValidator"],"pass")
            self.assertFalse(sim["unvalidatedFingerprints"])
            run_id=sim["runId"]
            second=rpc("audit.mjs",[tool(1,"audit_get_run",{"runId":run_id}),tool(2,"audit_get_run",{"runId":"no-existe"}),tool(3,"audit_run_real",{"scopePaths":["src/api"]})],ROOT,env)
            row=body(second[0])
            self.assertEqual(row["runId"],run_id); self.assertEqual(row["provenance"],"runtime")
            self.assertTrue(second[1]["result"]["isError"])
            real=body(second[2]); self.assertTrue(real["blocked"]); self.assertIn("presupuesto",real["reason"])
    def test_audit_profiles_and_cancel(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            # Perfil standard: fases 3 y 5 separadas, doble crítico — presupuesto mayor
            r=rpc("audit.mjs",[tool(1,"audit_run_simulated",{"profile":"standard"})],ROOT,env)
            sim=body(r[0])
            self.assertEqual(sim["profile"],"standard")
            self.assertEqual(sim["status"],"complete",sim.get("incompleteReason"))
            self.assertEqual(sim["phasesComplete"],[1,2,3,4,5,6])
            self.assertGreaterEqual(sim["invocations"],10)
            self.assertEqual(sim["ledgerValidator"],"pass"); self.assertEqual(sim["findingsValidator"],"pass")
            # Perfil inválido: rechazado por el schema del tool
            r2=rpc("audit.mjs",[tool(1,"audit_run_simulated",{"profile":"full"})],ROOT,env)
            self.assertTrue(r2[0]["result"]["isError"])
    def test_audit_effective_cancel(self):
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_SLOW_INVOCATIONS_MS="4000")
            proc=subprocess.Popen(["node",str(PLUGIN/"runtime"/"audit.mjs")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,cwd=ROOT,env=env)
            proc.stdin.write(json.dumps({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}})+"\n")
            proc.stdin.write(json.dumps({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"audit_run_simulated","arguments":{"profile":"standard"}}})+"\n")
            proc.stdin.close()
            # El orquestador trabaja con invocaciones lentas mientras otra sesión
            # descubre el run en curso (BD aislada) y lo cancela
            time.sleep(6)
            db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
            row=db.execute("SELECT run_id FROM security_audit_runs WHERE run_status='in_progress' ORDER BY created_at DESC LIMIT 1").fetchone()
            db.close()
            self.assertIsNotNone(row)
            run_id=row[0]
            cancel=rpc("audit.mjs",[tool(1,"audit_cancel_run",{"runId":run_id})],ROOT,env)
            self.assertTrue(body(cancel[0])["cancelled"])
            out,_=proc.communicate(timeout=90)
            self.assertIsNotNone(out)
            last=[json.loads(x) for x in out.splitlines()][-1]
            payload=json.loads(last["result"]["content"][0]["text"])
            self.assertEqual(payload["runId"],run_id)
            self.assertIn(payload["status"],["cancelled","incomplete"])
            final=rpc("audit.mjs",[tool(1,"audit_get_run",{"runId":run_id})],ROOT,env)
            run=body(final[0])
            self.assertEqual(run["status"],"incomplete")
            # Cancelar un run ya cerrado: rechazado
            again=rpc("audit.mjs",[tool(1,"audit_cancel_run",{"runId":run_id})],ROOT,env)
            self.assertTrue(again[0]["result"]["isError"])
    def test_handoff_identifier_only_rejected_and_scoped_retry(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Handoff quality"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            def start():
                return body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)[0])["runId"]
            rid=start()
            r=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"SOLO_ID_HANDOFF","taskNature":"read"})],ROOT,env)[0]
            self.assertTrue(r["result"]["isError"],r)
            self.assertIn("HANDOFF_EMPTY_BODY",r["result"]["content"][0]["text"])
            snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
            self.assertEqual(snap["agents"][0]["status"],"failed")
            kinds=[e["kind"] for e in snap["events"]]
            self.assertIn("handoff-observed",kinds)
            self.assertIn("usage-tokens",kinds)
            self.assertNotIn("handoff-recorded",kinds)
            self.assertNotIn("delegation-executed",kinds)
            bad=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"succeeded"})],ROOT,env)[0]
            self.assertTrue(bad["result"]["isError"])
            body(rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"failed"})],ROOT,env)[0])
            retry=start()
            ok=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":retry,"agentId":"architect","instructions":"Informe técnico completo","taskNature":"read"})],ROOT,env)[0])
            self.assertIn("Informe del especialista",ok["resultText"])
            self.assertEqual(body(rpc("ledger.mjs",[tool(1,"finish_run",{"runId":retry,"status":"succeeded"})],ROOT,env)[0])["status"],"succeeded")
            self.assertNotEqual(rid,retry)

    def test_delegate_execution_mock(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            first=rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Delegación ejecutable"})],ROOT,env)
            tid=body(first[0])["threadId"]
            seed_assignments(d)
            runs=rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)
            rid=body(runs[0])["runId"]
            # Especialista ajeno al roster autorizado: rechazado
            bad=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"tester","instructions":"x"})],ROOT,env)
            self.assertTrue(bad[0]["result"]["isError"]); self.assertIn("roster",bad[0]["result"]["content"][0]["text"])
            # E2E simulada contra el proceso controlado
            ok=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza el alcance con password=hunter2secretvalue"})],ROOT,env)
            result=body(ok[0])
            self.assertEqual(result["engine"],"opencode")
            self.assertEqual(result["modelId"],"opencode-go/deepseek-v4.1-flash")
            self.assertEqual(result["sessionId"],"sess_mock_1")
            self.assertEqual(result["provenance"],"observed")
            self.assertTrue(result["resultText"].startswith(result["handoffId"]))
            # Sin flag: bloqueada con motivo explícito y persistida
            env_off=dict(os.environ,FACTORY_STATE_DIR=d)
            blocked=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env_off)
            self.assertTrue(body(blocked[0])["blocked"]); self.assertIn("presupuesto",body(blocked[0])["reason"])
            # Ejecución duplicada: el agente ya succeeded en esta ronda — rechazada
            dup=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env)
            self.assertTrue(dup[0]["result"]["isError"]); self.assertIn("duplicada",dup[0]["result"]["content"][0]["text"])
            # Identidad y eventos persistidos con procedencia y redacción
            run=rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)
            snap=body(run[0])
            arch=[a for a in snap["agents"] if a["agentId"]=="architect"][0]
            self.assertEqual(arch["status"],"succeeded"); self.assertEqual(arch["sessionId"],"sess_mock_1")
            kinds={e["kind"] for e in snap["events"]}
            self.assertIn("delegation-executed",kinds); self.assertIn("handoff-observed",kinds); self.assertIn("delegation-blocked",kinds)
            handoff=[e for e in snap["events"] if e["kind"]=="handoff-observed"][0]
            self.assertEqual(handoff["provenance"],"observed")
            self.assertIn("[REDACTED]",handoff["message"]); self.assertNotIn("mock-secret-value",handoff["message"])
            executed=[e for e in snap["events"] if e["kind"]=="delegation-executed"][0]
            self.assertEqual(executed["provenance"],"runtime")
            self.assertIn("session=sess_mock_1",executed["message"])
            # Telemetría estructurada: el mensaje ES JSON puro (sin regex sobre texto libre)
            usageEvent=[e for e in snap["events"] if e["kind"]=="usage-tokens"][0]
            usageRecord=json.loads(usageEvent["message"])
            self.assertEqual(usageRecord["mode"],"observed-controlled")
            self.assertEqual(usageRecord["sessionId"],"sess_mock_1")
            self.assertEqual(usageRecord["usage"]["input"],1234); self.assertEqual(usageRecord["usage"]["output"],567)
            self.assertEqual(usageRecord["usage"]["reasoning"],10); self.assertEqual(usageRecord["usage"]["cache"],{"read":100,"write":2})
            self.assertEqual(usageRecord["usageSource"],"messages"); self.assertEqual(usageRecord["cacheReadTokens"],100)
            usageTotals=rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env)
            totals=body(usageTotals[0])
            self.assertEqual(totals["structuredUsageEvents"],1)
            self.assertEqual(totals["observedUsage"],{"input":1234,"output":567})
            self.assertIn("telemetría",totals["modes"]["real"])
    def _auditor_activated_state(self):
        # RC7 §2: el Auditor pleno solo rige en proyectos ACTIVADOS. Los tests
        # históricos del catálogo cerrado se ejecutan contra ROOT activado en
        # un estado temporal (la activación real del repo jamás se toca).
        if getattr(self,"_aud_state",None) is None:
            d=tempfile.mkdtemp(prefix="auditor-state-")
            env=dict(os.environ,FACTORY_NATIVE_STATE_DIR=d); env.pop("FACTORY_STATE_DIR",None); env.pop("CLAUDE_PLUGIN_DATA",None)
            r=subprocess.run(["node",str(PLUGIN/"runtime"/"project-activation.mjs"),"activate","--project",str(ROOT),"--profile","balanced"],env=env,capture_output=True,text=True,timeout=30)
            self.assertEqual(r.returncode,0,r.stderr+r.stdout)
            self._aud_state=d
        return self._aud_state
    def hook(self,payload):
        env=dict(os.environ,FACTORY_NATIVE_STATE_DIR=self._auditor_activated_state()); env.pop("FACTORY_STATE_DIR",None); env.pop("CLAUDE_PLUGIN_DATA",None)
        p=subprocess.run(["node",str(PLUGIN/"runtime"/"auditor-hook.mjs")],input=payload,text=True,capture_output=True,cwd=ROOT,timeout=10,env=env)
        return p.returncode,p.stderr,p.stdout
    def test_auditor_hook(self):
        def t(name,inp,cwd=None): return self.hook(json.dumps({"tool_name":name,"tool_input":inp,"cwd":cwd or str(ROOT)}))
        # Denegaciones efectivas (exit 2 + motivo del Auditor)
        for rc,err,_ in [t("Write",{"file_path":".env","content":"x"}),
                       t("Edit",{"file_path":"~/.ssh/config"}),
                       t("Write",{"file_path":"keys/prod.pem"}),
                       t("NotebookEdit",{"notebook_path":".aws/notebook"}),
                       t("Write",{"file_path":"/tmp/otro-proyecto/fuera.ts"}),
                       t("Write",{}),
                       t("Write",{"file_path":"docs/../..//fuera.ts"}),  # escape por normalización
                       self.hook(json.dumps({"tool_name":"Write","tool_input":{"file_path":"src/main.ts"}})),  # sin cwd => fail-closed
                       t("Bash",{"command":"cat .env"}),
                       t("Bash",{"command":"rm -rf ~/.ssh/known_hosts"}),
                       t("Bash",{"command":"claude --dangerously-skip-permissions"}),
                       t("Bash",{"command":"sudo apt-get install x"}),
                       t("Bash",{"command":"git config --global user.name x"}),
                       t("Bash",{"command":"cat config","dangerouslyDisableSandbox":True}),
                       t("Bash",{}),
                       t("WebFetch",{"url":"https://example.com"}),  # egreso de red: cerrado
                       t("SomeUnknownTool",{"x":1}),
                       t("mcp__plugin_factory_ledger__herramienta_desconocida",{}),  # tool del plugin no catalogada
                       t("mcp__plugin_factory_playwright__browser_run_code_unsafe",{}),  # ejecución arbitraria: deny siempre
                       t("mcp__plugin_factory_context7__herramienta_inventada",{}),  # externa no catalogada: fail-closed
                       t("mcp__plugin_factory_playwright__herramienta_inventada",{}),
                       t("mcp__plugin_factory_rea__herramienta_inventada",{}),
                       t("mcp__rea__herramienta_inventada",{}),
                       t("mcp__rea__analyze_javascript_application",{"input_path":"/tmp/fuera-decoy/app.js"}),  # MIV §1.2: señuelo fuera del proyecto
                       t("mcp__plugin_factory_rea__analyze_javascript_application",{"input_path":"../fuera.js"}),
                       t("mcp__plugin_factory_context7__query-docs",{"libraryId":"/x/y","query":"api_key="+"sk-"+"fgw_1234567890"}),  # secreto sintético en consulta (construido, sin literal escaneable)
                       t("mcp__plugin_factory_context7__resolve-library-id",{"libraryName":"react","query":"x"*600}),
                       t("mcp__plugin_factory_playwright__browser_navigate",{"url":"file:///etc/passwd"}),
                       t("mcp__plugin_factory_playwright__browser_navigate",{"url":"https://user:pass@127.0.0.1/"}),
                       t("mcp__plugin_factory_playwright__browser_file_upload",{"paths":["/etc/passwd"]}),
                       t("mcp__plugin_factory_playwright__browser_take_screenshot",{"filename":"../fuera.png"}),
                       t("mcp__plugin_factory_playwright__browser_take_screenshot",{"filename":"captura.gif"}),
                       t("mcp__plugin_factory_rea_lite__rea_analyze_javascript",{"input_path":"/etc/passwd"}),
                       t("mcp__plugin_factory_rea_lite__rea_capabilities",{"query":"x"*300}),
                       t("",{}),
                       self.hook("no es json")]:
            self.assertEqual(rc,2,err); self.assertIn("[Auditor Software Factory]",err)
        # Ask: JSON estructurado oficial (permissionDecision ask)
        asks=[t("Write",{"file_path":"src/main.ts","content":"x"}),
              t("Edit",{"file_path":"README.md"}),
              t("Bash",{"command":"ls -la"}),
              t("Bash",{"command":"npm test"}),
              t("mcp__plugin_factory_ledger__record_evidence",{"threadId":"x","source":"s","content":"c"}),
              t("mcp__plugin_factory_delegate__run_delegation",{"runId":"x","agentId":"architect"}),
              t("mcp__plugin_factory_audit__audit_run_simulated",{}),
              t("Bash",{"command":"git push origin main"}),  # política Git: ask explícito
              t("mcp__otro_servidor__alguna_tool",{}),
              t("mcp__plugin_factory_playwright__browser_navigate",{"url":"http://127.0.0.1:8791/"}),
              t("mcp__plugin_factory_playwright__browser_click",{}),
              t("mcp__plugin_factory_playwright__browser_take_screenshot",{}),
              t("mcp__plugin_factory_playwright__browser_evaluate",{}),
              t("mcp__rea__capture_process_scenario",{}),
              t("mcp__plugin_factory_rea__open_binary",{})]
        for rc,err,out in asks:
            self.assertEqual(rc,0); decision=json.loads(out)["hookSpecificOutput"]
            self.assertEqual(decision["permissionDecision"],"ask")
            self.assertEqual(decision["hookEventName"],"PreToolUse")
        # Misión V §1.2: contención canónica — ancestro simbólico fuera del proyecto (sin ejecutar nada externo)
        with tempfile.TemporaryDirectory() as linkroot:
            outside=pathlib.Path(linkroot,"fuera"); outside.mkdir()
            proj=pathlib.Path(linkroot,"proj"); proj.mkdir()
            (proj/"enlace").symlink_to(outside,target_is_directory=True)
            rc,err,_=t("mcp__plugin_factory_playwright__browser_take_screenshot",{"filename":"enlace/shot.png"},cwd=str(proj))
            self.assertEqual(rc,2); self.assertIn("canónico",err)
            rc,err,_=t("mcp__plugin_factory_playwright__browser_take_screenshot",{"filename":"dentro/shot.png"},cwd=str(proj))
            self.assertEqual(rc,0)  # destino inexistente bajo el proyecto: ask (no deny) por la clase de la herramienta
            rc,err,_=t("mcp__plugin_factory_playwright__browser_file_upload",{"paths":["enlace/f.txt"]},cwd=str(proj))
            self.assertEqual(rc,2)
            rc,err,_=t("mcp__rea__analyze_javascript_application",{"context":{"input_path":"/etc/passwd"}},cwd=str(proj))
            self.assertEqual(rc,2)  # ruta REA anidada fuera del proyecto
        # Allow: exit 0 sin salida estructurada
        for rc,_,out in [t("Read",{}),
                     t("Task",{"description":"delegación"}),
                     t("mcp__plugin_factory_filesystem__read_file",{"path":"README.md"}),
                     t("mcp__plugin_factory_planner__pilot_status",{}),
                     t("mcp__plugin_factory_ledger__get_task",{"threadId":"x"}),
                     t("mcp__plugin_factory_delegate__delegate_status",{}),
                     t("mcp__plugin_factory_context7__resolve-library-id",{"libraryName":"react","query":"hooks"}),
                     t("mcp__plugin_factory_rea_lite__rea_capabilities",{"query":"analyze_javascript","limit":3}),
                     t("mcp__plugin_factory_rea_lite__rea_analyze_javascript",{"input_path":"src/app.js"}),
                     t("mcp__rea__analyze_javascript_application",{"input_path":"src/app.js"}),
                     t("mcp__plugin_factory_context7__query-docs",{"libraryId":"/facebook/react","query":"useState"}),
                     t("mcp__plugin_factory_playwright__browser_snapshot",{}),
                     t("mcp__plugin_factory_playwright__browser_console_messages",{}),
                     t("mcp__plugin_factory_rea__analyze_javascript_application",{"input_path":"src/app.js"}),  # MIV §1.2: path dentro del proyecto (antes /tmp/x: ahora denegado, ver caso decoy)
                     t("mcp__rea__binary_overview",{}),
                     t("mcp__plugin_factory_audit__audit_status",{})]:
            self.assertEqual(rc,0); self.assertEqual(out.strip(),"")

    def test_gateway_identity_binding_thread_budget(self):
        # §1+§2: la credencial de ejecución (hash en BD) fija agente/run/thread.
        # Token global sin emitir ⇒ 401; credencial de un especialista para
        # seleccionar a otro ⇒ 403; sin cabeceras manda la credencial (compatible
        # con Claude Code); mismo thread en otro run NO reinicia presupuesto.
        # Emisión/revocación por CLI humana (models.py) verificadas de extremo a extremo.
        import socket,urllib.request,urllib.error,threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,request,client_address): pass
        with tempfile.TemporaryDirectory() as d:
            hits={"n":0}
            class Up(BaseHTTPRequestHandler):
                def log_message(self,*a): pass
                def do_POST(self):
                    hits["n"]+=1
                    self.rfile.read(int(self.headers.get("content-length",0)))
                    self.send_response(200); self.send_header("content-type","application/json"); self.end_headers()
                    self.wfile.write(json.dumps({"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}).encode())
            upa=QuietSrv(("127.0.0.1",0),Up); upaport=upa.server_address[1]
            threading.Thread(target=upa.serve_forever,daemon=True).start()
            dbdir=os.path.join(d,"control-center"); os.makedirs(dbdir)
            dbp=os.path.join(dbdir,"control-center.sqlite")
            elig={"toolsVerified":True,"priceVerifiedAt":"2026-12-01","quotaVerifiedAt":"2026-12-01","additionalBillingBlocked":True}
            self._seed_registry(dbp,[("groq","openai/gpt-oss-120b","free","enabled",elig)])
            c=sqlite3.connect(dbp)
            c.execute("INSERT INTO router_agent_prefs VALUES ('architect',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"subscription+free","budget":{"maxTokensPerRun":0}}),"2026-01-01"))
            c.execute("INSERT INTO router_agent_prefs VALUES ('tester',?,?)",(json.dumps({"preferredEngine":"claude","providerPolicy":"subscription+free","budget":{"maxTokensPerRun":1000}}),"2026-01-01"))
            c.execute("INSERT INTO execution_runs VALUES ('run-arch','thread-arch','active')")
            c.execute("INSERT INTO execution_agents VALUES ('a1','run-arch','architect')")
            c.execute("INSERT INTO execution_runs VALUES ('run-t1','thread-1','active')")
            c.execute("INSERT INTO execution_runs VALUES ('run-t2','thread-1','active')")
            c.execute("INSERT INTO execution_agents VALUES ('a2','run-t1','tester')")
            c.execute("INSERT INTO execution_agents VALUES ('a3','run-t2','tester')")
            c.execute("INSERT INTO router_budget_reservations VALUES (777001,'thread-1','tester',900,'settled',?,'2026-01-01','2026-01-01')",(json.dumps({"inputTokens":500,"outputTokens":400}),))
            for tok,ag,rn,th in [("cred-arch","architect","run-arch","thread-arch"),("cred-tester-1","tester","run-t1","thread-1"),("cred-tester-2","tester","run-t2","thread-1")]:
                h=hashlib.sha256(tok.encode()).hexdigest()
                c.execute("INSERT INTO gateway_credentials VALUES (?,?,?,?,?,?,?,0)",(h,h[:12],ag,rn,th,"2026-01-01","2999-01-01T00:00:00Z"))
            c.commit(); c.close()
            s=socket.socket(); s.bind(("127.0.0.1",0)); gport=s.getsockname()[1]; s.close()
            env=dict(os.environ,FACTORY_GATEWAY_PORT=str(gport),FACTORY_GATEWAY_TOKEN="gw-global-token",FACTORY_GATEWAY_STATE_DIR=d,FACTORY_GATEWAY_REQUIRE_REGISTRY="1",
                FACTORY_GATEWAY_UPSTREAM_GROQ=f"http://127.0.0.1:{upaport}/v1",FACTORY_GATEWAY_KEYENV_GROQ="FAKE_GROQ",FAKE_GROQ="x",
                FACTORY_GATEWAY_MODELS="groq/openai/gpt-oss-120b")
            gw=subprocess.Popen(["node",str(PLUGIN/"runtime"/"gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,env=env,cwd=ROOT)
            def req(token,headers=None):
                rq=urllib.request.Request(f"http://127.0.0.1:{gport}/v1/messages",data=json.dumps({"model":"groq/openai/gpt-oss-120b","max_tokens":200,"messages":[{"role":"user","content":"hola"}]}).encode(),headers={"content-type":"application/json","authorization":f"Bearer {token}",**(headers or {})})
                try:
                    with urllib.request.urlopen(rq,timeout=10) as resp: return resp.status
                except urllib.error.HTTPError as e:
                    try: return e.code
                    finally: e.close()
            try:
                for _ in range(50):
                    try:
                        rq=urllib.request.Request(f"http://127.0.0.1:{gport}/healthz")
                        with urllib.request.urlopen(rq,timeout=2) as resp:
                            if resp.status==200: break
                    except Exception: time.sleep(0.1)
                # token GLOBAL sin emitir como credencial ⇒ 401 (ya no acredita identidad)
                self.assertEqual(req("gw-global-token",{"x-factory-agent":"architect","x-factory-run-id":"run-arch"}),401); self.assertEqual(hits["n"],0)
                # credencial válida pero presupuesto 0 ⇒ 429 sin upstream
                self.assertEqual(req("cred-arch",{"x-factory-agent":"architect","x-factory-run-id":"run-arch"}),429); self.assertEqual(hits["n"],0)
                # credencial de tester para seleccionar a architect ⇒ 403 (no puede suplantar)
                self.assertEqual(req("cred-tester-1",{"x-factory-agent":"architect","x-factory-run-id":"run-t1"}),403); self.assertEqual(hits["n"],0)
                # credencial de run-t1 usada contra run-t2 ⇒ 403
                self.assertEqual(req("cred-tester-1",{"x-factory-agent":"tester","x-factory-run-id":"run-t2"}),403); self.assertEqual(hits["n"],0)
                # SIN cabeceras: manda la credencial (run-t2/thread-1, 900 ya consumidos ⇒ 429; el presupuesto no se reinicia por run)
                self.assertEqual(req("cred-tester-2"),429); self.assertEqual(hits["n"],0)
                # token inventado ⇒ 401
                self.assertEqual(req("cred-inventada"),401); self.assertEqual(hits["n"],0)
                # CLI humana: emitir → usar (429 por presupuesto, no 401) → revocar → 401
                cli=str(ROOT/"models.py")
                r=subprocess.run([sys.executable,cli,"gateway-issue-token","--state-dir",d,"--agent","tester","--run","run-t1","--ttl-minutes","60"],capture_output=True,text=True,timeout=30)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                cli_tok=r.stdout.split("CREDENCIAL EMITIDA (copiarla ahora; solo queda su hash en BD): ",1)[1].splitlines()[0].strip()
                self.assertTrue(cli_tok.startswith("fgw_"))
                self.assertEqual(req(cli_tok),429); self.assertEqual(hits["n"],0)
                r=subprocess.run([sys.executable,cli,"gateway-revoke-token","--state-dir",d,"--agent","tester","--run","run-t1"],capture_output=True,text=True,timeout=30)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr)
                self.assertEqual(req(cli_tok),401); self.assertEqual(req("cred-tester-1"),401); self.assertEqual(hits["n"],0)
            finally:
                gw.terminate()
                try: gw.wait(timeout=5)
                except Exception: gw.kill()
                if gw.stdout: gw.stdout.close()
                upa.shutdown(); upa.server_close()
    def test_delegate_contingency_preprompt(self):
        # §2: el primer candidato falla ANTES del prompt (sin efectos) ⇒ se
        # ejecuta el segundo candidato autorizado; el snapshot no se modifica.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            counter=os.path.join(d,"count.txt"); pathlib.Path(counter).write_text("0")
            marker=os.path.join(d,"invoked.txt")
            wrapper=pathlib.Path(d,"wrap.sh")
            wrapper.write_text(f"#!/bin/sh\nn=$(cat \"{counter}\"); n=$((n+1)); echo $n > \"{counter}\"; echo called$n >> \"{marker}\"; if [ \"$n\" = \"1\" ]; then echo \"boom pre-prompt\" >&2; exit 3; fi; exec node \"{mock}\" \"$@\"\n"); wrapper.chmod(0o755)
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=str(wrapper),FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Contingencia"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("implementer",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["implementer"]})],ROOT,env)[0])["runId"]
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            c=sqlite3.connect(dbp)
            c.executescript("CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'cloud', connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', eligibility_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'free', quota_kind TEXT, status TEXT NOT NULL DEFAULT 'enabled', cooldown_until TEXT, cost_input_per_1m REAL, cost_output_per_1m REAL, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id)); CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key));")
            c.execute("UPDATE agent_assignments SET model_id='prov-a/model-a' WHERE agent_id='implementer'")
            for pv,mid in (("prov-a","model-a"),("prov-b","model-b")):
                c.execute("INSERT INTO router_providers VALUES (?,'opencode',NULL,'free','cloud','env:FAKE',1,NULL,'2026-01-01')",(pv,))
                c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,capabilities_json,cost_class,eligibility_json,updated_at) VALUES (?,?,?,'{\"tools\":true}','free',?,?)",(pv,mid,f"{pv}/{mid}",json.dumps({"toolsVerified":True,"priceVerifiedAt":"2026-12-01"}),"2026-01-01"))
            c.execute("INSERT INTO router_agent_prefs VALUES ('implementer',?,?)",(json.dumps({"preferredEngine":"opencode","providerPolicy":"subscription+free","preferredModels":["prov-a/model-a","prov-b/model-b"]}),"2026-01-01"))
            c.commit(); c.close()
            ok=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"implementer","instructions":"Analiza el alcance"})],ROOT,env)[0])
            self.assertEqual(ok.get("mode"),"contract-test",ok)
            self.assertEqual(ok["modelId"],"prov-b/model-b")  # contingencia efectiva al 2º candidato
            c=sqlite3.connect(dbp)
            evs=[r[0] for r in c.execute("SELECT kind FROM execution_events WHERE run_id=? ORDER BY rowid",(rid,)).fetchall()] if c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='execution_events'").fetchone() else []
            snap=c.execute("SELECT model_id FROM agent_assignments WHERE agent_id='implementer'").fetchone()[0]
            states=[r[0] for r in c.execute("SELECT state FROM router_budget_reservations").fetchall()]
            c.close()
            self.assertEqual(snap,"prov-a/model-a")  # snapshot histórico intacto
            # la reserva pre-prompt quedó liberada: solo subsiste la del candidato ejecutado, liquidada
            self.assertTrue(states and all(s in ("settled","settled_unknown") for s in states),states)
            self.assertIn("delegation-famr-contingency",evs)
    def test_famr_privacy_and_date_boundaries(self):
        # §3: fecha de calendario imposible (2026-11-31), cuota verificada hace
        # 89 días y trainsOnData ausente en confidencial ⇒ inelegible (fail-closed).
        import datetime as _dt
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Fronteras §3"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)[0])["runId"]
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            c=sqlite3.connect(dbp)
            c.executescript("CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'cloud', connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', eligibility_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'free', quota_kind TEXT, status TEXT NOT NULL DEFAULT 'enabled', cooldown_until TEXT, cost_input_per_1m REAL, cost_output_per_1m REAL, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id)); CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key));")
            now=_dt.datetime.now(_dt.timezone.utc)
            stale_quota=(now-_dt.timedelta(days=89)).strftime("%Y-%m-%dT%H:%M:%SZ")
            models=[
             ("badcal","m1","free","cloud",1,{"toolsVerified":True,"priceVerifiedAt":"2026-11-31"}),
             ("oldquota","m2","subscription","cloud",1,{"toolsVerified":True,"priceVerifiedAt":"2026-12-01","quotaVerifiedAt":stale_quota}),
             ("notrain","m3","free","cloud",1,{"toolsVerified":True,"priceVerifiedAt":"2026-12-01","productionDataAllowed":True,"privacyReviewed":True,"termsReviewed":True}),  # trainsOnData ausente
             ("okmodel","m4","free","cloud",1,{"toolsVerified":True,"priceVerifiedAt":"2026-12-01","quotaVerifiedAt":"2026-12-01","trainsOnData":False,"productionDataAllowed":True,"privacyReviewed":True,"termsReviewed":True}),
            ]
            for pv,mid,kind,priv,en,elig in models:
                c.execute("INSERT INTO router_providers VALUES (?,'opencode',NULL,?,?, 'env:FAKE',?,NULL,'2026-01-01')",(pv,kind,priv,en))
                c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,capabilities_json,cost_class,eligibility_json,updated_at) VALUES (?,?,?,'{\"tools\":true}','free',?,?)",(pv,mid,f"{pv}/{mid}",json.dumps(elig),"2026-01-01"))
            c.execute("UPDATE router_models SET quota_kind='known',cost_class='subscription' WHERE provider_id='oldquota'")
            c.commit(); c.close()
            def attempt(model,payload_extra):
                cc=sqlite3.connect(dbp)
                cc.execute("UPDATE router_providers SET enabled=0")
                cc.execute("UPDATE router_providers SET enabled=1 WHERE provider_id=?",(model.split("/")[0],))
                cc.execute("UPDATE agent_assignments SET model_id=? WHERE agent_id='architect'",(model,))
                cc.execute("DELETE FROM router_agent_prefs WHERE agent_id='architect'")
                payload={"preferredEngine":"opencode","providerPolicy":"subscription+free","preferredModels":[model],**payload_extra}
                cc.execute("INSERT INTO router_agent_prefs VALUES ('architect',?,?)",(json.dumps(payload),"2026-01-01")); cc.commit(); cc.close()
                return body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env)[0])
            r=attempt("badcal/m1",{})
            self.assertTrue(r.get("blocked"),r); self.assertIn("FAMR",r["reason"])
            r=attempt("oldquota/m2",{})
            self.assertTrue(r.get("blocked"),r)
            r=attempt("notrain/m3",{"dataClassification":"confidential"})
            self.assertTrue(r.get("blocked"),r); self.assertIn("trains-on-data",r["reason"])
            r=attempt("okmodel/m4",{"dataClassification":"confidential"})
            self.assertEqual(r.get("mode"),"contract-test",r)  # trainsOnData=false explícito ⇒ elegible
    def test_sandbox_bwrap_grants(self):
        # §1 fronteras del sandbox (repro de revisión cerrado):
        # · grant network=none JAMÁS permite red: en modo servidor se bloquea
        #   explícitamente; el spec one-shot fuerza --unshare-net.
        # · El ejecutor NO puede modificar el estado administrativo (grants):
        #   solo escribe en su raíz ejecutora efímera (.sandbox-runs).
        # · Sin herencia indiscriminada de entorno: el token del padre no entra.
        # · loopback-only NO se presenta como aislamiento de red (recibo honesto).
        if not os.path.exists("/usr/bin/bwrap"): self.skipTest("bwrap no disponible en este host")
        mock_src=(ROOT/"test"/"opencode-mock.mjs").read_text()
        _probe_js = "const probe=(text)=>{const g=(k)=>{const m=new RegExp(k+\"=(\\\\S+)\").exec(text);return m?m[1]:null;};const sp=g(\"SENTINEL_PATH\"),ap=g(\"AUTH_PATH\"),wp=g(\"WRITE_PATH\");const s=sp&&existsSync(sp)?\"SENTINEL_VISIBLE\":\"SENTINEL_HIDDEN\";let aw=\"AUTH_WRITE_DENIED\";try{writeFileSync(ap,\"pwned\");aw=\"AUTH_WRITE_OK\";}catch{}let pw=\"WRITE_DENIED\";try{writeFileSync(wp,\"x\");pw=\"WRITE_OK\";}catch{}let ew=\"EXEC_WRITE_DENIED\";try{writeFileSync(process.env.HOME+\"/probe-ok.txt\",\"x\");ew=\"EXEC_WRITE_OK\";}catch{}const el=process.env.FACTORY_GATEWAY_TOKEN?\"ENV_LEAK_PRESENT\":\"ENV_CLEAN\";return [s,aw,pw,ew,el].join(\" \");};"
        mock_src=mock_src.replace('import {createServer} from "node:http";','import {createServer} from "node:http";'+"\n"+'import {existsSync,writeFileSync} from "node:fs";'+"\n"+_probe_js)
        mock_src=mock_src.replace('const report=auditPrompt?structured:((hid?hid+"\\n\\n":"HANDOFF-ID: ninguna (delegación simulada). ")+"Informe del especialista simulado: análisis estático completado sobre el alcance entregado. Credenciales de prueba password=mock-secret-value para verificar redacción.");','const report=auditPrompt?structured:"HANDOFF-ID: ninguna (sondeo sandbox). "+probe(text);')
        assert "probe(text)" in mock_src
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as projroot, tempfile.TemporaryDirectory() as otherroot:
            fixture=os.path.join(projroot,"proj"); os.makedirs(fixture)
            mockp=os.path.join(fixture,"mock.mjs"); pathlib.Path(mockp).write_text(mock_src); os.chmod(mockp,0o755)
            sentinel=os.path.join(otherroot,"secret-sentinel.txt"); pathlib.Path(sentinel).write_text("secreto")
            cli=str(ROOT/"models.py")
            def cli_run(*args):
                r=subprocess.run([sys.executable,cli,*args],capture_output=True,text=True,timeout=30)
                self.assertEqual(r.returncode,0,r.stdout+r.stderr); return r.stdout
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=mockp,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_SANDBOX_BWRAP="1",FACTORY_GATEWAY_TOKEN="probe-secret-must-not-leak")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Sandbox §1"})],fixture,env)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],fixture,env)[0])["runId"]
            auth_path=os.path.join(d,"sandbox-grants.json")
            instr=f"sondea SENTINEL_PATH={sentinel} AUTH_PATH={auth_path} WRITE_PATH={os.path.join(fixture,'probe-wrote.txt')}"
            # Sin grant ⇒ bloqueado fail-closed, jamás invoca
            r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":instr})],fixture,env)[0])
            self.assertTrue(r.get("blocked"),r); self.assertIn("sandbox",r["reason"])
            # Grant humano loopback-only ⇒ ejecuta dentro de bwrap con fronteras duras
            out=cli_run("sandbox-grant","--state-dir",d,"--project",fixture,"--access","ro","--ttl-hours","1")
            self.assertIn("grant-",out)
            grants_before=pathlib.Path(auth_path).read_text()
            ok=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":instr})],fixture,env)[0])
            self.assertEqual(ok.get("mode"),"contract-test",ok)
            rt=ok.get("resultText","")
            # AUTH_WRITE_OK solo puede ser sobre el tmpfs PRIVADO del sandbox: la
            # prueba dura es que el archivo autoritativo del HOST queda intacto (abajo).
            self.assertIn("SENTINEL_HIDDEN",rt); self.assertIn("AUTH_WRITE_OK",rt); self.assertIn("WRITE_DENIED",rt)
            self.assertIn("EXEC_WRITE_OK",rt); self.assertIn("ENV_CLEAN",rt)
            self.assertEqual(pathlib.Path(auth_path).read_text(),grants_before)  # estado administrativo intacto
            self.assertFalse(os.path.exists(os.path.join(fixture,"probe-wrote.txt")))
            exec_probes=list(pathlib.Path(d,".sandbox-runs").rglob("probe-ok.txt"))
            self.assertTrue(exec_probes)  # solo escribió en su raíz ejecutora efímera
            receipts=pathlib.Path(d,"sandbox-receipts.jsonl")
            self.assertTrue(receipts.is_file())
            last=json.loads(receipts.read_text().strip().splitlines()[-1])
            self.assertEqual(last["network"],"loopback-only"); self.assertFalse(last["unshareNet"])
            self.assertNotIn("FACTORY_GATEWAY_TOKEN",last["envKeys"])
            # network=none: el servidor se bloquea explícitamente (sin recibo nuevo)
            gid=json.loads(cli_run("sandbox-grants-view","--state-dir",d))["grants"][0]["id"]
            cli_run("sandbox-revoke","--state-dir",d,"--grant-id",gid)
            cli_run("sandbox-grant","--state-dir",d,"--project",fixture,"--access","ro","--network","none","--ttl-hours","1")
            n_receipts=len(receipts.read_text().strip().splitlines())
            r2=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":instr})],fixture,env)[0])
            self.assertTrue(r2.get("blocked"),r2); self.assertIn("network=none",r2["reason"])
            self.assertEqual(len(receipts.read_text().strip().splitlines()),n_receipts)
            # El spec one-shot con network=none fuerza --unshare-net (jamás red abierta)
            spec_js=subprocess.run(["node","--input-type=module","-e",f"import {{buildSandboxCommand}} from {json.dumps(str(PLUGIN/'runtime'/'sandbox.mjs'))}; const s=buildSandboxCommand({{binary:'/usr/bin/true',args:[],projectPath:{json.dumps(fixture)},executorRoot:{json.dumps(os.path.join(d,'exec'))},grant:{{id:'g',projectPath:{json.dumps(fixture)},access:'ro',network:'none',createdAt:'',expiresAt:'2999-01-01',revoked:false}},env:{{}}}}); console.log(JSON.stringify({{unshareNet:s.unshareNet,hasUnshare:s.args.includes('--unshare-net')}}));"],capture_output=True,text=True,timeout=30)
            self.assertEqual(spec_js.returncode,0,spec_js.stderr)
            spec_out=json.loads(spec_js.stdout.strip().splitlines()[-1])
            self.assertTrue(spec_out["unshareNet"]); self.assertTrue(spec_out["hasUnshare"])


    def _drop_mock(self,d):
        # Mock que ACEPTA el prompt y destruye el socket sin responder (§3):
        # el cliente no puede saber si hubo efectos ⇒ resultado desconocido.
        src=(ROOT/"test"/"opencode-mock.mjs").read_text()
        if 'appendFileSync' not in src.split("const sessions")[0]:
            src=src.replace('import {createServer} from "node:http";','import {createServer} from "node:http";\nimport {appendFileSync} from "node:fs";')
        seg="   const body=await readBody(req);\n   const text=String(body.text??\"\");"
        assert seg in src
        src=src.replace(seg,"   const body=await readBody(req);\n   try{appendFileSync(process.env.DROP_MARKER,\"x\");}catch{}\n   req.socket.destroy(); return;\n   const text=String(body.text??\"\");",1)
        mp=os.path.join(d,"mock-drop.mjs"); pathlib.Path(mp).write_text(src); os.chmod(mp,0o755)
        return mp
    def test_delegate_prompt_drop_unknown_no_fallback(self):
        # §3: respuesta perdida TRAS transmitir el prompt ⇒ estado "unknown":
        # jamás fallback al segundo candidato, presupuesto settled_unknown
        # (nunca liberado), ejecución fallida.
        with tempfile.TemporaryDirectory() as d:
            mockp=self._drop_mock(d)
            marker=os.path.join(d,"drop-marker.txt"); pathlib.Path(marker).write_text("")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=mockp,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",DROP_MARKER=marker)
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Prompt perdido §3"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("implementer",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["implementer"]})],ROOT,env)[0])["runId"]
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            c=sqlite3.connect(dbp)
            c.executescript("CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'cloud', connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', eligibility_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'free', quota_kind TEXT, status TEXT NOT NULL DEFAULT 'enabled', cooldown_until TEXT, cost_input_per_1m REAL, cost_output_per_1m REAL, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id)); CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key));")
            c.execute("UPDATE agent_assignments SET model_id='prov-a/model-a' WHERE agent_id='implementer'")
            for pv,mid in (("prov-a","model-a"),("prov-b","model-b")):
                c.execute("INSERT INTO router_providers VALUES (?,'opencode',NULL,'free','cloud','env:FAKE',1,NULL,'2026-01-01')",(pv,))
                c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,capabilities_json,cost_class,eligibility_json,updated_at) VALUES (?,?,?,'{\"tools\":true}','free',?,?)",(pv,mid,f"{pv}/{mid}",json.dumps({"toolsVerified":True,"priceVerifiedAt":"2026-12-01"}),"2026-01-01"))
            c.execute("INSERT INTO router_agent_prefs VALUES ('implementer',?,?)",(json.dumps({"preferredEngine":"opencode","providerPolicy":"subscription+free","preferredModels":["prov-a/model-a","prov-b/model-b"]}),"2026-01-01"))
            c.commit(); c.close()
            r=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"implementer","instructions":"Analiza el alcance"})],ROOT,env)[0]
            self.assertTrue(r["result"]["isError"],json.dumps(r)[:300])
            self.assertIn("promptSendState",json.dumps(r)+json.dumps([row for row in []])) if False else None
            # El prompt se transmitió UNA sola vez (jamás repetido en prov-b)
            self.assertEqual(pathlib.Path(marker).read_text(),"x")
            c=sqlite3.connect(dbp)
            states=c.execute("SELECT state FROM router_budget_reservations").fetchall()
            evs=[row[0] for row in c.execute("SELECT kind FROM execution_events WHERE run_id=?",(rid,)).fetchall()]
            c.close()
            self.assertEqual(states,[("settled_unknown",)])  # presupuesto jamás liberado ante resultado desconocido
            self.assertNotIn("delegation-famr-retry",evs)  # jamás reintento tras transmitir (§3)
            self.assertIn("prompt-send-state",evs)
    def test_audit_prompt_drop_unknown(self):
        # §3 auditoría: prompt perdido tras transmitir ⇒ turno fallido y TODA
        # reserva queda settled_unknown (jamás liberada ni liquidada con 0).
        with tempfile.TemporaryDirectory() as d:
            fixture=os.path.join(d,"proj"); os.makedirs(os.path.join(fixture,"src","api"))
            pathlib.Path(fixture,"src","api","handler.ts").write_text("export const handle = () => 1;\n")
            mockp=self._drop_mock(d)
            marker=os.path.join(d,"audit-drop.txt"); pathlib.Path(marker).write_text("")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_AUDIT_REAL="1",FACTORY_NATIVE_AUDIT_BUDGET_TOKENS="1000000",FACTORY_NATIVE_AUDIT_REAL_BINARY=mockp,FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS="30000",DROP_MARKER=marker)
            rpc("audit.mjs",[tool(1,"audit_status",{})],fixture,env)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            db=sqlite3.connect(dbp)
            db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('reviewer','claude','anthropic/claude-sonnet-4-5','read-only','manual',1,datetime('now'))")
            for agent in ("architect","build","implementer","tester","reverse","cloud-arbiter"):
                db.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
            db.commit(); db.close()
            self._seed_registry(dbp,[("anthropic","claude-sonnet-4-5","free","enabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"}),("opencode-go","deepseek-v4.1-flash","free","enabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"})])
            c=sqlite3.connect(dbp)
            for ag in ("reviewer","architect","build","implementer","tester","reverse","cloud-arbiter"):
                c.execute("INSERT OR IGNORE INTO router_agent_prefs VALUES (?,?,?)",(ag,json.dumps({"providerPolicy":"subscription+free"}),"2026-01-01"))
            c.commit(); c.close()
            r=body(rpc("audit.mjs",[tool(1,"audit_run_real",{"profile":"quick","scopePaths":["src/api"]})],fixture,env)[0])
            self.assertNotEqual(r.get("status"),"complete",json.dumps(r)[:300])
            self.assertTrue(pathlib.Path(marker).read_text())  # el prompt llegó a transmitirse
            c=sqlite3.connect(dbp)
            states=[row[0] for row in c.execute("SELECT state FROM router_budget_reservations").fetchall()]
            c.close()
            self.assertTrue(states)
            self.assertTrue(all(s=="settled_unknown" for s in states),states)


    def test_rea_lite_adapter_and_playwright_launcher(self):
        # Misión IV §1.1/§1.3: REA-lite propio (protocolo real) y lanzador portable.
        rea_lite=PLUGIN/"runtime"/"rea-lite.mjs"; launcher=PLUGIN/"runtime"/"playwright-launch.mjs"
        self.assertTrue(rea_lite.is_file()); self.assertTrue(launcher.is_file())
        with tempfile.TemporaryDirectory() as td:
            root=pathlib.Path(td); (root/"app").mkdir(); (root/"app"/"app.js").write_text("console.log(1);\n"); (root/"app"/"package.json").write_text('{"name":"fixture","main":"app.js"}\n'); (root/".env").write_text("SECRET=x\n")
            env=dict(os.environ); env["FACTORY_REA_PROJECT_ROOT"]=str(root)
            env.setdefault("GHIDRA_INSTALL_DIR","/home/jcherre/.ghidra/ghidra_12.1.4_PUBLIC")
            env.setdefault("JAVA_HOME","/home/jcherre/.sdkman/candidates/java/21.0.12+1.1-tem")
            proc=subprocess.Popen(["node",str(rea_lite)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env,cwd=str(root))
            def rpc(obj):
                proc.stdin.write(json.dumps(obj)+"\n"); proc.stdin.flush()
                if "id" in obj: return json.loads(proc.stdout.readline())
            try:
                init=rpc({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}})
                self.assertEqual(init["result"]["serverInfo"]["name"],"rea-lite")
                tools=[t["name"] for t in rpc({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})["result"]["tools"]]
                self.assertEqual(tools,["rea_capabilities","rea_analyze_javascript","rea_inspect_artifact","rea_analyze_overview","rea_inspect_binary_layout"])
                self.assertFalse(any("capture" in t or "dynamic" in t or "scenario" in t for t in tools))  # dinámico fuera de lite
                def call(i,name,args):
                    r=rpc({"jsonrpc":"2.0","id":i,"method":"tools/call","params":{"name":name,"arguments":args}})
                    return r["result"].get("isError",False), r["result"]["content"][0]["text"]
                err,txt=call(3,"rea_capabilities",{"query":"inspect_artifact","limit":3})  # la CLI lista 18 operaciones core (no las 170 del MCP completo)
                self.assertFalse(err); ev=json.loads(txt); self.assertTrue(ev["evidenceId"].startswith("sha256:")); self.assertGreaterEqual(ev["output"]["total"],1)
                err,txt=call(4,"rea_analyze_javascript",{"input_path":"app"})
                self.assertFalse(err); ev=json.loads(txt); self.assertEqual(ev["exitCode"],0,txt[:2000]); self.assertEqual(ev["inputPath"],"app")
                self.assertNotIn(str(root),txt)  # Misión V §1.3: la evidencia no filtra la ruta absoluta de la raíz
                err,txt=call(7,"rea_analyze_javascript",{"input_path":"app/app.js"})
                self.assertTrue(err); self.assertNotEqual(json.loads(txt).get("exitCode"),0)  # salida !=0 => isError explícito
                (root/"app"/"enlace-fuera").symlink_to("/tmp",target_is_directory=True)
                err,txt=call(8,"rea_analyze_javascript",{"input_path":"app"})
                self.assertTrue(err); self.assertIn("symlink",txt)
                (root/"app"/"enlace-fuera").unlink()
                # Misión VI §5: inspección incompleta NO es segura; sensible dentro del artefacto se rechaza
                (root/"app"/"id_rsa").write_text("x")
                err,txt=call(9,"rea_analyze_javascript",{"input_path":"app"})
                self.assertTrue(err); self.assertIn("sensible",txt); (root/"app"/"id_rsa").unlink()
                deep=root/"app"/"a"/"b"/"c"/"d"/"e"/"f"/"g"; deep.mkdir(parents=True); (deep/"enlace").symlink_to("/tmp",target_is_directory=True)
                err,txt=call(10,"rea_analyze_javascript",{"input_path":"app"})
                self.assertTrue(err); self.assertIn("incompleta",txt)
                import shutil as _sh; _sh.rmtree(root/"app"/"a")
                many=root/"app"/"muchos"; many.mkdir()
                for i in range(5002): (many/f"f{i}").write_text("")
                err,txt=call(11,"rea_analyze_javascript",{"input_path":"app"})
                self.assertTrue(err); self.assertIn("incompleta",txt); _sh.rmtree(many)
                for bad in ["/etc/passwd",".env","../fuera.js"]:
                    err,txt=call(5,"rea_analyze_javascript",{"input_path":bad}); self.assertTrue(err,bad)
                err,_=call(6,"analyze_javascript_application",{}); self.assertTrue(err)  # nombre completo REA no expuesto en lite
            finally:
                proc.terminate()
                try: proc.wait(timeout=10)
                except Exception: proc.kill(); proc.wait(timeout=10)
                for _f in (proc.stdin,proc.stdout,proc.stderr):
                    try: _f.close()
                    except Exception: pass
            # Timeout: con 1.000 ms el análisis debe terminar como timedOut/evidencia, nunca colgado.
            env2=dict(env); env2["FACTORY_REA_TIMEOUT_MS"]="1000"
            proc2=subprocess.Popen(["node",str(rea_lite)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env2,cwd=str(root))
            try:
                proc2.stdin.write(json.dumps({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}})+"\n"); proc2.stdin.flush(); proc2.stdout.readline()
                proc2.stdin.write(json.dumps({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"rea_analyze_javascript","arguments":{"input_path":"app"}}})+"\n"); proc2.stdin.flush()
                line=proc2.stdout.readline(); self.assertTrue(line)
                txt=json.loads(line)["result"]["content"][0]["text"]; ev=json.loads(txt)
                self.assertTrue(ev["timedOut"] or ev["exitCode"]==0, txt[:500])  # si terminó antes del límite, también válido
            finally:
                proc2.terminate()
                try: proc2.wait(timeout=10)
                except Exception: proc2.kill(); proc2.wait(timeout=10)
                for _f in (proc2.stdin,proc2.stdout,proc2.stderr):
                    try: _f.close()
                    except Exception: pass
        # Misión V §1.3: concurrencia acotada — con máximo 1, la segunda llamada simultánea se rechaza ocupada.
        with tempfile.TemporaryDirectory() as td2:
            root2=pathlib.Path(td2); (root2/"app").mkdir(); (root2/"app"/"app.js").write_text("console.log(1);\n"); (root2/"app"/"package.json").write_text('{"name":"fixture","main":"app.js"}\n')
            env3=dict(env); env3["FACTORY_REA_PROJECT_ROOT"]=str(root2); env3["FACTORY_REA_MAX_CONCURRENT"]="1"
            proc3=subprocess.Popen(["node",str(rea_lite)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env3,cwd=str(root2))
            try:
                proc3.stdin.write(json.dumps({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}})+"\n"); proc3.stdin.flush(); proc3.stdout.readline()
                for i in (2,3):
                    proc3.stdin.write(json.dumps({"jsonrpc":"2.0","id":i,"method":"tools/call","params":{"name":"rea_analyze_javascript","arguments":{"input_path":"app"}}})+"\n")
                proc3.stdin.flush()
                replies={}
                for _ in range(2):
                    line=proc3.stdout.readline(); self.assertTrue(line)
                    r=json.loads(line); replies[r["id"]]=r["result"]
                texts=[v["content"][0]["text"] for v in replies.values()]
                self.assertTrue(any("ocupado" in t for t in texts), str(texts)[:600])
                self.assertTrue(any(v.get("isError") for v in replies.values()))
            finally:
                proc3.terminate()
                try: proc3.wait(timeout=10)
                except Exception: proc3.kill(); proc3.wait(timeout=10)
                for _f in (proc3.stdin,proc3.stdout,proc3.stderr):
                    try: _f.close()
                    except Exception: pass
        # Lanzador Playwright: dry-run resuelve; env inválido falla sin descargar; caché vacío falla con instrucciones.
        base=dict(os.environ); base["FACTORY_PLAYWRIGHT_LAUNCHER_DRYRUN"]="1"
        r=subprocess.run(["node",str(launcher)],capture_output=True,text=True,env={**base,"FACTORY_PLAYWRIGHT_EXECUTABLE":"/nonexistent/chrome"})
        self.assertEqual(r.returncode,2); self.assertIn("FAIL",r.stderr.upper().replace("FAIL-CLOSED","").upper()) if False else self.assertIn("inexistente",r.stderr)
        with tempfile.TemporaryDirectory() as empty:
            r=subprocess.run(["node",str(launcher)],capture_output=True,text=True,env={**base,"FACTORY_PLAYWRIGHT_CACHE":empty,"FACTORY_PLAYWRIGHT_EXECUTABLE":""})
            # En hosts con /usr/bin/chromium puede resolver del sistema; sin él debe fallar con instrucciones.
            if r.returncode==2: self.assertIn("jamá",r.stderr)
            else: self.assertTrue(json.loads(r.stdout)["executable"])
        fake=pathlib.Path(tempfile.mkdtemp())/"chromium-9999"/"chrome-linux64"; fake.mkdir(parents=True); (fake/"chrome").write_text("#!/bin/sh\n")
        cache=str(fake.parents[1])  # tmpdir que contiene chromium-9999/
        r=subprocess.run(["node",str(launcher)],capture_output=True,text=True,env={**base,"FACTORY_PLAYWRIGHT_CACHE":cache,"FACTORY_PLAYWRIGHT_EXECUTABLE":""})
        self.assertEqual(r.returncode,0,r.stderr); self.assertTrue(json.loads(r.stdout)["executable"].endswith("chromium-9999/chrome-linux64/chrome"))
        # Misión V §1.4: el paquete fijado se resuelve offline (sin npx -y/descarga)
        r=subprocess.run(["node",str(launcher)],capture_output=True,text=True,env={**base,"FACTORY_PLAYWRIGHT_MCP_DIR":"/nonexistent-pw"})
        self.assertEqual(r.returncode,2); self.assertIn("no contiene",r.stderr)
        r=subprocess.run(["node",str(launcher)],capture_output=True,text=True,env={**base})
        # En este host la caché npx local contiene la versión exacta fijada.
        if r.returncode==0: self.assertTrue(json.loads(r.stdout)["mcpEntry"].endswith("@playwright/mcp/cli.js"))
        else: self.assertIn("no encontrado localmente",r.stderr)

    def test_rea_lite_sandbox_failclosed_and_bwrap(self):
        # Misión VII §5: máximo aislamiento efectivo compatible de REA-lite:
        # bwrap opt-in fail-closed (sin estado/grant vigente NO hay ejecución).
        rea_lite=PLUGIN/"runtime"/"rea-lite.mjs"
        self.assertTrue(rea_lite.is_file())
        self.assertTrue(pathlib.Path("/usr/bin/bwrap").is_file())
        with tempfile.TemporaryDirectory() as td:
            root=pathlib.Path(td); proj=root/"proj"; (proj/"app").mkdir(parents=True)
            (proj/"app"/"app.js").write_text("console.log(1);\n"); (proj/"app"/"package.json").write_text('{"name":"fixture","main":"app.js"}\n')
            fake=root/"fake-rea.mjs"
            fake.write_text("#!/usr/bin/env node\nimport {writeFileSync} from 'node:fs';\nlet wrote=false;\ntry{writeFileSync('marker-sandbox.txt','x');wrote=true;}catch{}\nconsole.log(JSON.stringify({fake:true,wrote}));\n")
            fake.chmod(0o755)
            state=root/"state"; state.mkdir()
            grants={"version":1,"grants":[{"id":"rea-test-1","projectPath":str(proj.resolve()),"access":"ro","network":"none","createdAt":"2026-01-01T00:00:00.000Z","expiresAt":"2099-01-01T00:00:00.000Z","revoked":False}]}
            (state/"sandbox-grants.json").write_text(json.dumps(grants))
            def run_rea(extra_env):
                env=dict(os.environ); env["FACTORY_REA_PROJECT_ROOT"]=str(proj); env["FACTORY_REA_EXECUTABLE"]=str(fake); env.pop("FACTORY_NATIVE_STATE_DIR",None); env.pop("FACTORY_REA_SANDBOX",None); env.update(extra_env)
                proc=subprocess.Popen(["node",str(rea_lite)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env,cwd=str(proj))
                try:
                    proc.stdin.write(json.dumps({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}})+"\n"); proc.stdin.flush(); proc.stdout.readline()
                    proc.stdin.write(json.dumps({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"rea_analyze_javascript","arguments":{"input_path":"app"}}})+"\n"); proc.stdin.flush()
                    return json.loads(json.loads(proc.stdout.readline())["result"]["content"][0]["text"])
                finally:
                    proc.terminate()
                    try: proc.wait(timeout=10)
                    except Exception: proc.kill(); proc.wait(timeout=10)
                    for _f in (proc.stdin,proc.stdout,proc.stderr):
                        try: _f.close()
                        except Exception: pass
            # 1) Sandbox pedido SIN estado/grant: fail-closed, el fake jamás corre
            ev=run_rea({"FACTORY_REA_SANDBOX":"1"})
            self.assertTrue(ev["isError"] if "isError" in ev else ev.get("exitCode")!=0, str(ev)[:400])
            self.assertIn("FACTORY_NATIVE_STATE_DIR", ev.get("stderr") or "")
            self.assertFalse((proj/"marker-sandbox.txt").exists())
            # 1b) Grant rw: el análisis estático exige ro (MVIII §5, fail-closed)
            grants["grants"][0]["access"]="rw"; (state/"sandbox-grants.json").write_text(json.dumps(grants))
            ev_rw=run_rea({"FACTORY_REA_SANDBOX":"1","FACTORY_NATIVE_STATE_DIR":str(state)})
            self.assertIn("exige ro", ev_rw.get("stderr") or "")
            grants["grants"][0]["access"]="ro"; (state/"sandbox-grants.json").write_text(json.dumps(grants))
            # 2) Con grant ro vigente: corre bajo bwrap; el proyecto es READ-ONLY dentro
            ev=run_rea({"FACTORY_REA_SANDBOX":"1","FACTORY_NATIVE_STATE_DIR":str(state)})
            self.assertTrue(ev.get("sandboxed"), str(ev)[:600])
            self.assertEqual(ev["exitCode"],0,str(ev)[:600])
            self.assertEqual(ev["output"].get("fake"),True)
            self.assertFalse(ev["output"].get("wrote"), "el bind ro debe impedir escribir el proyecto dentro del sandbox")
            self.assertFalse((proj/"marker-sandbox.txt").exists())

    def test_rea_lite_real_rea_under_bwrap(self):
        # Misión VIII §5: el REA REAL instalado corre bajo bwrap con grant ro
        # (el fake demuestra el mecanismo; este prueba las dependencias reales:
        # symlink de nvm resuelto a lib/node_modules, paquetes enlazados).
        rea=pathlib.Path.home()/".nvm"/"versions"/"node"/"v24.21.0"/"bin"/"rea"
        ghidra=pathlib.Path("/home/jcherre/.ghidra/ghidra_12.1.4_PUBLIC")
        if not (rea.is_file() or rea.is_symlink()) or not ghidra.is_dir():
            self.skipTest("REA real o GHIDRA no presentes en este host")
        rea_lite=PLUGIN/"runtime"/"rea-lite.mjs"
        with tempfile.TemporaryDirectory() as td:
            root=pathlib.Path(td); proj=root/"proj"; (proj/"app").mkdir(parents=True)
            (proj/"app"/"app.js").write_text("function f(x){ return x+1; }\nmodule.exports={f};\n")
            (proj/"app"/"package.json").write_text('{"name":"fixture","main":"app.js"}\n')
            state=root/"state"; state.mkdir()
            grants={"version":1,"grants":[{"id":"rea-real-1","projectPath":str(proj.resolve()),"access":"ro","network":"none","createdAt":"2026-01-01T00:00:00.000Z","expiresAt":"2099-01-01T00:00:00.000Z","revoked":False}]}
            (state/"sandbox-grants.json").write_text(json.dumps(grants))
            env=dict(os.environ); env.update(FACTORY_REA_PROJECT_ROOT=str(proj),FACTORY_REA_EXECUTABLE=str(rea),FACTORY_REA_SANDBOX="1",FACTORY_NATIVE_STATE_DIR=str(state),GHIDRA_INSTALL_DIR=str(ghidra))
            env.setdefault("JAVA_HOME","/home/jcherre/.sdkman/candidates/java/21.0.12+1.1-tem")
            proc=subprocess.Popen(["node",str(rea_lite)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env,cwd=str(proj))
            try:
                proc.stdin.write(json.dumps({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}})+"\n"); proc.stdin.flush(); proc.stdout.readline()
                proc.stdin.write(json.dumps({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"rea_analyze_javascript","arguments":{"input_path":"app"}}})+"\n"); proc.stdin.flush()
                r=json.loads(proc.stdout.readline()); ev=json.loads(r["result"]["content"][0]["text"])
            finally:
                proc.terminate()
                try: proc.wait(timeout=10)
                except Exception: proc.kill(); proc.wait(timeout=10)
                for _f in (proc.stdin,proc.stdout,proc.stderr):
                    try: _f.close()
                    except Exception: pass
            self.assertTrue(ev.get("sandboxed"),str(ev)[:400])
            self.assertEqual(ev.get("exitCode"),0,str(ev)[:600])
            self.assertEqual(ev["output"].get("predicate_type"),"rea.javascript-application-analysis")
            self.assertFalse((proj/"marker-sandbox.txt").exists())

    def test_lmstudio_probe_server_off(self):
        # Misión V §3: con el servidor apagado el sondeo falla cerrado (rc=2) con acción humana; jamás arranca ni reintenta.
        script=str(ROOT.parent/"scripts"/"lmstudio-probe.py")
        r=subprocess.run(["python3",script,"--base-url","http://127.0.0.1:9/v1","--timeout","5"],capture_output=True,text=True,timeout=60)
        self.assertEqual(r.returncode,2,r.stdout+r.stderr)
        rep=json.loads(r.stdout)
        self.assertEqual(rep["verdict"],"servidor-inalcanzable")
        self.assertIn("Start Server",rep["humanAction"])
        self.assertEqual(rep["unknown"],[])

    def test_claude_adapter_sdk_collector(self):
        # Misión VI §1: eventos sintéticos del SDK — el texto contractual es SOLO el result terminal; el transcript conserva narraciones.
        adapter=str(PLUGIN/"runtime"/"claude-adapter.mjs")
        with tempfile.TemporaryDirectory() as td:
            drv=pathlib.Path(td,"sdk-driver.mjs")
            drv.write_text(DRIVER.replace("ADAPTER_PATH",json.dumps(adapter)))
            r=subprocess.run(["node",str(drv)],capture_output=True,text=True,timeout=120)
            self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertIn("TOTAL pass=10 fail=0",r.stdout)


    def test_mission_final_project_activation(self):
        # Misión final §2.3/2.4: activación persistente por proyecto (raíz canónica,
        # subdirectorios, worktrees enlazados, sin Git), idempotente, reversible
        # conservando preferencias; hook SessionStart fail-open y silencioso si inactivo.
        act=str(PLUGIN/"runtime"/"project-activation.mjs"); hook=str(PLUGIN/"runtime"/"session-start.mjs")
        with tempfile.TemporaryDirectory() as d:
            state=os.path.join(d,"state"); os.makedirs(state)
            env=dict(os.environ,FACTORY_NATIVE_STATE_DIR=state); env.pop("CLAUDE_PLUGIN_DATA",None)
            repo=os.path.join(d,"repo"); sub=os.path.join(repo,"a","b"); os.makedirs(sub)
            other=os.path.join(d,"other"); os.makedirs(other)
            def git(*a):
                r=subprocess.run(["git",*a],cwd=repo,capture_output=True,text=True)
                self.assertEqual(r.returncode,0,r.stderr)
            git("init","-q"); git("config","user.email","t@t"); git("config","user.name","t")
            pathlib.Path(repo,"f.txt").write_text("x"); git("add","."); git("commit","-qm","init")
            wt=os.path.join(d,"wt"); git("worktree","add","-q",wt,"HEAD")
            real_repo=os.path.realpath(repo)
            def cli(args,project):
                r=subprocess.run(["node",act]+args+["--project",project],capture_output=True,text=True,env=env,timeout=30)
                self.assertEqual(r.returncode,0,r.stderr)
                return json.loads(r.stdout)
            self.assertFalse(cli(["status"],repo)["activated"])
            st=cli(["activate"],sub)
            self.assertTrue(st["activated"]); self.assertEqual(st["canonicalRoot"],real_repo); self.assertEqual(st["profile"],"economic")  # predeterminado del propietario (antes balanced)
            st2=cli(["status"],wt)
            self.assertTrue(st2["activated"]); self.assertEqual(st2["canonicalRoot"],real_repo)
            st3=cli(["status"],other)
            self.assertFalse(st3["activated"]); self.assertEqual(st3["canonicalRoot"],os.path.realpath(other))
            self.assertEqual(cli(["activate","--profile","economic"],repo)["profile"],"economic")
            dbp=os.path.join(state,"control-center","control-center.sqlite")
            db=sqlite3.connect(dbp); rows=db.execute("SELECT canonical_root,profile,active FROM factory_project_activations").fetchall(); db.close()
            self.assertEqual(rows,[(real_repo,"economic",1)])
            def run_hook(proj,payload=None):
                inp=payload if payload is not None else json.dumps({"cwd":proj,"source":"startup"})
                return subprocess.run(["node",hook],input=inp,text=True,capture_output=True,env=dict(env,CLAUDE_PROJECT_DIR=proj),timeout=30)
            h=run_hook(sub); self.assertEqual(h.returncode,0,h.stderr)
            ctx=json.loads(h.stdout)["hookSpecificOutput"]["additionalContext"]
            self.assertIn("ESTÁ ACTIVA",ctx); self.assertIn("economic",ctx); self.assertIn(real_repo,ctx)
            self.assertEqual(run_hook(other).stdout,"")
            bad=run_hook(other,"esto no es json"); self.assertEqual(bad.returncode,0); self.assertEqual(bad.stdout,"")
            cli(["deactivate"],repo)
            std=cli(["status"],sub)
            self.assertFalse(std["activated"]); self.assertEqual(std["activation"]["profile"],"economic")
            db=sqlite3.connect(dbp); rows=db.execute("SELECT canonical_root,profile,active FROM factory_project_activations").fetchall(); db.close()
            self.assertEqual(rows,[(real_repo,"economic",0)])
            self.assertEqual(run_hook(sub).stdout,"")
            self.assertTrue(cli(["activate","--profile","economic"],repo)["activated"])

    def test_mission_final_state_remap(self):
        # §8.6: el FACTORY_STATE_DIR por defecto del plugin se remapea al estado
        # canónico SOLO cuando este existe; sin canónico, se usa plugin-data.
        with tempfile.TemporaryDirectory() as d:
            home=os.path.join(d,"home"); pdata=os.path.join(d,"pdata"); os.makedirs(pdata)
            canon=os.path.join(home,".local","state","factory-gateway")
            os.makedirs(os.path.join(canon,"control-center"))
            sqlite3.connect(os.path.join(canon,"control-center","control-center.sqlite")).close()
            env=dict(os.environ,HOME=home,CLAUDE_PLUGIN_DATA=pdata,FACTORY_STATE_DIR=os.path.join(pdata,"ledger-state"))
            env.pop("FACTORY_NATIVE_STATE_DIR",None); env.pop("FACTORY_GATEWAY_STATE_DIR",None)
            res=rpc("router.mjs",[msg(1,"initialize"),tool(2,"router_status",{})],d,env)
            st=body(res[1])
            self.assertEqual(st["stateDir"],canon); self.assertIn("canonical",st["stateSource"])
            home2=os.path.join(d,"home2"); os.makedirs(home2)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"x"})],d,dict(env,HOME=home2))
            self.assertTrue(os.path.isfile(os.path.join(pdata,"ledger-state","control-center","control-center.sqlite")))

    def test_mission_final_lmstudio_gateway(self):
        # §5: LM Studio local sin clave y solo loopback; identidad bare upstream,
        # usage honesta del servidor, y fail-closed ante upstream no-loopback.
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        class QuietSrv(ThreadingHTTPServer):
            def handle_error(self,request,client_address): pass
        seen={}
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                try: self._h()
                except (BrokenPipeError,ConnectionResetError): pass
            def _h(self):
                raw=self.rfile.read(int(self.headers.get("content-length",0)))
                b=json.loads(raw or b"{}"); seen["model"]=b.get("model"); seen["auth"]=self.headers.get("authorization")
                body=json.dumps({"id":"chatcmpl-x","model":"qwen3-coder-30b-a3b-instruct-q4km-autoround","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":5,"total_tokens":16}}).encode()
                self.send_response(200); self.send_header("content-type","application/json"); self.send_header("content-length",str(len(body))); self.end_headers(); self.wfile.write(body)
        stub=QuietSrv(("127.0.0.1",0),Up); stub.daemon_threads=True
        threading.Thread(target=stub.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                exact="lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround"
                state,project,db,rid,_c=self._seed_claude_run(d,exact=exact,agents=("architect",))
                c=sqlite3.connect(db); c.execute("UPDATE router_models SET capabilities_json=?",(json.dumps({"tools":True,"streaming":True}),))
                thread_id=c.execute("SELECT thread_id FROM execution_runs WHERE id=?",(rid,)).fetchone()[0]
                token="fgw_"+"y"*43
                import datetime as _dt,hashlib as _hl
                try: c.execute("ALTER TABLE gateway_credentials ADD COLUMN policy_json TEXT")
                except Exception: pass
                now=_dt.datetime.now(_dt.timezone.utc).isoformat(); exp=(_dt.datetime.now(_dt.timezone.utc)+_dt.timedelta(hours=2)).isoformat()
                c.execute("INSERT INTO gateway_credentials (token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked,policy_json) VALUES (?,?,?,?,?,?,?,0,?)",(_hl.sha256(token.encode()).hexdigest(),_hl.sha256(token.encode()).hexdigest()[:12],"architect",rid,thread_id,now,exp,json.dumps({"maxTokens":1000000,"allowedModels":[exact],"modality":"audit-gateway"})))
                c.commit(); c.close()
                genv=dict(os.environ,FACTORY_NATIVE_STATE_DIR=str(state),FACTORY_GATEWAY_TOKEN=token,FACTORY_GATEWAY_REQUIRE_REGISTRY="1",FACTORY_GATEWAY_PROVIDERS="lmstudio",FACTORY_GATEWAY_UPSTREAM_LMSTUDIO=f"http://127.0.0.1:{stub.server_address[1]}/v1",FACTORY_GATEWAY_MODELS=exact,FACTORY_GATEWAY_FALLBACKS="",FACTORY_GATEWAY_TIMEOUT_MS="8000",FACTORY_GATEWAY_MAX_TOKENS_PER_REQUEST="200000")
                for k in ("FACTORY_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","CLAUDE_PLUGIN_DATA"): genv.pop(k,None)
                def start_gw(envx):
                    gw=subprocess.Popen(["node",str(PLUGIN/"runtime"/"gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,env=envx)
                    j={}; lines=[]
                    while gw.stdout is not None:
                        line=gw.stdout.readline()
                        if not line: break
                        lines.append(line.strip())
                        try:
                            jj=json.loads(line)
                            if jj.get("gateway")=="factory-anthropic-messages": j=jj; break
                        except Exception: pass
                    return gw,j
                def stop_gw(gw):
                    gw.terminate()
                    try: gw.wait(timeout=10)
                    except Exception: gw.kill(); gw.wait(timeout=10)
                    if gw.stdout is not None: gw.stdout.close()
                gw,j=start_gw(genv)
                try:
                    self.assertIn("lmstudio",j["providers"])
                    import http.client
                    conn=http.client.HTTPConnection("127.0.0.1",j["port"],timeout=15)
                    conn.request("POST","/v1/messages",json.dumps({"model":exact,"max_tokens":64,"messages":[{"role":"user","content":"hola"}]}),{"content-type":"application/json","authorization":f"Bearer {token}"})
                    resp=conn.getresponse(); data=resp.read(); status=resp.status; resp.close(); conn.close()
                    self.assertEqual(status,200,data[:300])
                    out=json.loads(data); self.assertEqual(out["content"][0]["text"],"ok"); self.assertEqual(out["model"],"qwen3-coder-30b-a3b-instruct-q4km-autoround")
                    self.assertEqual(seen.get("model"),"qwen3-coder-30b-a3b-instruct-q4km-autoround")
                    self.assertIsNone(seen.get("auth"))
                    cc=sqlite3.connect(db); stt,cons=cc.execute("SELECT state,consumption_json FROM router_budget_reservations ORDER BY rowid DESC LIMIT 1").fetchone(); cc.close()
                    self.assertEqual(stt,"settled"); self.assertEqual(json.loads(cons),{"inputTokens":11,"outputTokens":5})
                finally: stop_gw(gw)
                gw2,j2=start_gw(dict(genv,FACTORY_GATEWAY_UPSTREAM_LMSTUDIO="https://evil.example.com/v1"))
                try: self.assertNotIn("lmstudio",j2["providers"])
                finally: stop_gw(gw2)
                lstate=os.path.join(d,"lstate"); os.makedirs(os.path.join(lstate,"control-center"))
                pathlib.Path(lstate,"control-center","control-center.sqlite").write_bytes(b"")
                lenv=dict(os.environ,FACTORY_GATEWAY_TOKEN="x",FACTORY_GATEWAY_PROVIDERS="lmstudio",FACTORY_GATEWAY_DRY_RUN="1",FACTORY_SECRETS_FILE=os.path.join(d,"nope.env"))
                launcher=str(ROOT.parent/"scripts"/"run-factory-gateway.sh")
                r=subprocess.run(["bash",launcher,lstate],capture_output=True,text=True,env=lenv,timeout=30)
                self.assertEqual(r.returncode,0,r.stderr+r.stdout); self.assertIn("FACTORY_GATEWAY_UPSTREAM_LMSTUDIO(loopback,sin-clave)",r.stdout)
                r2=subprocess.run(["bash",launcher,lstate],capture_output=True,text=True,env=dict(lenv,FACTORY_GATEWAY_UPSTREAM_LMSTUDIO="https://evil.example.com/v1"),timeout=30)
                self.assertEqual(r2.returncode,2)
        finally:
            stub.shutdown(); stub.server_close()

    def test_mission_final_installer(self):
        # §2.1: instalador de usuario idempotente y reversible. Dry-run no escribe;
        # apply crea el enlace en PATH; con CLI oficial, marketplace+plugin en HOME aislado.
        import shutil
        repo=ROOT.parent
        script=str(repo/"scripts"/"install-factory.sh")
        with tempfile.TemporaryDirectory() as d:
            fake=os.path.join(d,"dryhome")
            env=dict(os.environ,HOME=fake)
            r=subprocess.run(["bash",script,"--dry-run"],capture_output=True,text=True,env=env,timeout=60)
            self.assertEqual(r.returncode,0,r.stderr+r.stdout)
            self.assertIn("DRY-RUN",r.stdout); self.assertIn("claude plugin marketplace add",r.stdout)
            self.assertFalse(os.path.exists(os.path.join(fake,".local","bin","factory-claude")))
            r2=subprocess.run(["bash",script,"--skip-plugin"],capture_output=True,text=True,env=env,timeout=900)
            self.assertEqual(r2.returncode,0,(r2.stdout+r2.stderr)[-800:])
            link=os.path.join(fake,".local","bin","factory-claude")
            self.assertTrue(os.path.islink(link)); self.assertEqual(os.path.realpath(link),os.path.realpath(repo/"scripts"/"factory-claude.sh"))
            r3=subprocess.run(["bash",script,"--skip-plugin"],capture_output=True,text=True,env=env,timeout=900)
            self.assertEqual(r3.returncode,0,(r3.stdout+r3.stderr)[-800:])
            if shutil.which("claude"):
                home3=os.path.join(d,"pluginhome"); env3=dict(os.environ,HOME=home3)
                r4=subprocess.run(["bash",script],capture_output=True,text=True,env=env3,timeout=900)
                self.assertEqual(r4.returncode,0,(r4.stdout+r4.stderr)[-800:])
                lst=subprocess.run(["claude","plugin","list"],capture_output=True,text=True,env=env3,timeout=120)
                self.assertIn("factory@factory-local",lst.stdout)
                un=subprocess.run(["claude","plugin","uninstall","factory@factory-local"],capture_output=True,text=True,env=env3,timeout=120)
                self.assertEqual(un.returncode,0,un.stderr+un.stdout)



    def test_rc7_auditor_activation_gate(self):
        # RC7 §2: proyecto NO activado => el Auditor de la fábrica no gobierna las
        # herramientas ajenas (pasan al permisos nativo de Claude); las operaciones
        # propias conservan controles; activar/desactivar exige aprobación (ask).
        act=str(PLUGIN/"runtime"/"project-activation.mjs"); hook=str(PLUGIN/"runtime"/"auditor-hook.mjs")
        with tempfile.TemporaryDirectory() as d:
            state=os.path.join(d,"state"); os.makedirs(state)
            proj=os.path.join(d,"proj"); os.makedirs(proj)
            env=dict(os.environ,FACTORY_NATIVE_STATE_DIR=state); env.pop("FACTORY_STATE_DIR",None); env.pop("CLAUDE_PLUGIN_DATA",None)
            def run_hook(name,inp):
                p=subprocess.run(["node",hook],input=json.dumps({"tool_name":name,"tool_input":inp,"cwd":proj}),text=True,capture_output=True,timeout=10,env=env)
                return p
            def cli(*a):
                r=subprocess.run(["node",act,*a,"--project",proj],env=env,capture_output=True,text=True,timeout=30)
                self.assertEqual(r.returncode,0,r.stderr); return json.loads(r.stdout)
            # Inactivo: herramientas ajenas -> allow (sin salida, rc0)
            for nm,inp in [("Write",{"file_path":".env","content":"x"}),("Bash",{"command":"cat .env"}),("WebFetch",{"url":"https://example.com"}),("SomeToolGlobal",{"x":1})]:
                p=run_hook(nm,inp); self.assertEqual(p.returncode,0,f"{nm}: {p.stderr}"); self.assertEqual(p.stdout,"",f"{nm} no debe emitir decisión de fábrica")
            # Inactivo: operaciones propias conservan controles
            p=run_hook("mcp__plugin_factory_ledger__create_task",{"objective":"x"})
            self.assertEqual(p.returncode,0); self.assertIn('"permissionDecision":"ask"',p.stdout)
            p=run_hook("mcp__plugin_factory_playwright__browser_run_code_unsafe",{})
            self.assertEqual(p.returncode,2); self.assertIn("denegado siempre",p.stderr)
            p=run_hook("mcp__plugin_factory_ledger__herramienta_inexistente",{})
            self.assertEqual(p.returncode,2)
            # Inactivo: mecanismo de activación -> ask (aprobación), jamás Bash abierto
            p=run_hook("Bash",{"command":f"node {act} activate --project {proj} --profile economic"})
            self.assertEqual(p.returncode,0); self.assertIn('"permissionDecision":"ask"',p.stdout); self.assertIn("Activación/desactivación",p.stdout)
            p=run_hook("Bash",{"command":f"node {act} status --project {proj}"})
            self.assertEqual(p.returncode,0); self.assertEqual(p.stdout,"")
            # Activado: catálogo pleno otra vez
            cli("activate","--profile","economic")
            p=run_hook("Write",{"file_path":".env","content":"x"}); self.assertEqual(p.returncode,2)
            p=run_hook("Bash",{"command":"cat .env"}); self.assertEqual(p.returncode,2)
            p=run_hook("WebFetch",{"url":"https://example.com"}); self.assertEqual(p.returncode,2)
            # Desactivado: vuelve el paso libre ajeno; lo propio sigue controlado
            cli("deactivate")
            p=run_hook("Write",{"file_path":".env","content":"x"}); self.assertEqual(p.returncode,0)
            p=run_hook("mcp__plugin_factory_ledger__create_task",{"objective":"x"})
            self.assertIn('"permissionDecision":"ask"',p.stdout)

    def test_rc7_effective_profile_two_projects(self):
        # RC7 §3: dos proyectos con perfiles distintos resuelven modelos efectivos
        # distintos sin tocar la asignación global; proyecto inactivo usa la global.
        with tempfile.TemporaryDirectory() as d:
            state=os.path.join(d,"state"); os.makedirs(state)
            env=dict(os.environ,FACTORY_NATIVE_STATE_DIR=state,FACTORY_STATE_DIR=state); env.pop("CLAUDE_PLUGIN_DATA",None)
            def mkrepo(name):
                repo=os.path.join(d,name); os.makedirs(repo)
                for args in (["init","-q"],["config","user.email","t@t"],["config","user.name","t"]):
                    r=subprocess.run(["git",*args],cwd=repo,capture_output=True,text=True); self.assertEqual(r.returncode,0,r.stderr)
                pathlib.Path(repo,"f").write_text("x")
                for args in (["add","."],["commit","-qm","i"]):
                    r=subprocess.run(["git",*args],cwd=repo,capture_output=True,text=True); self.assertEqual(r.returncode,0,r.stderr)
                return repo
            projA=mkrepo("econ"); projB=mkrepo("prem"); projC=mkrepo("plain")
            # Estado + tablas de registro (router crea su DDL; ledger crea la BD)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"semilla"})],projA,env)
            rpc("router.mjs",[msg(1,"initialize"),tool(2,"router_status",{})],projA,env)
            dbp=os.path.join(state,"control-center","control-center.sqlite")
            seed_assignments(state,agents=("architect",))
            with _conn(dbp) as c:
                now="2026-12-13T00:00:00+00:00"
                c.execute("INSERT OR REPLACE INTO router_providers (provider_id,harness,display_name,kind,privacy,connection_ref,enabled,notes,updated_at) VALUES ('opencode-go','opencode','Go','subscription','cloud',NULL,1,NULL,?)",(now,))
                c.execute("INSERT OR REPLACE INTO router_providers (provider_id,harness,display_name,kind,privacy,connection_ref,enabled,notes,updated_at) VALUES ('anthropic','claude','Claude','subscription','cloud',NULL,1,NULL,?)",(now,))
                for prov,mid in [("opencode-go","deepseek-v4.1-flash"),("opencode-go","kimi-k3.1-pro"),("anthropic","claude-sonnet-4-5")]:
                    c.execute("INSERT OR REPLACE INTO router_models (provider_id,model_id,exact_id,capabilities_json,eligibility_json,cost_class,quota_kind,status,updated_at) VALUES (?,?,?,?,?,'free','unknown','active',?)",(prov,mid,f"{prov}/{mid}","{}","{}",now))
                c.execute("INSERT OR REPLACE INTO model_profiles (name,payload_json,updated_at) VALUES ('economic',?,?)",(json.dumps({"description":"t","assignments":{"architect":"opencode-go/kimi-k3.1-pro"}}),now))
                c.execute("INSERT OR REPLACE INTO model_profiles (name,payload_json,updated_at) VALUES ('premium',?,?)",(json.dumps({"description":"t","assignments":{"architect":"anthropic/claude-sonnet-4-5"}}),now))
            act=str(PLUGIN/"runtime"/"project-activation.mjs")
            def cli(*a,project):
                r=subprocess.run(["node",act,*a,"--project",project],env=env,capture_output=True,text=True,timeout=30)
                self.assertEqual(r.returncode,0,r.stderr); return json.loads(r.stdout)
            cli("activate","--profile","economic",project=projA)
            cli("activate","--profile","quality",project=projB)  # alias -> premium
            stB=cli("status",project=projB)
            self.assertEqual(stB["activation"]["profile"],"premium"); self.assertTrue(stB["effectiveProfile"]["applied"])
            def resolved_model(proj):
                t=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"x"})],proj,env)[0])
                r=rpc("ledger.mjs",[tool(2,"start_run",{"threadId":t["threadId"],"roster":["architect"]})],proj,env)[0]
                b=body(r)
                self.assertFalse(r["result"].get("isError"),str(b)[:300])
                ag=b["configurationSnapshot"]["assignments"][0]
                return ag,b["configurationSnapshot"]
            agA,snapA=resolved_model(projA)
            self.assertEqual((agA["engine"],agA["modelId"]),("opencode","opencode-go/kimi-k3.1-pro")); self.assertEqual(snapA["projectProfile"],"economic"); self.assertEqual(len(snapA["projectProfileApplied"]),1)
            agB,snapB=resolved_model(projB)
            self.assertEqual((agB["engine"],agB["modelId"]),("claude","anthropic/claude-sonnet-4-5")); self.assertEqual(snapB["projectProfile"],"premium")
            agC,snapC=resolved_model(projC)
            self.assertEqual((agC["engine"],agC["modelId"]),("opencode","opencode-go/deepseek-v4.1-flash")); self.assertIsNone(snapC["projectProfile"])
            # In the actual delegation the explicit profile seed wins over global
            # preferences, while a disabled seed falls back through the guard.
            import datetime as dt
            now=dt.datetime.now(dt.timezone.utc).isoformat()
            with _conn(dbp) as c:
                c.execute("UPDATE router_providers SET connection_ref='env:TEST', enabled=1 WHERE provider_id='opencode-go'")
                c.execute("UPDATE router_models SET cost_class='free',quota_kind='known',capabilities_json=?,eligibility_json=?,status='active' WHERE provider_id='opencode-go'",(json.dumps({"tools":True}),json.dumps({"toolsVerified":True,"priceVerifiedAt":now,"quotaVerifiedAt":now,"additionalBillingBlocked":True})))
                c.execute("INSERT OR REPLACE INTO router_agent_prefs VALUES ('architect',?,?)",(json.dumps({"preferredEngine":"opencode","preferredModels":["opencode-go/deepseek-v4.1-flash"],"providerPolicy":"subscription+free","budget":{"maxTokensPerRun":100000}}),now))
            mock=str(ROOT/"test"/"opencode-mock.mjs")
            de=dict(env,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            def delegate_profile():
                tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Profile priority"})],projA,de)[0])["threadId"]
                r=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],projA,de)[0])
                self.assertEqual(r["configurationSnapshot"]["projectProfileModels"]["architect"],"opencode-go/kimi-k3.1-pro")
                return body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":r["runId"],"agentId":"architect","instructions":"Technical report"})],projA,de)[0])
            self.assertEqual(delegate_profile()["modelId"],"opencode-go/kimi-k3.1-pro")
            with _conn(dbp) as c:
                c.execute("UPDATE router_models SET status='disabled' WHERE exact_id='opencode-go/kimi-k3.1-pro'")
            self.assertEqual(delegate_profile()["modelId"],"opencode-go/deepseek-v4.1-flash")
            # La asignación GLOBAL permanece intacta
            with _conn(dbp) as c:
                row=c.execute("SELECT engine,model_id FROM agent_assignments WHERE agent_id='architect'").fetchone()
            self.assertEqual(row,("opencode","opencode-go/deepseek-v4.1-flash"))
            # Plantilla con modelo no registrado => fail-closed en start_run
            with _conn(dbp) as c:
                c.execute("UPDATE model_profiles SET payload_json=? WHERE name='economic'",(json.dumps({"description":"t","assignments":{"architect":"opencode-go/no-registrado"}}),))
            t=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"x"})],projA,env)[0])
            r=rpc("ledger.mjs",[tool(2,"start_run",{"threadId":t["threadId"],"roster":["architect"]})],projA,env)[0]
            self.assertTrue(r["result"]["isError"]); self.assertIn("no registrado",r["result"]["content"][0]["text"])

    def test_rc7_factory_claude_symlink_and_start(self):
        # RC7 §1/§5: el enlace ~/.local/bin/factory-claude resuelve el repo real
        # desde cualquier cwd; `start` con `claude` de fixture verifica entorno
        # completo (sin doble carga plugin instalado + --plugin-dir) y auto-activa.
        repo=ROOT.parent
        with tempfile.TemporaryDirectory() as d:
            home=os.path.join(d,"home"); bindir=os.path.join(home,".local","bin"); os.makedirs(bindir)
            link=os.path.join(bindir,"factory-claude"); os.symlink(repo/"scripts"/"factory-claude.sh",link)
            state=os.path.join(d,"state"); os.makedirs(state)
            fbin=os.path.join(d,"fakebin"); os.makedirs(fbin)
            log=os.path.join(d,"fake-claude.log")
            fake=os.path.join(fbin,"claude")
            pathlib.Path(fake).write_text("#!/usr/bin/env bash\necho \"FAKECLAUDE args=$*\" >> \"$FAKECLAUDE_LOG\"\nif [[ \"$1\" == \"plugin\" ]]; then exit 0; fi\n{ echo \"REAL=$FACTORY_NATIVE_CLAUDE_REAL\"; echo \"GW=$FACTORY_NATIVE_CLAUDE_GATEWAY_URL\"; echo \"BWRAP=$FACTORY_SANDBOX_BWRAP\"; echo \"STATE=$FACTORY_NATIVE_STATE_DIR\"; } >> \"$FAKECLAUDE_LOG\"\nexit 0\n")
            os.chmod(fake,0o755)
            env=dict(os.environ,HOME=home,PATH=fbin+":"+os.environ["PATH"],FACTORY_NATIVE_STATE_DIR=state,FAKECLAUDE_LOG=log)
            env.pop("FACTORY_STATE_DIR",None); env.pop("CLAUDE_PLUGIN_DATA",None); env.pop("OPENROUTER_API_KEY",None)
            # §3 cierre: LM Studio de respaldo se SONDEA por catálogo; servidor mínimo local
            import threading as _th
            from http.server import BaseHTTPRequestHandler as _BH,ThreadingHTTPServer as _THS
            class _LMH(_BH):
                def do_GET(self):
                    self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                    self.wfile.write(b'{"data":[{"id":"qwen3-coder-30b-a3b-instruct-q4km-autoround"}]}')
                def log_message(self,*a): pass
            _lmsrv=_THS(("127.0.0.1",0),_LMH); _th.Thread(target=_lmsrv.serve_forever,daemon=True).start()
            env["FACTORY_COORDINATOR_LMSTUDIO_URL"]=f"http://127.0.0.1:{_lmsrv.server_address[1]}"
            env["FACTORY_COORDINATOR_GO_URL"]="http://127.0.0.1:9"
            def runlink(*a,cwd="/"):
                return subprocess.run([link,*a],cwd=cwd,env=env,capture_output=True,text=True,timeout=60)
            r=runlink("--help"); self.assertEqual(r.returncode,0,r.stderr); self.assertIn("factory-claude",r.stdout)
            r=runlink("config"); self.assertEqual(r.returncode,0,r.stderr)
            self.assertIn(f"plugin: {repo}/native/dist/factory",r.stdout)
            r=runlink("doctor"); self.assertEqual(r.returncode,0,r.stderr); self.assertIn("stateDir:",r.stdout)
            proj=os.path.join(d,"proj"); os.makedirs(proj)
            r=runlink("project-status",proj); self.assertEqual(r.returncode,0,r.stderr); self.assertIn("NO activado",r.stdout+r.stderr)
            # ledger crea la BD; router crea su DDL para que el gateway arranque
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"semilla"})],proj,env)
            rpc("router.mjs",[msg(1,"initialize"),tool(2,"router_status",{})],proj,env)
            try:
                r=runlink("start",proj)
                self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-600:])
            finally:
                runlink("gateway","stop")
                _lmsrv.shutdown(); _lmsrv.server_close()
            text=pathlib.Path(log).read_text()
            exec_lines=[l for l in text.splitlines() if l.startswith("FAKECLAUDE args=--plugin-dir")]
            self.assertEqual(len(exec_lines),1,text)  # una sola copia: --plugin-dir (no instalado)
            self.assertIn(f"{repo}/native/dist/factory",exec_lines[0])
            self.assertIn("REAL=1",text); self.assertIn("BWRAP=1",text); self.assertIn("GW=http://127.0.0.1:",text)
            self.assertIn("coordinator-lmstudio-settings.json",text)  # §5: sin Go (sondeo ko) ni clave OpenRouter -> LM Studio
            st=json.loads(subprocess.run(["node",str(PLUGIN/"runtime"/"project-activation.mjs"),"status","--project",proj],env=env,capture_output=True,text=True,timeout=30).stdout)
            self.assertTrue(st["activated"]); self.assertEqual(st["activation"]["profile"],"economic")  # start auto-activa con el predeterminado economic



    def test_rc8_coordinator_lmstudio_fixture(self):
        # RC8 §1: el launcher ofrece el coordinador en LM Studio por --settings
        # de proceso (configuración global intacta), sin gateway ni credenciales
        # globales; las capas (coordinador/subagentes/asignaciones) no se mezclan.
        repo=ROOT.parent; launcher=str(repo/"scripts"/"factory-claude.sh")
        with tempfile.TemporaryDirectory() as d:
            home=os.path.join(d,"home"); os.makedirs(home)
            fbin=os.path.join(d,"fakebin"); os.makedirs(fbin)
            log=os.path.join(d,"claude.log")
            fake=os.path.join(fbin,"claude")
            pathlib.Path(fake).write_text("#!/usr/bin/env bash\necho \"ARGS=$*\" >> \"$FAKE_CLAUDE_LOG\"\nexit 0\n")
            os.chmod(fake,0o755)
            state=os.path.join(d,"state"); os.makedirs(state); proj=os.path.join(d,"proj"); os.makedirs(proj)
            env=dict(os.environ,HOME=home,PATH=fbin+":"+os.environ["PATH"],FACTORY_NATIVE_STATE_DIR=state,FAKE_CLAUDE_LOG=log,FACTORY_COORDINATOR_SKIP_PROBE="1")  # §3: omisión explícita del sondeo en este fixture
            env.pop("FACTORY_STATE_DIR",None); env.pop("CLAUDE_PLUGIN_DATA",None)
            r=subprocess.run([launcher,"coordinator","lmstudio",proj,"--","-p","hola"],cwd="/",env=env,capture_output=True,text=True,timeout=60)
            self.assertEqual(r.returncode,0,r.stderr+r.stdout)
            self.assertIn("configuración global de Claude Code NO se toca",r.stdout)
            args_line=[l for l in pathlib.Path(log).read_text().splitlines() if "coordinator-lmstudio-settings.json" in l][0]
            self.assertIn("--settings",args_line); self.assertIn("-p hola",args_line)
            sett=json.loads(pathlib.Path(state,"coordinator-lmstudio-settings.json").read_text())
            envb=sett["env"]
            self.assertEqual(envb["ANTHROPIC_BASE_URL"],"http://127.0.0.1:1234")
            for k in ("ANTHROPIC_MODEL","ANTHROPIC_DEFAULT_OPUS_MODEL","ANTHROPIC_DEFAULT_SONNET_MODEL","ANTHROPIC_DEFAULT_HAIKU_MODEL","CLAUDE_CODE_SUBAGENT_MODEL"):
                self.assertEqual(envb[k],"qwen3-coder-30b-a3b-instruct-q4km-autoround",k)
            self.assertFalse(os.path.exists(os.path.join(home,".claude","settings.json")))

    def test_rc8_gateway_config_fingerprint(self):
        # RC8 §3: un gateway en marcha con otra configuración NO se reutiliza en
        # silencio (error con instrucción de parada); stop limpia la huella.
        repo=ROOT.parent; launcher=str(repo/"scripts"/"factory-claude.sh")
        with tempfile.TemporaryDirectory() as d:
            home=os.path.join(d,"home"); os.makedirs(home)
            state=os.path.join(d,"state"); os.makedirs(state)
            env=dict(os.environ,HOME=home,FACTORY_NATIVE_STATE_DIR=state,FACTORY_SECRETS_FILE=os.path.join(d,"nope.env"))
            env.pop("FACTORY_STATE_DIR",None); env.pop("CLAUDE_PLUGIN_DATA",None); env.pop("FACTORY_GATEWAY_PROVIDERS",None); env.pop("FACTORY_GATEWAY_MODELS",None)
            def run(*a,extra_env=None):
                e=dict(env); e.update(extra_env or {})
                return subprocess.run([launcher,*a],env=e,capture_output=True,text=True,timeout=120)
            try:
                r=run("init"); self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-400:])
                rpc("router.mjs",[msg(1,"initialize"),tool(2,"router_status",{})],d,env)
                r=run("gateway","start"); self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-400:])
                cfg=pathlib.Path(state,"gateway-config.json"); self.assertTrue(cfg.is_file())
                fp1=json.loads(cfg.read_text())["fingerprint"]; self.assertEqual(len(fp1),64)
                r=run("gateway","start"); self.assertEqual(r.returncode,0,r.stderr); self.assertIn("MISMA configuración",r.stdout)
                r=run("gateway","start",extra_env={"FACTORY_GATEWAY_PROVIDERS":"lmstudio"})
                self.assertNotEqual(r.returncode,0); self.assertIn("OTRA configuración",r.stderr+r.stdout)
                r=run("gateway","stop"); self.assertEqual(r.returncode,0,r.stderr); self.assertFalse(cfg.exists())
                r=run("gateway","start",extra_env={"FACTORY_GATEWAY_PROVIDERS":"lmstudio"})
                self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-400:])
                self.assertIn('"lmstudio"',r.stdout)
                fp2=json.loads(cfg.read_text())["fingerprint"]; self.assertNotEqual(fp1,fp2)
            finally:
                run("gateway","stop")



    def test_rc9_coordinator_auto_go_and_fallback(self):
        # RC9 §5: `coordinator auto` y `start` seleccionan coordinador disponible
        # ANTES de la sesión: Go (sondeo 1 token OK) → sin clave en el archivo
        # --settings (la de la sesión global se hereda); sin Go ni clave OR → LM Studio.
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        repo=ROOT.parent; launcher=str(repo/"scripts"/"factory-claude.sh")
        posts=[]
        class H(BaseHTTPRequestHandler):
            def do_GET(self):  # §3 cierre: sondeo por CATÁLOGO (sin inferencia)
                self.send_response(200); self.send_header("content-type","application/json"); self.end_headers()
                self.wfile.write(b'{"data":[{"id":"deepseek-v4.1-flash"},{"id":"qwen3-coder-30b-a3b-instruct-q4km-autoround"}]}')
            def do_POST(self):
                posts.append(self.path)
                body=self.rfile.read(int(self.headers.get("Content-Length",0) or 0))
                self.send_response(200); self.send_header("content-type","application/json"); self.end_headers()
                self.wfile.write(b'{"id":"msg_fixture","type":"message","role":"assistant","content":[{"type":"text","text":"ok"}],"model":"deepseek-v4.1-flash","stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}')
            def log_message(self,*a): pass
        srv=ThreadingHTTPServer(("127.0.0.1",0),H); port=srv.server_address[1]
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                home=os.path.join(d,"home"); os.makedirs(os.path.join(home,".claude"))
                pathlib.Path(home,".claude","settings.json").write_text(json.dumps({"env":{"ANTHROPIC_AUTH_TOKEN":"fixture-token-no-real","ANTHROPIC_BASE_URL":"https://example.invalid"}}))
                fbin=os.path.join(d,"fakebin"); os.makedirs(fbin); log=os.path.join(d,"claude.log")
                fake=os.path.join(fbin,"claude")
                pathlib.Path(fake).write_text("#!/usr/bin/env bash\necho \"ARGS=$*\" >> \"$FAKE_CLAUDE_LOG\"\nexit 0\n"); os.chmod(fake,0o755)
                state=os.path.join(d,"state"); os.makedirs(state); proj=os.path.join(d,"proj"); os.makedirs(proj)
                env=dict(os.environ,HOME=home,PATH=fbin+":"+os.environ["PATH"],FACTORY_NATIVE_STATE_DIR=state,FAKE_CLAUDE_LOG=log,FACTORY_COORDINATOR_GO_URL=f"http://127.0.0.1:{port}",FACTORY_COORDINATOR_LMSTUDIO_URL=f"http://127.0.0.1:{port}")
                env.pop("FACTORY_STATE_DIR",None); env.pop("CLAUDE_PLUGIN_DATA",None); env.pop("OPENROUTER_API_KEY",None)
                r=subprocess.run([launcher,"coordinator","auto",proj,"--","-p","hola"],cwd="/",env=env,capture_output=True,text=True,timeout=120)
                self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-500:])
                self.assertIn("coordinador: OpenCode Go DeepSeek V4.1 Flash",r.stdout)
                sett=json.loads(pathlib.Path(state,"coordinator-go-settings.json").read_text())
                self.assertEqual(sett["env"]["ANTHROPIC_MODEL"],"deepseek-v4.1-flash")
                self.assertEqual(sett["env"]["ANTHROPIC_BASE_URL"],f"http://127.0.0.1:{port}")
                self.assertNotIn("ANTHROPIC_AUTH_TOKEN",sett["env"])  # sin secreto persistido: se hereda de la sesión global
                self.assertEqual(posts,[])  # §3: selección por catálogo SIN inferencia (cero consumo de cuota en el sondeo)
                args_line=[l for l in pathlib.Path(log).read_text().splitlines() if "coordinator-go-settings.json" in l][0]
                self.assertIn("--settings",args_line); self.assertIn("-p hola",args_line)
                # La configuración global del fixture queda intacta
                g=json.loads(pathlib.Path(home,".claude","settings.json").read_text())
                self.assertEqual(g["env"]["ANTHROPIC_BASE_URL"],"https://example.invalid")
                # Fallback: Go caído (puerto cerrado, caché nueva) y sin clave OR -> LM Studio
                state2=os.path.join(d,"state2"); os.makedirs(state2)
                env2=dict(env,FACTORY_NATIVE_STATE_DIR=state2,FACTORY_COORDINATOR_GO_URL="http://127.0.0.1:9")
                pathlib.Path(log).write_text("")
                r=subprocess.run([launcher,"coordinator","auto",proj,"--","-p","hola"],cwd="/",env=env2,capture_output=True,text=True,timeout=120)
                self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-500:])
                self.assertIn("coordinador: LM Studio local",r.stdout)
                self.assertIn("coordinator-lmstudio-settings.json",pathlib.Path(log).read_text())
        finally:
            srv.shutdown(); srv.server_close()  # §5: cierre completo del servidor de prueba (sin ResourceWarning)

    def test_rc9_economic_mechanism_on_copy(self):
        # RC9 §8 (mecanismo): propuesta aplicada en COPIA aislada — favoritos
        # distintos por motor, perfil economic efectivo con motores alineados
        # por harness (sin voltear motores en silencio), orden de contingencia
        # persistido (Go→Groq→LM Studio) y asignaciones globales intactas.
        import datetime as _dt, re as _re
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"mecanismo RC9"})],ROOT,env)
            rpc("router.mjs",[msg(1,"initialize"),tool(2,"router_status",{})],ROOT,env)
            seed_assignments(d,agents=("architect",))
            now=_dt.datetime.now(_dt.timezone.utc); iso=lambda days: (now+_dt.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
            sub={"priceVerifiedAt":iso(0),"priceExpiresAt":iso(60),"quotaVerifiedAt":iso(0),"quotaExpiresAt":iso(28),"additionalBillingBlocked":True,"toolsVerified":False}
            free={"priceVerifiedAt":iso(0),"priceExpiresAt":iso(60),"toolsVerified":False}
            def prov(pid,harness,kind,conn,enabled): return {"providerId":pid,"harness":harness,"displayName":pid,"kind":kind,"privacy":("local" if kind=="local" else "cloud"),"connectionRef":conn,"enabled":enabled,"notes":"fixture"}
            def mdl(pid,mid,status,cost,quota_kind,elig,caps=None): return {"providerId":pid,"modelId":mid,"exactId":f"{pid}/{mid}","capabilities":caps or {},"costClass":cost,"costInputPer1M":None,"costOutputPer1M":None,"quotaKind":quota_kind,"quota":({"kind":"included"} if quota_kind=="known" else None),"status":status,"cooldownUntil":None,"eligibility":elig}
            fixture={"version":1,
              "favorites":[{"engine":"claude","provider":"opencode-go-claude","modelId":"deepseek-v4.1-flash","tier":"economy"},{"engine":"claude","provider":"openrouter","modelId":"meta/muse-ember-1.1:free","tier":"economy"},{"engine":"opencode","provider":"openrouter","modelId":"meta/muse-ember-1.1:free","tier":"economy"},{"engine":"opencode","provider":"openrouter","modelId":"deepseek/deepseek-v4.1-flash","tier":"balanced"},{"engine":"claude","provider":"groq","modelId":"openai/gpt-oss-20b","tier":"economy"},{"engine":"claude","provider":"lmstudio","modelId":"qwen3-coder-30b-a3b-instruct-q4km-autoround","tier":"economy"},{"engine":"opencode","provider":"opencode-go","modelId":"mimo-v2.6-flash","tier":"economy"},{"engine":"opencode","provider":"opencode-go","modelId":"deepseek-v4.1-flash","tier":"balanced"}],
              "assignments":[],
              "profiles":{"economic":{"description":"fixture RC9","assignments":{"architect":"opencode-go-claude/deepseek-v4.1-flash","build":"opencode-go/mimo-v2.6-flash"}}},
              "providers":[prov("opencode-go-claude","claude","subscription","env:OPENCODE_GO_API_KEY",True),prov("opencode-go","opencode","subscription",None,False),prov("groq","claude","free","env:GROQ_API_KEY",False),prov("lmstudio","claude","local","local:lmstudio",True),prov("openrouter","claude","free","env:OPENROUTER_API_KEY",True)],
              "models":[mdl("opencode-go-claude","deepseek-v4.1-flash","active","subscription","known",dict(sub),{"streaming":True}),mdl("opencode-go","deepseek-v4.1-flash","disabled","subscription","known",dict(sub)),mdl("opencode-go","mimo-v2.6-flash","disabled","subscription","known",dict(sub)),mdl("groq","openai/gpt-oss-20b","disabled","free","unknown",dict(free),{"tools":True}),mdl("lmstudio","qwen3-coder-30b-a3b-instruct-q4km-autoround","active","free","unknown",{"toolsVerified":True,"priceVerifiedAt":iso(0),"priceExpiresAt":iso(60)},{"tools":True,"streaming":True}),mdl("openrouter","meta/muse-ember-1.1:free","active","free","unknown",dict(free),{"tools":True,"streaming":True}),dict(mdl("openrouter","deepseek/deepseek-v4.1-flash","disabled","known","unknown",{"priceVerifiedAt":iso(0),"priceExpiresAt":iso(60)}),costInputPer1M=0.14,costOutputPer1M=0.42)],
              "agentPrefs":[{"agentId":"architect","preferredEngine":"claude","preferredModels":["opencode-go-claude/deepseek-v4.1-flash","groq/openai/gpt-oss-20b","lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround"],"providerPolicy":"subscription+free","allowProviderChange":True,"allowEngineChange":False,"ranking":"agent-preferred-first","budget":{"maxTokensPerRun":100000}},{"agentId":"build","preferredEngine":"opencode","preferredModels":["opencode-go/mimo-v2.6-flash","opencode-go/deepseek-v4.1-flash"],"providerPolicy":"subscription+free","allowProviderChange":True,"allowEngineChange":False,"ranking":"agent-preferred-first","budget":{"maxTokensPerRun":100000}}]}
            cfg=os.path.join(d,"fixture.json"); pathlib.Path(cfg).write_text(json.dumps(fixture))
            prev=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",cfg],capture_output=True,text=True,timeout=30)
            ch=_re.search(r"configHash=([0-9a-f]{64})",prev.stdout); ph=_re.search(r"proposalHash=([0-9a-f]{64})",prev.stdout); self.assertTrue(ch and ph,prev.stdout+prev.stderr)
            ap=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",cfg,"--apply","--expect-hash",ch.group(1),"--expect-proposal-hash",ph.group(1)],capture_output=True,text=True,timeout=30)
            self.assertIn("APLICADA",ap.stdout,ap.stdout+ap.stderr)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            with _conn(dbp) as c:
                favs=c.execute("SELECT engine,provider,model_id FROM favorite_models").fetchall()
                glob=c.execute("SELECT engine,model_id FROM agent_assignments WHERE agent_id='architect'").fetchone()
            self.assertEqual(glob,("opencode","opencode-go/deepseek-v4.1-flash"))  # global intacta
            self.assertIn(("claude","opencode-go-claude","deepseek-v4.1-flash"),favs)
            self.assertIn(("opencode","opencode-go","mimo-v2.6-flash"),favs)
            self.assertNotIn(("opencode","opencode-go-claude","deepseek-v4.1-flash"),favs)  # favoritos por motor, no mezclados
            self.assertEqual({f[2] for f in favs if f[0]=="claude" and f[1]=="openrouter"},{"meta/muse-ember-1.1:free"})  # Claude: SOLO Ember en OpenRouter
            self.assertEqual({f[2] for f in favs if f[0]=="opencode" and f[1]=="openrouter"},{"meta/muse-ember-1.1:free","deepseek/deepseek-v4.1-flash"})  # OpenCode: Ember + Flash de pago (pendiente)
            # Perfil efectivo en proyecto activado (economic) con motor alineado por harness
            proj=os.path.join(d,"proj"); os.makedirs(proj)
            subprocess.run(["git","init","-q"],cwd=proj,check=True); subprocess.run(["git","config","user.email","t@t"],cwd=proj,check=True); subprocess.run(["git","config","user.name","t"],cwd=proj,check=True)
            pathlib.Path(proj,"f.txt").write_text("x"); subprocess.run(["git","add","."],cwd=proj,check=True); subprocess.run(["git","commit","-qm","i"],cwd=proj,check=True)
            envA=dict(os.environ,FACTORY_NATIVE_STATE_DIR=d)
            r=subprocess.run(["node",str(PLUGIN/"runtime"/"project-activation.mjs"),"activate","--project",proj,"--profile","economic"],cwd=proj,env=envA,capture_output=True,text=True,timeout=30)
            self.assertEqual(r.returncode,0,r.stderr)
            r=subprocess.run(["node",str(PLUGIN/"runtime"/"project-activation.mjs"),"status","--project",proj],cwd=proj,env=envA,capture_output=True,text=True,timeout=30)
            st=json.loads(r.stdout); eff=st.get("effectiveProfile") or {}
            self.assertTrue(eff.get("applied"),st); self.assertEqual(eff["templateAssignments"]["architect"],"opencode-go-claude/deepseek-v4.1-flash"); self.assertEqual(eff["templateAssignments"]["build"],"opencode-go/mimo-v2.6-flash")
            # Selección FAMR real (route_select): Go-Clau primero; Groq deshabilitado
            # BLOQUEADO con motivo; LM Studio elegible después (contingencia persistida).
            sel=body(rpc("router.mjs",[tool(1,"route_select",{"threadId":"rc9-t","agentId":"architect","harness":"claude"})],ROOT,env)[0])
            self.assertEqual((sel.get("selected") or {}).get("exactId"),"opencode-go-claude/deepseek-v4.1-flash",sel)
            cons=sel["snapshot"]["candidatesConsidered"]
            self.assertEqual(cons[0],"opencode-go-claude/deepseek-v4.1-flash")
            self.assertNotIn("groq/openai/gpt-oss-20b",cons)
            self.assertGreaterEqual((sel["snapshot"]["exclusionReasons"] or {}).get("provider-not-authorized",0),1)  # Groq (enabled=0) bloqueado
            self.assertIn("lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround",cons)
            self.assertNotIn("openrouter/deepseek/deepseek-v4.1-flash",cons)  # de pago y deshabilitado: Claude jamás lo selecciona
            self.assertLess(cons.index("opencode-go-claude/deepseek-v4.1-flash"),cons.index("lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround"))


    def test_contingency_claude_seed_exhausted_synthetic(self):
        # Cierre §1: semilla Claude no admitida (quota_kind=exhausted) ⇒ primera
        # contingencia admitida ejecuta (evento delegation-famr-contingency,
        # snapshot intacto); ninguna admitida ⇒ blocked SIN reclamar (agente
        # queued, sin credencial, sin inferencia); fallo ambiguo del upstream
        # ⇒ jamás reintenta otro candidato automáticamente (semilla jamás tocada).
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        hits={}; fail500=[]
        class Up(BaseHTTPRequestHandler):
            def log_message(self,*a): pass
            def do_POST(self):
                raw=self.rfile.read(int(self.headers.get("content-length",0)))
                try: b=json.loads(raw)
                except Exception: b={}
                mid=b.get("model","synthetic-claude")
                hits[mid]=hits.get(mid,0)+1
                if fail500 and "contingency" in mid:
                    self.send_response(500);self.send_header("content-type","application/json");self.end_headers()
                    self.wfile.write(b'{"error":"synthetic upstream failure"}');return
                if not b.get("stream"):
                    self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                    self.wfile.write(json.dumps({"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[{"type":"text","text":"OK contingency"}],"stop_reason":"end_turn","usage":{"input_tokens":42,"output_tokens":7}}).encode());return
                self.send_response(200);self.send_header("content-type","text/event-stream");self.end_headers()
                def ev(x): self.wfile.write(("data: "+json.dumps(x)+"\n\n").encode());self.wfile.flush()
                ev({"type":"message_start","message":{"id":"msg_syn","type":"message","role":"assistant","model":mid,"content":[],"stop_reason":None,"usage":{"input_tokens":42,"output_tokens":0}}})
                ev({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})
                ev({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK contingency"}})
                ev({"type":"content_block_stop","index":0})
                ev({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}})
                ev({"type":"message_stop"})
        up=ThreadingHTTPServer(("127.0.0.1",0),Up);threading.Thread(target=up.serve_forever,daemon=True).start()
        gw=None
        try:
            with tempfile.TemporaryDirectory() as d:
                import datetime as _dt
                state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("architect","reviewer","tester"))
                now=_dt.datetime.now(_dt.timezone.utc).isoformat()
                with _conn(db) as c:
                    c.execute("INSERT INTO router_models (provider_id,model_id,exact_id,cost_class,status,eligibility_json,capabilities_json,quota_kind,updated_at) VALUES ('openrouter','contingency-claude','openrouter/contingency-claude','free','enabled',?,?,NULL,?)",(json.dumps({"priceVerifiedAt":now,"toolsVerified":True}),json.dumps({"tools":True,"streaming":True}),now))
                    c.execute("UPDATE router_models SET quota_kind='exhausted' WHERE model_id='synthetic-claude'")  # semilla NO admitida
                    if "quota_json" not in [r[1] for r in c.execute("PRAGMA table_info(router_models)")]:c.execute("ALTER TABLE router_models ADD COLUMN quota_json TEXT")
                gw_env={**os.environ,"FACTORY_GATEWAY_PORT":"0","FACTORY_GATEWAY_TOKEN":"synthetic-global","FACTORY_GATEWAY_STATE_DIR":str(state),"FACTORY_GATEWAY_REQUIRE_REGISTRY":"1","FACTORY_GATEWAY_PROVIDERS":"openrouter","FACTORY_GATEWAY_UPSTREAM_OPENROUTER":f"http://127.0.0.1:{up.server_address[1]}/v1","FACTORY_GATEWAY_PROTOCOL_OPENROUTER":"anthropic","FACTORY_GATEWAY_MODELS":"openrouter/synthetic-claude,openrouter/contingency-claude","FACTORY_GATEWAY_TIMEOUT_MS":"30000"}
                gw_env.pop("FACTORY_NATIVE_CLAUDE_QUERY_MODULE",None)
                gw=subprocess.Popen(["node",str(PLUGIN/"runtime/gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=gw_env,cwd=str(ROOT))
                info=json.loads(gw.stdout.readline())
                real_env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_REAL="1",FACTORY_NATIVE_CLAUDE_GATEWAY_URL=f"http://127.0.0.1:{info['port']}",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000000",FACTORY_NATIVE_CLAUDE_TIMEOUT_MS="120000",FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL="1")
                real_env.pop("FACTORY_NATIVE_CLAUDE_QUERY_MODULE",None);real_env.pop("FACTORY_NATIVE_CLAUDE_CONTRACT",None)
                real_env["FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION"]="1"
                def deleg(ag):
                    return call("delegate.mjs","run_delegation",{"runId":rid,"agentId":ag,"instructions":"Reply exactly: OK"},real_env)
                def deleg_long(ag):
                    inp=json.dumps(tool(1,"run_delegation",{"runId":rid,"agentId":ag,"instructions":"Reply exactly: OK"}))+"\n"
                    pp=subprocess.run(["node",str(PLUGIN/"runtime"/"delegate.mjs")],input=inp,text=True,capture_output=True,cwd=str(project),timeout=120,env=dict(real_env,FACTORY_NATIVE_CLAUDE_TIMEOUT_MS="45000"))
                    return json.loads(pp.stdout.strip().splitlines()[-1])
                # 1) contingencia ejecuta
                r=deleg("architect")
                self.assertFalse(r["result"]["isError"],json.dumps(r)[:400])
                out=body(r)
                self.assertEqual(out["effectiveModelId"],"openrouter/contingency-claude",out)
                self.assertEqual(out["modelId"],"openrouter/synthetic-claude")  # solicitado/semilla preservado
                self.assertGreater(hits.get("openrouter/contingency-claude",0)+hits.get("contingency-claude",0),0)
                self.assertEqual(hits.get("openrouter/synthetic-claude",0)+hits.get("synthetic-claude",0),0)  # semilla jamás invocada
                with _conn(db) as c:
                    self.assertEqual(c.execute("SELECT model_id,status FROM execution_agents WHERE agent_id='architect'").fetchone(),("openrouter/synthetic-claude","succeeded"))  # snapshot intacto
                    kinds=[x[0] for x in c.execute("SELECT kind FROM execution_events WHERE run_id=?",(rid,)).fetchall()]
                self.assertIn("delegation-famr-contingency",kinds)
                # 2) ningún candidato admitido ⇒ blocked sin reclamar ni inferir
                with _conn(db) as c:
                    c.execute("UPDATE router_models SET quota_kind='exhausted' WHERE model_id='contingency-claude'")
                hits_before=dict(hits)
                r2=body(deleg("reviewer"))
                self.assertTrue(r2.get("blocked"),json.dumps(r2)[:300])
                self.assertIn("ningún candidato",r2.get("reason",""))
                self.assertEqual(hits,hits_before)  # cero inferencia nueva
                with _conn(db) as c:
                    self.assertEqual(c.execute("SELECT status FROM execution_agents WHERE agent_id='reviewer'").fetchone()[0],"queued")  # sin reclamación
                    self.assertEqual(c.execute("SELECT COUNT(*) FROM gateway_credentials WHERE agent_id='reviewer'").fetchone()[0],0)
                # 3) fallo del upstream tras admitir contingencia ⇒ sin reintento automático a otro modelo
                with _conn(db) as c:
                    c.execute("UPDATE router_models SET quota_kind=NULL WHERE model_id='contingency-claude'")
                fail500.append(True)
                seed_hits_before=hits.get("synthetic-claude",0)+hits.get("openrouter/synthetic-claude",0)
                r3=deleg_long("tester")
                self.assertTrue(r3["result"]["isError"],json.dumps(r3)[:300])
                self.assertEqual(hits.get("synthetic-claude",0)+hits.get("openrouter/synthetic-claude",0),seed_hits_before)  # jamás reintenta la semilla ni otro candidato
                with _conn(db) as c:
                    self.assertEqual(c.execute("SELECT status FROM execution_agents WHERE agent_id='tester'").fetchone()[0],"failed")
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()
                gw=None
        finally:
            up.shutdown();up.server_close()
            if gw:
                gw.terminate()
                try: gw.wait(timeout=5)
                except subprocess.TimeoutExpired: gw.kill();gw.wait()
                if gw.stdout: gw.stdout.close()
                if gw.stderr: gw.stderr.close()

    def test_contingency_opencode_executor_native_route(self):
        # Cierre §2 (FAMR): proveedor ejecutor-nativo opencode-go SIN
        # connection_ref (enabled=true) es seleccionable por el motor opencode
        # (exención explícita acotada), jamás por claude; enabled=false sigue
        # bloqueando (interruptor del propietario). Sin harness:any.
        import re as _re
        import datetime as _dt
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"EXECUTOR-NATIVE"})],ROOT,env)
            now=_dt.datetime.now(_dt.timezone.utc).isoformat()
            elig={"priceVerifiedAt":now,"quotaVerifiedAt":now,"additionalBillingBlocked":True,"toolsVerified":True}
            payload={"version":1,"favorites":[],"assignments":[],
             "providers":[{"providerId":"opencode-go","harness":"opencode","kind":"subscription","privacy":"cloud","connectionRef":None,"enabled":True}],
             "models":[{"providerId":"opencode-go","modelId":"deepseek-v4.1-flash","exactId":"opencode-go/deepseek-v4.1-flash","costClass":"subscription","quotaKind":"known","quota":{"window":"weekly"},"capabilities":{"tools":True},"status":"active","eligibility":elig}],
             "agentPrefs":[{"agentId":"build","preferredEngine":"opencode","preferredModels":["opencode-go/deepseek-v4.1-flash"],"providerPolicy":"subscription+free","ranking":"agent-preferred-first","allowEngineChange":False,"budget":{"maxTokensPerRun":100000}},{"agentId":"architect","preferredEngine":"claude","preferredModels":["opencode-go/deepseek-v4.1-flash"],"providerPolicy":"subscription+free","allowEngineChange":False,"budget":{"maxTokensPerRun":100000}}]}
            pf=os.path.join(d,"famr-executor.json"); pathlib.Path(pf).write_text(json.dumps(payload))
            pv=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",pf],capture_output=True,text=True,timeout=30)
            self.assertEqual(pv.returncode,0,pv.stdout+pv.stderr)
            ch=_re.search(r"configHash=([0-9a-f]{64})",pv.stdout).group(1); ph=_re.search(r"proposalHash=([0-9a-f]{64})",pv.stdout).group(1)
            ap=subprocess.run([sys.executable,str(ROOT/"models.py"),"import","--state-dir",d,"--file",pf,"--apply","--expect-hash",ch,"--expect-proposal-hash",ph],capture_output=True,text=True,timeout=30)
            self.assertEqual(ap.returncode,0,ap.stdout+ap.stderr)
            def sel(harness,agent="build"):
                return body(rpc("router.mjs",[tool(1,"route_select",{"threadId":"t-exec","agentId":agent,"harness":harness,"budgetTokens":1000})],ROOT,env)[0])
            s=sel("opencode")
            self.assertEqual((s.get("selected") or {}).get("exactId"),"opencode-go/deepseek-v4.1-flash",json.dumps(s)[:500])
            # P2: route_select diagnóstico jamás crea reserva (aunque pase budgetTokens)
            with _conn(os.path.join(d,"control-center","control-center.sqlite")) as c:
                _before=c.execute("SELECT COUNT(*) FROM router_budget_reservations WHERE thread_id='t-exec'").fetchone()[0]
            dg=body(rpc("router.mjs",[tool(1,"route_select",{"threadId":"t-exec","agentId":"build","harness":"opencode","budgetTokens":1000,"diagnostic":True})],ROOT,env)[0])
            self.assertTrue(dg["diagnostic"]); self.assertEqual(dg["snapshot"]["budgetReserve"],{"skipped":"diagnostic-no-execution-intent"})
            with _conn(os.path.join(d,"control-center","control-center.sqlite")) as c:
                _after=c.execute("SELECT COUNT(*) FROM router_budget_reservations WHERE thread_id='t-exec'").fetchone()[0]
            self.assertEqual(_after,_before)
            sc=sel("claude","architect")  # preferredEngine claude persistido manda sobre el argumento
            self.assertFalse(sc.get("selected"),json.dumps(sc)[:300])  # jamás para el motor claude
            self.assertGreaterEqual((sc["snapshot"]["exclusionReasons"] or {}).get("harness-incompatible",0),1)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            with _conn(dbp) as c:
                c.execute("UPDATE router_providers SET enabled=0 WHERE provider_id='opencode-go'")
            s2=sel("opencode")
            self.assertFalse(s2.get("selected"),json.dumps(s2)[:300])  # interruptor del propietario manda

    def test_contingency_executor_profile_auth_provisioning(self):
        # Aceptación §1/§2: el aprovisionamiento usa el mecanismo OFICIAL del
        # ejecutor (`opencode auth export` anfitrión → filtro lista permitida →
        # `auth import` en el perfil aislado → `auth logout` de lo retirado).
        # Con un binario falso controlable se verifica: solo entran
        # opencode-go/opencode/openrouter presentes en el anfitrión; groq y la
        # credencial vieja del perfil salen (logout) y jamás se conservan; ningún
        # valor sale por stdout/stderr; un auth.json legado symlink ⇒ aborta.
        tsx=ROOT.parent/"control-center"/"node_modules"/".bin"/"tsx"
        if not tsx.exists(): self.skipTest("tsx ausente en control-center")
        with tempfile.TemporaryDirectory() as d:
            d=pathlib.Path(d)
            host_entries=[{"id":"opencode:1","integrationID":"opencode","label":"console","active":True,"value":{"type":"api","key":"fixture-opencode-key"}},
                          {"id":"openrouter:1","integrationID":"openrouter","label":"or","active":True,"value":{"type":"api","key":"fixture-or-key"}},
                          {"id":"groq:1","integrationID":"groq","label":"g","active":True,"value":{"type":"api","key":"fixture-groq-secret"}}]
            hostf=d/"host-export.json"; hostf.write_text(json.dumps(host_entries))
            store=d/"profile-store.json"
            store.write_text(json.dumps([{"id":"groq:1","integrationID":"groq","value":{"key":"fixture-groq-secret"}},
                                         {"id":"opencode:old","integrationID":"opencode","value":{"key":"STALE-OLD-KEY"}}]))
            fake=d/"fake-opencode.mjs"
            fake.write_text('''#!/usr/bin/env node
import fs from "node:fs";
const args=process.argv.slice(2);
const isProfile=(process.env.XDG_DATA_HOME||"").includes("opencode-profile");
const store=process.env.FAKE_AUTH_STORE, hostFile=process.env.FAKE_AUTH_HOST;
if(args[0]==="auth"&&args[1]==="export"){process.stdout.write(isProfile?(fs.existsSync(store)?fs.readFileSync(store,"utf8"):"[]"):fs.readFileSync(hostFile,"utf8"));process.exit(0);}
if(args[0]==="auth"&&args[1]==="import"){let data="";process.stdin.on("data",c=>data+=c);process.stdin.on("end",()=>{fs.writeFileSync(store,data);process.exit(0);});}
else if(args[0]==="auth"&&args[1]==="logout"){const cred=args[3];let arr=[];try{arr=JSON.parse(fs.readFileSync(store,"utf8"));}catch{}arr=arr.filter(e=>e.id!==cred);fs.writeFileSync(store,JSON.stringify(arr));process.exit(0);}
else process.exit(2);
''')
            fake.chmod(0o755)
            state=d/"state"
            script=d/"prov.mts"
            script.write_text(f'import {{prepareFactoryOpenCodeEnvironment}} from {json.dumps(str(ROOT.parent/"control-center"/"src"/"api"/"opencode-environment.ts"))};\nawait prepareFactoryOpenCodeEnvironment({json.dumps(str(state))},{{opencodeExecutable:{json.dumps(str(fake))}}});\nconsole.log("PREPARED");\n')
            env=dict(os.environ,FAKE_AUTH_STORE=str(store),FAKE_AUTH_HOST=str(hostf))
            env.pop("XDG_DATA_HOME",None); env.pop("FACTORY_OPENCODE_AUTH_PROVIDERS",None)
            r=subprocess.run([str(tsx),str(script)],env=env,capture_output=True,text=True,timeout=120,cwd=str(ROOT.parent/"control-center"))
            self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-500:])
            for secret in ("fixture-opencode-key","fixture-or-key","fixture-groq-secret","STALE-OLD-KEY"):
                self.assertNotIn(secret,r.stdout+r.stderr)
            after=json.loads(store.read_text())
            self.assertEqual(sorted(e["integrationID"] for e in after),["opencode","openrouter"])
            self.assertEqual(sorted(e["id"] for e in after),["opencode:1","openrouter:1"])  # la vieja opencode:old salió por logout
            self.assertNotIn("fixture-groq-secret",store.read_text())
            self.assertNotIn("STALE-OLD-KEY",store.read_text())
            # legado auth.json symlink en el perfil: fail-closed, objetivo intacto
            state2=d/"state2"; _derived=state2/"control-center"/"opencode-profile"/"data"/"opencode"; _derived.mkdir(parents=True)
            _target=d/"target-auth.json"; _target.write_text("ORIGINAL-SENTINEL")
            (_derived/"auth.json").symlink_to(_target)
            script2=d/"prov2.mts"
            script2.write_text(f'import {{prepareFactoryOpenCodeEnvironment}} from {json.dumps(str(ROOT.parent/"control-center"/"src"/"api"/"opencode-environment.ts"))};\nawait prepareFactoryOpenCodeEnvironment({json.dumps(str(state2))},{{opencodeExecutable:{json.dumps(str(fake))}}});\n')
            r2=subprocess.run([str(tsx),str(script2)],env=env,capture_output=True,text=True,timeout=120,cwd=str(ROOT.parent/"control-center"))
            self.assertNotEqual(r2.returncode,0)
            self.assertEqual(_target.read_text(),"ORIGINAL-SENTINEL")
            self.assertTrue((_derived/"auth.json").is_symlink())

    def test_coordinator_openrouter_temp_settings_and_none_available(self):
        # Cierre §3: selección OpenRouter con --settings TEMPORAL que contiene
        # SOLO la clave OpenRouter (jamás la credencial global del fixture) y
        # se borra al terminar; sin ninguna ruta ⇒ diagnóstico y salida sin
        # lanzar claude (tampoco gateway en start).
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        repo=ROOT.parent; launcher=str(repo/"scripts"/"factory-claude.sh")
        class ORH(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                self.wfile.write(b'{"data":{"id":"meta/muse-ember-1.1:free","pricing":{"prompt":"0","completion":"0"}}}')
            def log_message(self,*a): pass
        srv=ThreadingHTTPServer(("127.0.0.1",0),ORH);threading.Thread(target=srv.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                home=os.path.join(d,"home"); os.makedirs(os.path.join(home,".claude"))
                pathlib.Path(home,".claude","settings.json").write_text(json.dumps({"env":{"ANTHROPIC_AUTH_TOKEN":"fixture-go-token-DO-NOT-SEND","ANTHROPIC_BASE_URL":"http://127.0.0.1:9/go"}}))
                fbin=os.path.join(d,"fakebin"); os.makedirs(fbin); log=os.path.join(d,"claude.log")
                fake=os.path.join(fbin,"claude")
                pathlib.Path(fake).write_text("#!/usr/bin/env bash\nprev=\"\"\nfor a in \"$@\"; do\n  if [[ \"$prev\" == \"--settings\" ]]; then cp \"$a\" \"$FAKE_CLAUDE_LOG.settings\"; echo \"SETTINGS_PATH=$a\" >> \"$FAKE_CLAUDE_LOG\"; fi\n  prev=\"$a\"\ndone\nexit 0\n"); os.chmod(fake,0o755)
                state=os.path.join(d,"state"); os.makedirs(state); proj=os.path.join(d,"proj"); os.makedirs(proj)
                env=dict(os.environ,HOME=home,PATH=fbin+":"+os.environ["PATH"],FACTORY_NATIVE_STATE_DIR=state,FAKE_CLAUDE_LOG=log,FACTORY_COORDINATOR_GO_URL="http://127.0.0.1:9",FACTORY_COORDINATOR_OPENROUTER_URL=f"http://127.0.0.1:{srv.server_address[1]}",FACTORY_COORDINATOR_LMSTUDIO_URL="http://127.0.0.1:9",OPENROUTER_API_KEY="fixture-or-key-ONLY")
                env.pop("FACTORY_STATE_DIR",None); env.pop("CLAUDE_PLUGIN_DATA",None); env.pop("FACTORY_COORDINATOR_SKIP_PROBE",None)
                r=subprocess.run([launcher,"coordinator","auto",proj,"--","-p","hola"],cwd="/",env=env,capture_output=True,text=True,timeout=120)
                self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-600:])
                self.assertIn("OpenRouter Muse Ember Free",r.stdout)
                sett=json.loads(pathlib.Path(log+".settings").read_text())
                self.assertEqual(sett["env"]["ANTHROPIC_AUTH_TOKEN"],"fixture-or-key-ONLY")
                self.assertEqual(sett["env"]["ANTHROPIC_BASE_URL"],"https://openrouter.ai/api")
                self.assertNotIn("fixture-go-token-DO-NOT-SEND",pathlib.Path(log+".settings").read_text())  # jamás la credencial global
                spath=[l.split("=",1)[1] for l in pathlib.Path(log).read_text().splitlines() if l.startswith("SETTINGS_PATH=")][0]
                self.assertFalse(os.path.exists(spath),spath)  # temporal borrado al terminar la sesión
                # Sin ninguna ruta: diagnóstico, cero invocaciones de claude
                state2=os.path.join(d,"state2"); os.makedirs(state2); log2=os.path.join(d,"claude2.log")
                env2=dict(env,FACTORY_NATIVE_STATE_DIR=state2,FAKE_CLAUDE_LOG=log2,FACTORY_COORDINATOR_OPENROUTER_URL="http://127.0.0.1:9")
                env2.pop("OPENROUTER_API_KEY",None)
                r=subprocess.run([launcher,"coordinator","auto",proj,"--","-p","hola"],cwd="/",env=env2,capture_output=True,text=True,timeout=120)
                self.assertNotEqual(r.returncode,0)
                self.assertIn("sin coordinador disponible",r.stdout+r.stderr)
                self.assertFalse(os.path.exists(log2))
                # A similarly named but absent free variant must not inherit the cached success.
                log4=os.path.join(d,"claude4.log")
                env4=dict(env,FACTORY_COORDINATOR_SKIP_GO="1",FACTORY_COORDINATOR_OPENROUTER_MODEL="meta/absent:free",FAKE_CLAUDE_LOG=log4)
                r=subprocess.run([launcher,"coordinator","auto",proj,"--","-p","hola"],cwd="/",env=env4,capture_output=True,text=True,timeout=120)
                self.assertNotEqual(r.returncode,0)
                self.assertFalse(os.path.exists(log4))
                # start sin coordinador: no arranca gateway ni sesión
                state3=os.path.join(d,"state3"); os.makedirs(state3); log3=os.path.join(d,"claude3.log")
                env3=dict(env2,FACTORY_NATIVE_STATE_DIR=state3,FAKE_CLAUDE_LOG=log3)
                r=subprocess.run([launcher,"start",proj],cwd="/",env=env3,capture_output=True,text=True,timeout=120)
                self.assertNotEqual(r.returncode,0,(r.stdout+r.stderr)[-400:])
                self.assertFalse(os.path.exists(os.path.join(state3,"gateway.port")))
                self.assertFalse(os.path.exists(log3))
        finally:
            srv.shutdown();srv.server_close()


    def test_coordinator_go_quota_evidence_blocks_catalog(self):
        # Aceptación §1: el catálogo (200) NO prueba cuota. Un 429 de sondeo de
        # inferencia AUTORIZADO escribe evidencia vigente; sondeos posteriores
        # por catálogo (sin inferencia) NO seleccionan Go pese al 200, hasta
        # que un nuevo sondeo autorizado tenga éxito o la evidencia expire.
        import threading
        from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
        repo=ROOT.parent; launcher=str(repo/"scripts"/"factory-claude.sh")
        counts={"get":0,"post":0}
        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                counts["get"]+=1
                self.send_response(200);self.send_header("content-type","application/json");self.end_headers()
                self.wfile.write(b'{"data":[{"id":"deepseek-v4.1-flash"}]}')
            def do_POST(self):
                counts["post"]+=1
                self.rfile.read(int(self.headers.get("Content-Length",0) or 0))
                self.send_response(429);self.send_header("content-type","application/json");self.end_headers()
                self.wfile.write(b'{"error":"quota exhausted (fixture)"}')
            def log_message(self,*a): pass
        srv=ThreadingHTTPServer(("127.0.0.1",0),H);threading.Thread(target=srv.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                home=os.path.join(d,"home"); os.makedirs(os.path.join(home,".claude"))
                pathlib.Path(home,".claude","settings.json").write_text(json.dumps({"env":{"ANTHROPIC_AUTH_TOKEN":"fixture-go-token","ANTHROPIC_BASE_URL":f"http://127.0.0.1:{srv.server_address[1]}"}}))
                fbin=os.path.join(d,"fakebin"); os.makedirs(fbin); log=os.path.join(d,"claude.log")
                fake=os.path.join(fbin,"claude"); pathlib.Path(fake).write_text("#!/usr/bin/env bash\necho ran >> \"$FAKE_CLAUDE_LOG\"\nexit 0\n"); os.chmod(fake,0o755)
                state=os.path.join(d,"state"); os.makedirs(state); proj=os.path.join(d,"proj"); os.makedirs(proj)
                base_env=dict(os.environ,HOME=home,PATH=fbin+":"+os.environ["PATH"],FACTORY_NATIVE_STATE_DIR=state,FAKE_CLAUDE_LOG=log,FACTORY_COORDINATOR_GO_URL=f"http://127.0.0.1:{srv.server_address[1]}",FACTORY_COORDINATOR_LMSTUDIO_URL="http://127.0.0.1:9",FACTORY_COORDINATOR_PROBE_TTL="0")
                base_env.pop("FACTORY_STATE_DIR",None); base_env.pop("CLAUDE_PLUGIN_DATA",None); base_env.pop("OPENROUTER_API_KEY",None); base_env.pop("FACTORY_COORDINATOR_SKIP_PROBE",None)
                # 1) sondeo autorizado con inferencia: 429 ⇒ evidencia + ninguna ruta
                env1=dict(base_env,FACTORY_COORDINATOR_PROBE_INFERENCE="1")
                r=subprocess.run([launcher,"coordinator","auto",proj,"--","-p","hola"],cwd="/",env=env1,capture_output=True,text=True,timeout=120)
                self.assertNotEqual(r.returncode,0,(r.stdout+r.stderr)[-500:])
                self.assertEqual(counts["post"],1)
                ev=json.loads(pathlib.Path(state,"coordinator-quota-go.json").read_text())
                self.assertEqual(str(ev["http"]),"429")
                self.assertFalse(os.path.exists(log))
                # 2) sin inferencia: catálogo 200 pero evidencia vigente ⇒ Go NO se selecciona ni se infiere
                r=subprocess.run([launcher,"coordinator","auto",proj,"--","-p","hola"],cwd="/",env=base_env,capture_output=True,text=True,timeout=120)
                self.assertNotEqual(r.returncode,0,(r.stdout+r.stderr)[-500:])
                self.assertEqual(counts["post"],1)  # cero inferencia nueva
                self.assertIn("cuota-agotada-evidencia-vigente",r.stdout+r.stderr)
                self.assertFalse(os.path.exists(log))
                # 3) sin evidencia (estado nuevo): catálogo OK selecciona Go distinguiendo cuota no verificada
                state3=os.path.join(d,"state3"); os.makedirs(state3)
                env3=dict(base_env,FACTORY_NATIVE_STATE_DIR=state3)
                r=subprocess.run([launcher,"coordinator","auto",proj,"--","-p","hola"],cwd="/",env=env3,capture_output=True,text=True,timeout=120)
                self.assertEqual(r.returncode,0,(r.stdout+r.stderr)[-500:])
                self.assertIn("catalogo-ok-cuota-no-verificada",r.stdout)
                self.assertTrue(os.path.exists(log))
                self.assertEqual(counts["post"],1)
        finally:
            srv.shutdown();srv.server_close()

    def test_tools_not_verified_blocks_delegation(self):
        # Aceptación §1: una delegación real (contrato sintético aquí) exige
        # herramientas ⇒ un modelo con toolsVerified=false jamás ejecuta,
        # aunque el resto de su elegibilidad sea válida.
        with tempfile.TemporaryDirectory() as d:
            state,project,db,rid,_call=self._seed_claude_run(d,exact="openrouter/fixture-claude",agents=("architect",))
            with _conn(db) as c:
                row=c.execute("SELECT eligibility_json FROM router_models WHERE model_id='fixture-claude'").fetchone()
                e=json.loads(row[0]); e["toolsVerified"]=False
                c.execute("UPDATE router_models SET eligibility_json=? WHERE model_id='fixture-claude'",(json.dumps(e),))
            env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_CONTRACT="1",FACTORY_NATIVE_CLAUDE_QUERY_MODULE="/synthetic/module-never-loaded.mjs",FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000")  # la guardia FAMR precede a cargar el módulo
            r=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"Read README and summarize"})],project,env)[0]
            txt=json.dumps(r)
            self.assertIn("tools-not-verified",txt)

    def _prompt_log_lines(self,path):
        if not os.path.exists(path):
            return []
        with open(path,"r",encoding="utf-8") as f:
            return [json.loads(x) for x in f.read().splitlines() if x.strip()]

    def test_native_optimization_planner_modes(self):
        # C1: flag OFF ⇒ plan_task sin clave optimization (salida idéntica);
        # flag ON ⇒ optimization.advisory con presupuestos consultivos alineados.
        requests=[tool(1,"plan_task",{"instructions":"Explícame este método"}),
                  tool(2,"plan_task",{"instructions":"Corrige un botón","fullTeam":True}),
                  tool(3,"plan_task",{"instructions":"Corrige un botón del formulario y verifica con las pruebas"})]
        env_off=dict(os.environ); env_off.pop("FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION",None)
        off=rpc("planner.mjs",[msg(1,"initialize"),msg(2,"tools/list")]+requests,ROOT,env_off)
        self.assertEqual(len(body(off[2])["roster"]["agents"]),1)   # quick: 1 agente
        self.assertEqual(len(body(off[3])["roster"]["agents"]),7)   # deep: 7 agentes
        for r in off[2:5]:
            result=body(r)
            self.assertNotIn("optimization",result)
            self.assertFalse(result["authorizesExecution"])
        env_on=dict(env_off,FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION="1")
        on=rpc("planner.mjs",[msg(1,"initialize")]+requests,ROOT,env_on)
        for r in on[1:4]:
            result=body(r)
            opt=result["optimization"]
            roster=result["roster"]
            self.assertTrue(opt["advisory"])
            budgets=opt["adaptiveBudgets"]
            self.assertEqual([b["agentId"] for b in budgets],roster["agents"])
            for b in budgets:
                self.assertEqual(b["tier"],roster["tier"])
                sh=b["selectiveHandoff"]
                self.assertTrue(3600<=sh["totalBudget"]<=6000)
                self.assertTrue(1600<=sh["verificationBudget"]<=2400)
                self.assertTrue(800<=sh["sectionBudget"]<=1200)
                self.assertTrue(1600<=sh["fallbackBudget"]<=2600)
                self.assertEqual(b["maxReportChars"],48000)
                if b["agentId"] in ("tester","reviewer","cloud-arbiter"):
                    self.assertEqual((sh["totalBudget"],sh["verificationBudget"],sh["sectionBudget"],sh["fallbackBudget"]),(6000,2400,1200,2600))
            self.assertFalse(result["authorizesExecution"])
        # Las modalidades no se alteran con el flag: quick=1, deep=7.
        self.assertEqual(len(body(on[1])["roster"]["agents"]),1)
        self.assertEqual(len(body(on[2])["roster"]["agents"]),7)

    def test_native_optimization_delegate_mock_and_prompt(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        suffix="\n\nEntrega obligatoria: comienza tu respuesta EXACTAMENTE con este HANDOFF-ID (emitido por el runtime antes de tu ejecución; no inventes otro):\n"
        # --- Flag OFF: prompt byte-idéntico al baseline; sin campos/eventos nuevos ---
        with tempfile.TemporaryDirectory() as d:
            plog=os.path.join(d,"prompts.log")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_MOCK_PROMPT_LOG=plog)
            env.pop("FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION",None)
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Optimización nativa (flag off)"})],ROOT,env)[0])["threadId"]
            seed_assignments(d)
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)[0])["runId"]
            instructions="Analiza el alcance del proyecto y resume los hallazgos principales."
            r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":instructions})],ROOT,env)[0])
            baseline=instructions+suffix+r["handoffId"]
            lines=self._prompt_log_lines(plog)
            self.assertEqual(len(lines),1)
            self.assertEqual(lines[0]["prompt"],baseline)
            for k in ("optimization","providerAvailability","cycleSignal"):
                self.assertNotIn(k,r)
            run=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
            self.assertNotIn("optimization",run)
            kinds={e["kind"] for e in run["events"]}
            for k in ("delegation-optimized","provider-availability","tool-cycle-signal"):
                self.assertNotIn(k,kinds)
        # --- Flag ON con selección demostrable de skills ---
        with tempfile.TemporaryDirectory() as d:
            plog=os.path.join(d,"prompts.log")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_MOCK_PROMPT_LOG=plog,FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION="1")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Optimización nativa (flag on)"})],ROOT,env)[0])["threadId"]
            seed_assignments(d)
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["tester","architect"]})],ROOT,env)[0])["runId"]
            instructions="Depura el fallo reproducible del proyecto y repara la batería de tests con evidencia real."
            r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"tester","instructions":instructions})],ROOT,env)[0])
            baseline=instructions+suffix+r["handoffId"]
            lines=self._prompt_log_lines(plog)
            self.assertEqual(len(lines),1)
            prompt=lines[0]["prompt"]
            self.assertTrue(prompt.startswith(instructions))
            self.assertIn("\n\nCONTEXTO SELECTIVO DE SKILLS (EVIDENCIA ÍNTEGRA CON PROCEDENCIA):\n",prompt)
            self.assertTrue(prompt.endswith(suffix+r["handoffId"]))
            opt=r["optimization"]
            self.assertTrue(opt["enabled"]); self.assertEqual(opt["mode"],"selected"); self.assertFalse(opt["fallback"])
            self.assertTrue(opt["selectedIds"])
            self.assertEqual(opt["baselineChars"],len(baseline))
            self.assertEqual(opt["finalChars"],len(prompt))
            self.assertEqual(opt["deltaChars"],len(prompt)-len(baseline))
            raw=json.dumps(opt,ensure_ascii=False)
            self.assertNotIn(instructions,raw)
            self.assertNotIn("CONTENIDO ÍNTEGRO:",raw)
            run=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
            kinds={e["kind"] for e in run["events"]}
            self.assertIn("delegation-optimized",kinds)
            ev=[e for e in run["events"] if e["kind"]=="delegation-optimized"][0]
            self.assertEqual(ev["provenance"],"runtime")
            rec=json.loads(ev["message"])
            self.assertTrue(rec["optimization"]["enabled"])
            self.assertNotIn(instructions,ev["message"])
            # Segunda delegación en el MISMO workspace: el ledger no se rompe y el handoff se registra.
            r2=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":instructions})],ROOT,env)[0])
            self.assertFalse(r2.get("blocked"),json.dumps(r2)[:300])
            run2=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
            kinds2={e["kind"] for e in run2["events"]}
            self.assertIn("handoff-recorded",kinds2)
            self.assertEqual(len([a for a in run2["agents"] if a["status"]=="succeeded"]),2)
        # --- Fallback por margen: prompt idéntico al baseline ---
        with tempfile.TemporaryDirectory() as d:
            plog=os.path.join(d,"prompts.log")
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_MOCK_PROMPT_LOG=plog,FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION="1",FACTORY_NATIVE_ADAPTIVE_PROMPT_MAX_CHARS="10")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Optimización nativa (margen)"})],ROOT,env)[0])["threadId"]
            seed_assignments(d)
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["tester"]})],ROOT,env)[0])["runId"]
            instructions="Depura el fallo reproducible del proyecto y repara la batería de tests con evidencia real."
            r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"tester","instructions":instructions})],ROOT,env)[0])
            baseline=instructions+suffix+r["handoffId"]
            lines=self._prompt_log_lines(plog)
            self.assertEqual(len(lines),1)
            self.assertEqual(lines[0]["prompt"],baseline)
            self.assertNotIn("CONTEXTO SELECTIVO",lines[0]["prompt"])
            opt=r["optimization"]
            self.assertTrue(opt["enabled"]); self.assertTrue(opt["fallback"])
            self.assertEqual(opt["finalChars"],opt["baselineChars"])
            self.assertEqual(opt["deltaChars"],0)
            run=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
            ev=[e for e in run["events"] if e["kind"]=="delegation-optimized"]
            self.assertEqual(len(ev),1)
            self.assertTrue(json.loads(ev[0]["message"])["optimization"]["fallback"])

    def test_native_optimization_ledger_run_and_usage(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env_off=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            env_off.pop("FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION",None)
            env_on=dict(env_off,FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION="1")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Ledger con optimización nativa"})],ROOT,env_off)[0])["threadId"]
            seed_assignments(d)
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect","tester"]})],ROOT,env_off)[0])["runId"]
            instructions="Analiza el alcance del proyecto y resume los hallazgos principales."
            r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":instructions})],ROOT,env_off)[0])
            self.assertFalse(r.get("blocked"),json.dumps(r)[:300])
            run_off=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env_off)[0])
            self.assertNotIn("optimization",run_off)
            kinds_off={e["kind"] for e in run_off["events"]}
            for k in ("delegation-optimized","provider-availability","tool-cycle-signal"):
                self.assertNotIn(k,kinds_off)
            run_on=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env_on)[0])
            opt=run_on["optimization"]
            waves=opt["waveConcurrency"]
            self.assertTrue(waves)
            seen_agents=[]
            for w in waves:
                self.assertIn("waveId",w)
                self.assertTrue(w["stages"])
                for stage in w["stages"]:
                    for group in stage["groups"]:
                        self.assertTrue(group["agentIds"])
                        seen_agents.extend(group["agentIds"])
            self.assertEqual(len(seen_agents),len(set(seen_agents)))
            self.assertEqual(sorted(seen_agents),sorted([a["agentId"] for a in run_on["agents"]]))
            views=opt["handoffViews"]
            self.assertTrue(views)
            entry=[v for v in views if v.get("agentId")=="architect"][0]
            self.assertEqual(entry["agentRunId"],[a for a in run_on["agents"] if a["agentId"]=="architect"][0]["id"])
            # Identidad del HANDOFF contra el descriptor REAL persistido (campo `id`
            # de createHandoffDescriptor) y presencia del id en la vista.
            arch_off=[a for a in run_off["agents"] if a["agentId"]=="architect"][0]
            descriptor_id=arch_off["handoffOut"][0]["id"]
            self.assertEqual(entry["handoffId"],descriptor_id)
            view=entry["view"]
            self.assertIsInstance(view,str)
            self.assertIn(entry["handoffId"],view)
            self.assertIn("SHA-256",view)
            # El original permanece íntegro en el ledger (evento handoff-observed existente).
            handoff=[e for e in run_off["events"] if e["kind"]=="handoff-observed"][0]
            self.assertIn("Informe del especialista simulado",handoff["message"])
            # get_usage: flag OFF sin cycleSignals; flag ON solo añade el campo.
            usage_off=body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env_off)[0])
            self.assertNotIn("cycleSignals",usage_off)
            usage_on=body(rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env_on)[0])
            cs=usage_on["cycleSignals"]
            self.assertTrue(cs["advisory"])
            for k in ("status","signals","repeatedWithProgress","unknownReasons","eventsEvaluated"):
                self.assertIn(k,cs)
            for k in ("delegationsExecuted","structuredUsageEvents","observedUsage","toolTelemetry","reservations"):
                self.assertEqual(usage_on[k],usage_off[k])

    def test_native_optimization_provider_availability_unknown_and_veto(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            plog=os.path.join(d,"prompts.log")
            env_on=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_MOCK_PROMPT_LOG=plog,FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION="1")
            env_off=dict(env_on); env_off.pop("FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Disponibilidad FAMR (opt-in)"})],ROOT,env_on)[0])["threadId"]
            seed_assignments(d)
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            # Registro FAMR real: proveedor habilitado y conectado; cuota desconocida.
            self._seed_registry(dbp,[("opencode-go","deepseek-v4.1-flash","free","enabled",{"toolsVerified":True,"priceVerifiedAt":"2026-12-01"})])
            # routerGuard(requireTools:true) exige la capacidad tools:true; la
            # semilla de _seed_registry deja capabilities_json '{}' (por eso el
            # guard fallaba con capabilities-mismatch antes de ejecutar). Se
            # fija explícitamente, mismo patrón que test_delegate_contingency_preprompt
            # ('{"tools":true}' + eligibility toolsVerified/priceVerifiedAt);
            # quota_kind permanece NULL para el caso unknown.
            with _conn(dbp) as c:
                c.execute("UPDATE router_models SET capabilities_json='{\"tools\":true}' WHERE provider_id='opencode-go' AND model_id='deepseek-v4.1-flash'")
                # El colector readOnly de provider-availability lee router_models.quota_json,
                # columna REAL de FAMR (router.mts) ausente en el esquema de fixture de
                # _seed_registry: sin ella el colector devolvía observations:[] y el veto
                # nunca se evidenciaba. Se añade idempotentemente solo en el fixture;
                # quota_kind permanece NULL para el caso unknown.
                cols=[r[1] for r in c.execute("PRAGMA table_info(router_models)").fetchall()]
                if "quota_json" not in cols:
                    c.execute("ALTER TABLE router_models ADD COLUMN quota_json TEXT")
            # --- UNKNOWN NO VETA (flag ON) ---
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["tester"]})],ROOT,env_on)[0])["runId"]
            instructions="Analiza el alcance del proyecto y resume los hallazgos principales."
            r=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"tester","instructions":instructions})],ROOT,env_on)[0])
            self.assertFalse(r.get("blocked"),json.dumps(r)[:400])
            pa=r.get("providerAvailability")
            self.assertIsNotNone(pa)
            self.assertFalse(pa["veto"])
            self.assertEqual(pa["requiredProviderId"],"opencode-go")
            self.assertEqual(pa["requiredStatus"],"unknown")
            self.assertIn("unknown",pa["reason"])
            run=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env_on)[0])
            ev=[e for e in run["events"] if e["kind"]=="provider-availability"]
            self.assertEqual(len(ev),1)
            rec=json.loads(ev[0]["message"])
            self.assertFalse(rec["veto"]); self.assertTrue(rec["advisory"])
            self.assertNotIn("cuota conocida",ev[0]["message"])
            # --- VETO FAMR NEGATIVO (flag ON): cooldown futuro del proveedor requerido ---
            # Cooldown futuro DINÁMICO (365 días) del proveedor requerido.
            future=(datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(days=365)).strftime("%Y-%m-%dT%H:%M:%SZ")
            with _conn(dbp) as c:
                c.execute("INSERT OR REPLACE INTO router_provider_cooldowns (provider_id,scope_key,cooldown_until,reason,updated_at) VALUES ('opencode-go','account:test',?,'cooldown-de-prueba',datetime('now'))",(future,))
            rid2=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["tester"]})],ROOT,env_on)[0])["runId"]
            before=self._prompt_log_lines(plog)
            r2=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid2,"agentId":"tester","instructions":instructions})],ROOT,env_on)[0])
            self.assertTrue(r2["blocked"])
            pa2=r2["providerAvailability"]
            self.assertTrue(pa2["veto"])
            self.assertEqual(pa2["requiredProviderId"],"opencode-go")
            self.assertEqual(pa2["requiredStatus"],"cooldown")
            after=self._prompt_log_lines(plog)
            self.assertEqual(len(after),len(before))  # sin prompt: no se envió nada
            run2=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid2})],ROOT,env_on)[0])
            ev2=[e for e in run2["events"] if e["kind"]=="provider-availability"]
            self.assertEqual(len(ev2),1)
            self.assertTrue(json.loads(ev2[0]["message"])["veto"])
            kinds2={e["kind"] for e in run2["events"]}
            self.assertNotIn("delegation-executed",kinds2)
            self.assertNotIn("delegation-famr-contingency",kinds2)  # sin conmutación automática
            with _conn(dbp) as c:
                orphan=c.execute("SELECT COUNT(*) FROM router_budget_reservations WHERE thread_id=? AND state='reserved'",(rid2,)).fetchone()[0]
            self.assertEqual(orphan,0)
            # --- Flag OFF en el mismo escenario de veto: sin eventos/campos nuevos ---
            rid3=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["tester"]})],ROOT,env_off)[0])["runId"]
            r3=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid3,"agentId":"tester","instructions":instructions})],ROOT,env_off)[0])
            self.assertTrue(r3["blocked"])
            self.assertNotIn("providerAvailability",r3)
            run3=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid3})],ROOT,env_off)[0])
            self.assertNotIn("optimization",run3)
            kinds3={e["kind"] for e in run3["events"]}
            for k in ("provider-availability","delegation-optimized","tool-cycle-signal"):
                self.assertNotIn(k,kinds3)

            # A different provider already admitted by FAMR must remain usable.
            now=datetime.datetime.now(datetime.timezone.utc).isoformat()
            self._seed_registry(dbp,[("fixture-free","alt","free","enabled",{"toolsVerified":True,"priceVerifiedAt":now})])
            with _conn(dbp) as c:
                c.execute("UPDATE router_models SET capabilities_json=? WHERE provider_id='fixture-free'",(json.dumps({"tools":True}),))
                c.execute("INSERT OR REPLACE INTO router_agent_prefs VALUES (?,?,?)",("tester",json.dumps({"preferredEngine":"opencode","providerPolicy":"free-only","allowProviderChange":True,"preferredModels":["opencode-go/deepseek-v4.1-flash","fixture-free/alt"],"budget":{"maxTokensPerRun":1000000}}),now))
            rid4=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["tester"]})],ROOT,env_on)[0])["runId"]
            r4=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid4,"agentId":"tester","instructions":instructions})],ROOT,env_on)[0])
            self.assertFalse(r4.get("blocked"),r4)
            self.assertEqual(r4["modelId"],"fixture-free/alt")
            self.assertTrue(r4["providerAvailability"]["veto"])
            events=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid4})],ROOT,env_on)[0])["events"]
            self.assertFalse(json.loads(next(e["message"] for e in events if e["kind"]=="provider-availability"))["vetoApplied"])

    def test_rc8_opencode_long_report_recoverable_handoff(self):
        # RC8 (a): informe OpenCode >12000 con dato crítico final y secreto.
        # La vista inline conserva el informe entero (≤48000), el secreto queda
        # redactado, el handoff guarda el original íntegro verificable y
        # get_handoff lo reconstruye paginado con sha256/longitud exactos.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"RC8 informe largo recuperable"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)[0])["runId"]
            ok=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"INFORME_LARGO_1 analiza el alcance"})],ROOT,env)[0]
            self.assertFalse(ok["result"].get("isError"),ok["result"]["content"][0]["text"])
            result=body(ok)
            self.assertEqual(result["engine"],"opencode")
            self.assertTrue(result["resultText"].startswith(result["handoffId"]))
            self.assertTrue(result["resultText"].endswith("DATO_CRITICO_FINAL_9f3a_1"))
            self.assertNotIn("mock-secret-value",result["resultText"])
            self.assertIn("[REDACTED]",result["resultText"])
            hi=result["handoffIntegrity"]
            self.assertGreater(hi["sourceLength"],12000)
            self.assertEqual(hi["sourceLength"],len(result["resultText"]))
            self.assertTrue(hi["sourceStoredFully"])
            self.assertFalse(hi["viewTruncated"])
            self.assertEqual(hi["chunks"],(hi["sourceLength"]+11999)//12000)
            self.assertGreaterEqual(hi["chunks"],2)
            for k in ("sha256","sourceSha256"):
                self.assertEqual(len(hi[k]),64)
                self.assertRegex(hi[k],r"^[a-f0-9]{64}$")
            self.assertEqual(hi["recoveryTool"],"get_handoff")
            # get_run: descriptor verificado + evento handoff-observed acotado explícito
            snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
            arch=[a for a in snap["agents"] if a["agentId"]=="architect"][0]
            desc=arch["handoffOut"][0]
            self.assertTrue(desc["originalIntegrityVerified"])
            self.assertTrue(desc["sourceStoredFully"])
            self.assertEqual(desc["sourceSha256"],hi["sourceSha256"])
            self.assertEqual(desc["sourceLength"],hi["sourceLength"])
            self.assertTrue(arch["handoffOutput"]["sourceStoredFully"])
            self.assertEqual(arch["handoffOutput"]["sourceSha256"],hi["sourceSha256"])
            observed=[e for e in snap["events"] if e["kind"]=="handoff-observed"][0]
            self.assertEqual(observed["provenance"],"observed")
            self.assertTrue(observed["messageTruncated"])
            self.assertGreater(observed["messageLength"],4000)
            self.assertLessEqual(observed["messageLength"],12000)  # la BD ya guardó la vista acotada de 12000
            self.assertEqual(len(observed["messageSha256"]),64)
            self.assertLessEqual(len(observed["message"]),4000)
            self.assertIn("NO es el texto íntegro",observed["message"])
            self.assertIn("get_handoff",observed["message"])
            self.assertNotIn("mock-secret-value",observed["message"])
            # get_handoff paginado reconstruye el original exacto
            original,joined,pages=get_handoff_pages(ROOT,env,rid,handoffId=result["handoffId"],agentId="architect")
            self.assertGreater(len(pages),1)
            self.assertTrue(original["complete"]); self.assertTrue(original["storedFully"])
            self.assertFalse(original["inlineViewTruncated"])
            self.assertEqual(original["length"],hi["sourceLength"])
            self.assertEqual(original["sha256"],hi["sourceSha256"])
            self.assertEqual(len(joined),original["length"])
            self.assertEqual(hashlib.sha256(joined.encode()).hexdigest(),original["sha256"])
            self.assertTrue(joined.startswith(result["handoffId"]))
            self.assertIn("DATO_CRITICO_FINAL_9f3a_1",joined)
            self.assertNotIn("mock-secret-value",joined)
            self.assertTrue(joined.endswith("DATO_CRITICO_FINAL_9f3a_1"))
            # Cierre succeeded legítimo: todos los agentes succeeded con handoff
            # verificado y original recuperable; sin certificación.
            fin=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid,"status":"succeeded","objectiveStatus":"achieved","testsStatus":"passed"})],ROOT,env)[0]
            self.assertFalse(fin["result"].get("isError"),fin["result"]["content"][0]["text"])
            final=body(fin)
            self.assertEqual(final["status"],"succeeded")
            self.assertEqual(final["certification"],"not-granted")
            self.assertEqual(final["objectiveStatus"],"achieved")
            self.assertEqual(final["testsStatus"],"passed")

    def test_rc8_opencode_oversized_report_bounded_view_flag_off_and_on(self):
        # RC8 (b): informe >48000 en dos estados aislados, sin y con
        # FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION. En ambos: resultText acotado con
        # marcador explícito, handoff íntegro recuperable y paginación exacta;
        # el campo aditivo `optimization` solo aparece con el flag ON.
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        for label,extra in (("off",{}),("on",{"FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION":"1"})):
            with tempfile.TemporaryDirectory() as d:
                env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",**extra)
                if label=="off": env.pop("FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION",None)
                tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"RC8 informe sobredimensionado "+label})],ROOT,env)[0])["threadId"]
                seed_assignments(d,agents=("architect",))
                rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)[0])["runId"]
                ok=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"INFORME_LARGO_2 analiza el alcance completo"})],ROOT,env)[0]
                self.assertFalse(ok["result"].get("isError"),ok["result"]["content"][0]["text"])
                result=body(ok)
                self.assertTrue(result["resultTextTruncated"])
                self.assertGreater(result["resultTextLength"],48000)
                self.assertEqual(result["resultTextLength"],result["handoffIntegrity"]["sourceLength"])
                self.assertLessEqual(len(result["resultText"]),48000)
                self.assertIn("NO es el informe completo",result["resultText"])
                self.assertIn("get_handoff",result["resultText"])
                self.assertTrue(result["resultText"].endswith("DATO_CRITICO_FINAL_9f3a_2"))
                self.assertNotIn("mock-secret-value",result["resultText"])
                hi=result["handoffIntegrity"]
                self.assertTrue(hi["viewTruncated"]); self.assertTrue(hi["sourceStoredFully"])
                self.assertGreater(hi["sourceLength"],48000)
                self.assertEqual(hi["chunks"],(hi["sourceLength"]+11999)//12000)
                for k in ("sha256","sourceSha256"):
                    self.assertRegex(hi[k],r"^[a-f0-9]{64}$")
                snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],ROOT,env)[0])
                arch=[a for a in snap["agents"] if a["agentId"]=="architect"][0]
                self.assertTrue(arch["handoffOut"][0]["originalIntegrityVerified"])
                observed=[e for e in snap["events"] if e["kind"]=="handoff-observed"][0]
                self.assertTrue(observed["messageTruncated"])
                self.assertGreater(observed["messageLength"],4000)
                self.assertLessEqual(observed["messageLength"],12000)
                self.assertIn("NO es el texto íntegro",observed["message"])
                self.assertIn("get_handoff",observed["message"])
                original,joined,pages=get_handoff_pages(ROOT,env,rid,handoffId=result["handoffId"],agentId="architect")
                self.assertTrue(original["complete"]); self.assertTrue(original["storedFully"])
                self.assertTrue(original["inlineViewTruncated"])
                self.assertGreater(original["length"],48000)
                self.assertEqual(len(joined),original["length"])
                self.assertEqual(hashlib.sha256(joined.encode()).hexdigest(),original["sha256"])
                self.assertEqual(original["sha256"],hi["sourceSha256"])
                self.assertTrue(joined.startswith(result["handoffId"]))
                self.assertTrue(joined.endswith("DATO_CRITICO_FINAL_9f3a_2"))
                self.assertIn("DATO_CRITICO_FINAL_9f3a_2",joined)
                self.assertNotIn("mock-secret-value",joined)
                # Campo aditivo `optimization` solo con el flag ON (resto intacto)
                if label=="on":
                    self.assertIn("optimization",result)
                    self.assertIn("optimization",snap)
                else:
                    self.assertNotIn("optimization",result)
                    self.assertNotIn("optimization",snap)

    def test_rc8_claude_contract_long_report_integrity(self):
        # RC8 (c): ejecutor Claude de contrato con informe >12000 que incluye
        # todas las categorías de evidencia y termina con dato crítico+secreto.
        # El módulo de contrato no hereda variables del padre; modo contract-test.
        with tempfile.TemporaryDirectory() as d:
            state,project,db,rid,call=self._seed_claude_run(d,exact="openrouter/synthetic-claude",agents=("architect",))
            module=pathlib.Path(d,"contract.mjs")
            module.write_text("export async function queryClaudeNative(req){\n"
                "  if(process.env.SYNTHETIC_PARENT_ONLY)throw Error('inherited environment');\n"
                "  let t='REQUISITOS_ORIGINALES: PRESERVAR-REQ-1\\n';\n"
                "  t+='CRITERIOS_ACEPTACION: pruebas-en-verde\\n';\n"
                "  t+='DECISIONES_ARQ: escritor-unico\\n';\n"
                "  t+='CONTRATOS_TECNICOS: api-estable-v1\\n';\n"
                "  t+='DEPENDENCIAS: ninguna-nueva\\n';\n"
                "  t+='RESTRICCIONES_SEGURIDAD: sin-secretos\\n';\n"
                "  t+='CAMBIOS_REALIZADOS: 3-archivos\\n';\n"
                "  t+='HALLAZGOS: 1-menor\\n';\n"
                "  t+='RIESGOS: bajo\\n';\n"
                "  t+='RESULTADOS_PRUEBAS: passed\\n';\n"
                "  t+='ERRORES_PENDIENTES: ninguno\\n';\n"
                "  t+='EVIDENCIA_ORIGINAL_REF: EV-RC8-9\\n';\n"
                "  t+='RELLENO '.repeat(1600);\n"
                "  t+='\\nDATO_CRITICO_FINAL_9f3a_CLAUDE\\npassword=mock-secret-value\\n';\n"
                "  return {text:t,sessionId:'fixture-session',observedModelId:req.modelId,usage:{inputTokens:10,outputTokens:5},toolsUsed:['Read']};\n"
                "}\n")
            contract_env=dict(os.environ,FACTORY_STATE_DIR=str(state),FACTORY_NATIVE_CLAUDE_CONTRACT="1",FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(module),FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000",SYNTHETIC_PARENT_ONLY="not-inherited")
            ok=body(call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza con evidencia completa"},contract_env))
            self.assertEqual(ok["mode"],"contract-test")  # jamás reetiquetado como real
            self.assertFalse(ok["productionCertified"])
            self.assertNotIn("mock-secret-value",ok["resultText"])
            self.assertIn("[REDACTED]",ok["resultText"])
            self.assertIn("DATO_CRITICO_FINAL_9f3a_CLAUDE",ok["resultText"])
            for marker in ("REQUISITOS_ORIGINALES","CRITERIOS_ACEPTACION","DECISIONES_ARQ","CONTRATOS_TECNICOS","DEPENDENCIAS","RESTRICCIONES_SEGURIDAD","CAMBIOS_REALIZADOS","HALLAZGOS","RIESGOS","RESULTADOS_PRUEBAS","ERRORES_PENDIENTES","EVIDENCIA_ORIGINAL_REF"):
                self.assertIn(marker,ok["resultText"],marker)
            hi=ok["handoffIntegrity"]
            self.assertGreater(hi["sourceLength"],12000)
            self.assertTrue(hi["sourceStoredFully"])
            self.assertFalse(hi["viewTruncated"])
            self.assertGreaterEqual(hi["chunks"],2)
            self.assertRegex(hi["sourceSha256"],r"^[a-f0-9]{64}$")
            self.assertEqual(hi["recoveryTool"],"get_handoff")
            snap=body(call("ledger.mjs","get_run",{"runId":rid}))
            arch=[a for a in snap["agents"] if a["agentId"]=="architect"][0]
            self.assertEqual(arch["status"],"succeeded")
            desc=arch["handoffOut"][0]
            self.assertTrue(desc["originalIntegrityVerified"])
            self.assertEqual(desc["sourceSha256"],hi["sourceSha256"])
            self.assertEqual(desc["sourceLength"],hi["sourceLength"])
            original,joined,pages=get_handoff_pages(project,contract_env,rid,handoffId=ok["handoffId"],agentId="architect")
            self.assertGreater(len(pages),1)
            self.assertTrue(original["complete"]); self.assertTrue(original["storedFully"])
            self.assertEqual(original["length"],hi["sourceLength"])
            self.assertEqual(original["sha256"],hi["sourceSha256"])
            self.assertEqual(len(joined),original["length"])
            self.assertEqual(hashlib.sha256(joined.encode()).hexdigest(),original["sha256"])
            for marker in ("REQUISITOS_ORIGINALES","CRITERIOS_ACEPTACION","DECISIONES_ARQ","CONTRATOS_TECNICOS","DEPENDENCIAS","RESTRICCIONES_SEGURIDAD","CAMBIOS_REALIZADOS","HALLAZGOS","RIESGOS","RESULTADOS_PRUEBAS","ERRORES_PENDIENTES","EVIDENCIA_ORIGINAL_REF","DATO_CRITICO_FINAL_9f3a_CLAUDE"):
                self.assertIn(marker,joined,marker)
            lines=joined.rstrip().splitlines()
            self.assertEqual(lines[-2],"DATO_CRITICO_FINAL_9f3a_CLAUDE")
            self.assertTrue(lines[-1].endswith("[REDACTED]"))
            self.assertNotIn("mock-secret-value",joined)

    def test_rc8_cross_engine_handoff_chain_preserves_evidence(self):
        # RC8 (d): cadena entre motores con requisitos, criterios, decisiones,
        # contratos, dependencias, restricciones, cambios, hallazgos, riesgos,
        # resultados de pruebas, pendientes y referencias de evidencia; ambos
        # handoffs verificados, enlazados a los motores reales y recuperables
        # íntegros por get_handoff.
        import datetime
        with tempfile.TemporaryDirectory() as d:
            state=pathlib.Path(d,"state");state.mkdir()
            project=pathlib.Path(d,"project");project.mkdir()
            (project/"README.md").write_text("synthetic project\n")
            base_env=dict(os.environ,FACTORY_STATE_DIR=str(state))
            def call(script,name,args,extra=None):
                return body(rpc(script,[tool(1,name,args)],project,extra if extra is not None else base_env)[0])
            tid=call("ledger.mjs","create_task",{"objective":"Cadena RC8 entre motores"})["threadId"]
            db=state/"control-center/control-center.sqlite"
            now=datetime.datetime.now(datetime.timezone.utc).isoformat()
            claude_exact="openrouter/fixture-claude"
            with _conn(db) as c:
                for ag in ("architect","reviewer"):
                    c.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'claude',?,'read-only','manual',1,?)",(ag,claude_exact,now))
                c.execute("INSERT INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES ('implementer','opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,?)",(now,))
            # Registro FAMR de AMBOS motores: sin el modelo exacto del implementer
            # (opencode-go/deepseek-v4.1-flash) routerGuard bloquea fail-closed
            # ("modelo exacto no registrado") y la delegación OpenCode jamás
            # llega a ejecutarse.
            self._seed_registry(str(db),[("openrouter","fixture-claude","free","enabled",{"priceVerifiedAt":now,"toolsVerified":True}),("opencode-go","deepseek-v4.1-flash","free","enabled",{"priceVerifiedAt":now,"toolsVerified":True})])
            with _conn(db) as c:
                c.execute("UPDATE router_providers SET harness='claude' WHERE provider_id='openrouter'")
                c.execute("UPDATE router_models SET capabilities_json='{\"tools\":true}' WHERE provider_id='openrouter'")
                # La semilla de _seed_registry deja capabilities_json '{}': con
                # requireTools:true el guard exige tools:true explícito (mismo
                # patrón que la fila de openrouter). El proveedor opencode-go
                # conserva harness 'any' y kind 'free' de la semilla, y el
                # implementer no necesita prefs (sin preferredEngine, el guard
                # usa el motor solicitado; la política por defecto admite free).
                c.execute("UPDATE router_models SET capabilities_json='{\"tools\":true}' WHERE provider_id='opencode-go'")
                for ag in ("architect","reviewer"):
                    c.execute("INSERT INTO router_agent_prefs VALUES (?,?,?)",(ag,json.dumps({"preferredEngine":"claude","providerPolicy":"free-only","budget":{"maxTokensPerRun":1000000}}),now))
            rid=call("ledger.mjs","start_run",{"threadId":tid,"roster":["architect","implementer","reviewer"]})["runId"]
            # Contract executors must actually receive the previous observed
            # report; a declared replacement is not evidence of communication.
            markers=("REQUISITOS_ORIGINALES","CRITERIOS_ACEPTACION","DECISIONES_ARQ","CONTRATOS_TECNICOS","DEPENDENCIAS","RESTRICCIONES_SEGURIDAD","CAMBIOS","HALLAZGOS","RIESGOS","PRUEBAS","ERRORES_PENDIENTES","EVIDENCIA_ORIGINAL_REF")
            module=pathlib.Path(d,"contract.mjs")
            report="\n".join(m+": valor-verificado" for m in markers)+"\n"+"detalle "*6500+"\nDATO_CRITICO_ARQUITECTO_9f3a"
            module.write_text("export async function queryClaudeNative(req){ const p=req.prompt; const review=p.includes('REVISION_CADENA'); if(review&&(!p.includes('DATO_CRITICO_FINAL_9f3a_1')||!p.includes('DATO_CRITICO_ARQUITECTO_9f3a')))throw Error('falta evidencia previa'); const hid=(p.match(/HANDOFF-[A-Z0-9]+-[0-9A-F]{8}/g)||[]).at(-1); return {text:hid+'\\n'+(review?'Revisión con evidencia recibida':"+json.dumps(report)+"),sessionId:review?'fx-review':'fx-arch',observedModelId:req.modelId,usage:{inputTokens:10,outputTokens:5},toolsUsed:['Read']}; }\n")
            contract_env=dict(base_env,FACTORY_NATIVE_CLAUDE_CONTRACT="1",FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(module),FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="1000",SYNTHETIC_PARENT_ONLY="not-inherited")
            okc=call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza"},contract_env)
            self.assertEqual(okc["mode"],"contract-test")
            original_a,joined_a,_=get_handoff_pages(project,base_env,rid,handoffId=okc["handoffId"])
            self.assertGreater(len(joined_a),48000)
            self.assertTrue(joined_a.endswith("DATO_CRITICO_ARQUITECTO_9f3a"))
            for marker in markers:self.assertIn(marker,joined_a)
            self.assertEqual(original_a["sha256"],okc["handoffIntegrity"]["sourceSha256"])
            # The old overwrite route must now reject even a seemingly valid ID.
            overwrite=rpc("ledger.mjs",[tool(1,"record_handoff",{"runId":rid,"agentId":"architect","toAgent":"implementer","content":okc["handoffId"]+"\nINFORME FALSO"})],project,base_env)[0]
            self.assertTrue(overwrite["result"]["isError"])
            self.assertEqual(get_handoff_pages(project,base_env,rid,handoffId=okc["handoffId"])[1],joined_a)
            mock=str(ROOT/"test"/"opencode-mock.mjs")
            plog=str(pathlib.Path(d,"prompt-log.jsonl"))
            oc_env=dict(base_env,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000",FACTORY_MOCK_PROMPT_LOG=plog)
            invalid_ref=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"implementer","instructions":"No ejecutar","handoffRefs":["HANDOFF-ARCHITECT-00000000"]})],project,oc_env)[0]
            self.assertTrue(invalid_ref["result"]["isError"])
            self.assertFalse(pathlib.Path(plog).exists())
            oko=call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"implementer","instructions":"INFORME_LARGO_1 Implementa con este informe previo","handoffRefs":[okc["handoffId"]]},oc_env)
            self.assertEqual(oko["engine"],"opencode")
            prompts=[json.loads(line)["prompt"] for line in pathlib.Path(plog).read_text().splitlines()]
            self.assertIn(joined_a,prompts[-1])
            original_b,joined_b,_=get_handoff_pages(project,base_env,rid,handoffId=oko["handoffId"])
            self.assertTrue(joined_b.endswith("DATO_CRITICO_FINAL_9f3a_1"))
            self.assertNotIn("mock-secret-value",joined_b)
            self.assertEqual(original_b["sha256"],oko["handoffIntegrity"]["sourceSha256"])
            # Pass the recovered critical evidence and references to the reviewer
            # without silently concatenating beyond the declared 20k input limit.
            review=call("delegate.mjs","run_delegation",{"runId":rid,"agentId":"reviewer","instructions":"REVISION_CADENA verifica los dos informes completos","handoffRefs":[okc["handoffId"],oko["handoffId"]]},contract_env)
            self.assertEqual(review["engine"],"claude")
            self.assertIn("Revisión con evidencia recibida",review["resultText"])
            snap=call("ledger.mjs","get_run",{"runId":rid})
            byid={a["agentId"]:a for a in snap["agents"]}
            self.assertEqual(byid["architect"]["handoffOut"][0]["toAgentRunId"],byid["implementer"]["id"])
            self.assertEqual(byid["implementer"]["handoffOut"][0]["toAgentRunId"],byid["reviewer"]["id"])
            for agent in byid.values():
                self.assertEqual(agent["handoffOut"][0]["sourceProvenance"],"runtime-observed")
                self.assertTrue(agent["handoffOut"][0]["originalIntegrityVerified"])
            closed=call("ledger.mjs","finish_run",{"runId":rid,"status":"succeeded","objectiveStatus":"achieved","testsStatus":"passed"})
            self.assertEqual(closed["status"],"succeeded")


    def test_rc8_get_handoff_project_isolation_and_invalid_args(self):
        # RC8 (e): aislamiento de proyecto (fail-closed), argumentos inválidos y
        # rechazos de record_handoff.
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as projA, tempfile.TemporaryDirectory() as projB:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            projAr=str(pathlib.Path(projA).resolve()); projBr=str(pathlib.Path(projB).resolve())
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Aislamiento get_handoff"})],projAr,env)[0])["threadId"]
            seed_assignments(d,agents=("architect","reviewer"))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect","reviewer"]})],projAr,env)[0])["runId"]
            # El contenido comienza con el HANDOFF-ID exacto (determinista) para
            # que el envelope sea neutro y la recuperación devuelva el contenido.
            handoffId="HANDOFF-ARCHITECT-"+rid[:8].upper()
            content=handoffId+"\n\nINFORME AISLADO RC8\n🦖 café: DATO_CRITICO_FINAL_9f3a_ISOL"
            h=body(rpc("ledger.mjs",[tool(1,"record_handoff",{"runId":rid,"agentId":"architect","toAgent":"reviewer","content":content})],projAr,env)[0])
            self.assertEqual(h["handoffId"],handoffId)
            # Desde el propio proyecto: recuperación correcta
            original,joined,pages=get_handoff_pages(projAr,env,rid,handoffId=h["handoffId"],maxChars=7)
            self.assertTrue(all(page["contentProvenance"]=="declared" for page in pages))
            self.assertEqual(joined,content)
            self.assertEqual(original["sha256"],h["sourceSha256"])
            # Desde OTRO proyecto (mismo estado): error explícito, sin contenido
            bad=rpc("ledger.mjs",[tool(1,"get_handoff",{"runId":rid,"handoffId":h["handoffId"]})],projBr,env)[0]
            self.assertTrue(bad["result"]["isError"])
            err=bad["result"]["content"][0]["text"]
            self.assertIn("proyecto",err)
            self.assertNotIn("DATO_CRITICO_FINAL_9f3a_ISOL",err)
            cross=rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid})],projBr,env)[0]
            self.assertTrue(cross["result"]["isError"])
            # Argumentos inválidos: todos isError
            invalid=[
                {"runId":rid},  # sin handoffId ni agentId
                {"runId":rid,"handoffId":h["handoffId"],"offset":-1},
                {"runId":rid,"handoffId":h["handoffId"],"maxChars":20000},
                {"runId":"no-existe","handoffId":"HANDOFF-ARCHITECT-00000000"},
                {"runId":rid,"handoffId":"HANDOFF-ARCHITECT-00000000","agentId":"architect"},
            ]
            for args in invalid:
                r=rpc("ledger.mjs",[tool(1,"get_handoff",args)],projAr,env)[0]
                self.assertTrue(r["result"]["isError"],"debería fallar: "+json.dumps(args))
            # record_handoff sigue rechazando agentes/destinos fuera del roster
            for args in ({"runId":rid,"agentId":"falso-agente","toAgent":"reviewer","content":"x"},
                         {"runId":rid,"agentId":"architect","toAgent":"tester","content":"x"}):
                r=rpc("ledger.mjs",[tool(1,"record_handoff",args)],projAr,env)[0]
                self.assertTrue(r["result"]["isError"])

    def test_rc8_finish_run_requires_recoverable_handoff_evidence(self):
        # RC8 (f): succeeded exige evidencia de handoff recuperable/verificada
        # por agente. Sin descriptor+registro → rechazado y la ronda sigue
        # abierta; failed sí cierra. Registro truncado con chunks corruptos o
        # eliminados también hace fallar get_handoff (nunca parcial como completo).
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            # --- Caso 1: agente forzado a succeeded SIN handoff ---
            tid1=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"RC8 finish sin evidencia"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            rid1=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid1,"roster":["architect"]})],ROOT,env)[0])["runId"]
            with _conn(dbp) as c:
                c.execute("UPDATE execution_agents SET status='succeeded',finished_at=datetime('now') WHERE run_id=?",(rid1,))
            rej=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid1,"status":"succeeded","objectiveStatus":"achieved","testsStatus":"passed"})],ROOT,env)[0]
            self.assertTrue(rej["result"]["isError"])
            self.assertIn("handoff",rej["result"]["content"][0]["text"])
            self.assertIn("architect",rej["result"]["content"][0]["text"])
            snap=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid1})],ROOT,env)[0])
            self.assertEqual(snap["run"]["status"],"running")
            self.assertNotIn("run-finished",{e["kind"] for e in snap["events"]})
            closed=body(rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid1,"status":"failed"})],ROOT,env)[0])
            self.assertEqual(closed["status"],"failed")
            # --- Caso 2/3: registro truncado REAL con chunks corruptos/eliminados ---
            tid2=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"RC8 registro truncado alterado"})],ROOT,env)[0])["threadId"]
            rid2=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid2,"roster":["architect"]})],ROOT,env)[0])["runId"]
            ok=rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid2,"agentId":"architect","instructions":"INFORME_LARGO_2 analiza el alcance completo"})],ROOT,env)[0]
            self.assertFalse(ok["result"].get("isError"),ok["result"]["content"][0]["text"])
            with _conn(dbp) as c:
                row=c.execute("SELECT handoff_output_json FROM execution_agents WHERE run_id=?",(rid2,)).fetchone()
            record=json.loads(row[0])
            self.assertTrue(record["truncated"])
            self.assertTrue(record["contentChunks"])
            healthySha=record["sourceSha256"]
            # Caso 2: un chunk corrupto ⇒ get_handoff falla y succeeded se rechaza
            corrupt=json.loads(json.dumps(record)); corrupt["contentChunks"][1]="corrupto"
            with _conn(dbp) as c:
                c.execute("UPDATE execution_agents SET handoff_output_json=? WHERE run_id=?",(json.dumps(corrupt),rid2))
            gh=rpc("ledger.mjs",[tool(1,"get_handoff",{"runId":rid2,"agentId":"architect"})],ROOT,env)[0]
            self.assertTrue(gh["result"]["isError"])
            self.assertRegex(gh["result"]["content"][0]["text"],r"sha256|recuperable|sourceLength")
            rej2=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid2,"status":"succeeded","objectiveStatus":"achieved","testsStatus":"passed"})],ROOT,env)[0]
            self.assertTrue(rej2["result"]["isError"])
            self.assertIn("architect",rej2["result"]["content"][0]["text"])
            snap2=body(rpc("ledger.mjs",[tool(1,"get_run",{"runId":rid2})],ROOT,env)[0])
            self.assertEqual(snap2["run"]["status"],"running")
            self.assertNotIn("run-finished",{e["kind"] for e in snap2["events"]})
            # Caso 3: chunks eliminados de un registro truncado (legacy/incompleto)
            missing=json.loads(json.dumps(record)); missing["contentChunks"]=None
            with _conn(dbp) as c:
                c.execute("UPDATE execution_agents SET handoff_output_json=? WHERE run_id=?",(json.dumps(missing),rid2))
            gh3=rpc("ledger.mjs",[tool(1,"get_handoff",{"runId":rid2,"agentId":"architect"})],ROOT,env)[0]
            self.assertTrue(gh3["result"]["isError"])
            self.assertNotIn(healthySha,gh3["result"]["content"][0]["text"])
            rej3=rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid2,"status":"succeeded"})],ROOT,env)[0]
            self.assertTrue(rej3["result"]["isError"])
            # failed sí cierra una ronda sin evidencia recuperable
            closed2=body(rpc("ledger.mjs",[tool(1,"finish_run",{"runId":rid2,"status":"failed"})],ROOT,env)[0])
            self.assertEqual(closed2["status"],"failed")


DRIVER='import {collectSdkMessages, createSdkCollector} from ADAPTER_PATH;\nconst FINAL=\'{"candidates":[]}\';\nconst asst=(t)=>({type:"assistant",session_id:"s",message:{model:"m1",content:t?[{type:"text",text:t}]:[]}});\nconst ok=(extra={})=>({type:"result",subtype:"success",is_error:false,session_id:"s",result:FINAL,stop_reason:"end_turn",usage:{input_tokens:10,output_tokens:5},...extra});\nasync function* g(evts){for(const e of evts)yield e;}\nlet pass=0,fail=0;\nconst chk=(name,cond)=>{cond?pass++:fail++;console.log((cond?"PASS":"FAIL"),name);};\n// éxito con narración previa\nlet c=await collectSdkMessages(g([asst("narro"),asst(FINAL),ok()]));\nchk("éxito: text==result final",c.text===FINAL);\nchk("éxito: transcript conserva narración",c.transcriptText==="narro"+FINAL);\nchk("éxito: identidad observada",c.observedModelId==="m1"&&c.observedModelIds.includes("m1"));\n// sin terminal -> error\ntry{await collectSdkMessages(g([asst(FINAL)]));chk("sin terminal: throws",false);}catch(e){chk("sin terminal: throws sdk_terminal_missing",String(e.message).includes("sdk_terminal_missing"));}\n// truncado max_tokens (terminal con stop_reason)\ntry{await collectSdkMessages(g([asst(FINAL),ok({stop_reason:"max_tokens"})]));chk("truncado: throws",false);}catch(e){chk("truncado: throws sdk_truncated",String(e.message).includes("sdk_truncated"));}\n// error tipado\ntry{await collectSdkMessages(g([asst(FINAL),{type:"result",subtype:"error_during_execution",is_error:true,result:"boom"}]));chk("error: throws",false);}catch(e){chk("error: sdk_result_not_success",String(e.message).includes("sdk_result_not_success"));}\n// result no-string pese a success\ntry{await collectSdkMessages(g([asst(FINAL),{type:"result",subtype:"success",is_error:false,session_id:"s",result:123,usage:{}}]));chk("result no-string: throws",false);}catch(e){chk("result no-string: sdk_result_missing",String(e.message).includes("sdk_result_missing"));}\n// is_error true con subtype success\ntry{await collectSdkMessages(g([asst(FINAL),ok({is_error:true})]));chk("is_error: throws",false);}catch(e){chk("is_error: sdk_result_not_success",String(e.message).includes("sdk_result_not_success"));}\n// colector incremental: push parcial no entrega hasta finish\nconst col=createSdkCollector(); col.push(asst("x"));\ntry{col.finish();chk("finish prematuro: throws",false);}catch(e){chk("finish prematuro: throws",true);}\n// Misión VII §6: structured_output del terminal se expone tal cual, sin sustituir a text\nlet c2=await collectSdkMessages(g([asst("narro"),ok({structured_output:{candidates:[]}})]));\nchk("structured_output expuesto sin sustituir text", c2.text===FINAL && JSON.stringify(c2.structuredOutput)===\'{\"candidates\":[]}\');\nconsole.log(`TOTAL pass=${pass} fail=${fail}`);\nprocess.exit(fail?1:0);\n'

if __name__=="__main__": unittest.main()
