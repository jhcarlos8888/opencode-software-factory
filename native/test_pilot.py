import hashlib,json,os,pathlib,sqlite3,subprocess,sys,tempfile,time,unittest
ROOT=pathlib.Path(__file__).resolve().parent
PLUGIN=ROOT/"dist/factory"
def rpc(script,requests,cwd,env=None):
    p=subprocess.run(["node",str(PLUGIN/"runtime"/script)],input="".join(json.dumps(x)+"\n" for x in requests),text=True,capture_output=True,cwd=cwd,timeout=10,check=True,env=env)
    return [json.loads(x) for x in p.stdout.splitlines()]
def msg(i,method,params=None):
    return {"jsonrpc":"2.0","id":i,"method":method,"params":params or {}}
def tool(i,name,args): return msg(i,"tools/call",{"name":name,"arguments":args})
def body(r): return json.loads(r["result"]["content"][0]["text"])

def seed_assignments(d,agents=("architect","build","implementer","reviewer","tester","reverse","cloud-arbiter")):
    db=sqlite3.connect(os.path.join(d,"control-center","control-center.sqlite"))
    for agent in agents:
        db.execute("INSERT OR REPLACE INTO agent_assignments (agent_id,engine,model_id,permission_profile,permission_mode,enabled,updated_at) VALUES (?,'opencode','opencode-go/deepseek-v4.1-flash','read-only','manual',1,datetime('now'))",(agent,))
    db.commit(); db.close()

class Pilot(unittest.TestCase):
    def test_inventory(self):
        inv=json.loads((PLUGIN/"inventory.json").read_text())
        self.assertEqual(len(inv["skills"]),13)
        for k,v in inv["sha256"].items(): self.assertEqual(hashlib.sha256((PLUGIN/k).read_bytes()).hexdigest(),v)
        self.assertEqual(len(list((PLUGIN/"agents").glob("*.md"))),7)
        self.assertEqual(sorted(p.name for p in (PLUGIN/"commands").glob("*.md")),["assign.md","benchmark.md","build.md","certify.md","config.md","doctor.md","favorites.md","gateway.md","models.md","profile.md","providers.md","quota.md","resume.md","reverse.md","review.md","router.md","security.md","test.md","usage.md"])
        for skill in ("plan","status","workflow"): self.assertTrue((PLUGIN/"skills"/skill/"SKILL.md").is_file())
        hooks=json.loads((PLUGIN/"hooks"/"hooks.json").read_text())
        pre=hooks["hooks"]["PreToolUse"][0]
        self.assertEqual(pre["matcher"],"*")  # cobertura total: toda herramienta pasa por el Auditor
        post=hooks["hooks"]["PostToolUse"][0]
        self.assertEqual(post["matcher"],"*")  # recibos auténticos tras cada ejecución
        self.assertEqual(pre["hooks"][0]["onFailure"],"block")  # fail-closed ante fallo del runner
        marketplace=json.loads((PLUGIN.parent/".claude-plugin"/"marketplace.json").read_text())
        self.assertEqual(marketplace["plugins"][0]["source"],"./factory")  # estructura oficial de marketplace
        self.assertIn("Uninstall / rollback",(PLUGIN/"README.md").read_text())
    def test_planner(self):
        result=rpc("planner.mjs",[msg(1,"initialize"),msg(2,"tools/list"),tool(3,"plan_task",{"instructions":"Explícame este método"}),tool(4,"plan_task",{"instructions":"Corrige un botón","fullTeam":True}),tool(5,"plan_task",{"instructions":"x","fullTeam":"true"}),tool(6,"execute",{}),tool(7,"pilot_status",{}),tool(8,"detect_audit_intent",{"text":"full security audit del proyecto"}),tool(9,"detect_audit_intent",{"text":"fix the vulnerabilities found"}),tool(10,"detect_audit_intent",{"text":"revisa la seguridad del login"}),tool(11,"detect_audit_intent",{"text":"full security audit and fix the findings"}),tool(12,"detect_audit_intent",{"text":""})],ROOT)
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
            self.assertEqual({t["name"] for t in first[1]["result"]["tools"]},{"ledger_status","create_task","get_task","list_threads","record_specialist_report","record_evidence","start_run","get_run","record_run_evidence","cancel_run","finish_run","recover_state","record_handoff","verify_integrity","get_usage","list_grants","get_model_config"})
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
            self.assertIn("run-started",kinds); self.assertIn("hallazgo",kinds)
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
                tool(5,"run_delegation",{"runId":rid,"agentId":"architect"}),
                tool(6,"prepare_delegation",{"runId":rid,"agentId":"tester","instructions":"x"})],ROOT,env)
            for i in (0,1,2): self.assertTrue(r[i]["result"]["isError"])
            prep=body(r[3])
            self.assertEqual(prep["engine"],"opencode"); self.assertEqual(prep["modelId"],"opencode-go/deepseek-v4.1-flash")
            self.assertEqual(prep["provenance"],"runtime")
            self.assertIn("read-only",prep["contract"]["permissions"])
            self.assertTrue(prep["blocked"]); self.assertIn("presupuesto",prep["blocked"])
            blocked=body(r[4]); self.assertTrue(blocked["blocked"]); self.assertIn("presupuesto",blocked["reason"])
            self.assertTrue(r[5]["result"]["isError"])  # tester sin asignación opencode habilitada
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
        with tempfile.TemporaryDirectory() as state, tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,XDG_STATE_HOME=state)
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
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_ENABLED="1",FACTORY_NATIVE_OPENCODE_MOCK=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="60000")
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
            self.assertIn("HANDOFF-ID",result["resultText"])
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
                self.assertIn("HANDOFF-ID",body(r[0])["resultText"])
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
            self.assertTrue(body(rem_sim[0])["blocked"]); self.assertIn("Solo un run REAL",body(rem_sim[0])["reason"])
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
    def test_famr_router(self):
        import re as _re
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d)
            rpc("ledger.mjs",[tool(1,"create_task",{"objective":"FAMR2"})],ROOT,env)
            fixture="opencode-go/deepseek-v4.1-flash\nopenrouter/meta/muse-ember-1.1:free\ngroq/openai/gpt-oss-120b\nnvidia/z-ai/glm-5.3-flash\nlmstudio/qwen-local\n"
            disc=body(rpc("router.mjs",[tool(1,"discover_catalog",{"output":fixture})],ROOT,env)[0])
            self.assertEqual(disc["models"],5)
            elig={"priceVerifiedAt":"2026-12-01","toolsVerified":True,"privacyReviewed":True,"termsReviewed":True}
            payload={"version":1,"favorites":[],"assignments":[],
             "providers":[
              {"providerId":"opencode-go","harness":"opencode","kind":"subscription","privacy":"cloud","connectionRef":"env:FAKE_GO","enabled":True},
              {"providerId":"groq","harness":"opencode","kind":"free","privacy":"cloud","connectionRef":"env:FAKE_GROQ","enabled":True},
              {"providerId":"openrouter","harness":"opencode","kind":"free","privacy":"cloud","connectionRef":"env:FAKE_OR","enabled":True},
              {"providerId":"nvidia","harness":"opencode","kind":"free","privacy":"cloud","connectionRef":"env:FAKE_NV","enabled":True},
              {"providerId":"lmstudio","harness":"opencode","kind":"local","privacy":"local","connectionRef":"local:lmstudio","enabled":True}],
             "models":[
              {"providerId":"opencode-go","modelId":"deepseek-v4.1-flash","exactId":"opencode-go/deepseek-v4.1-flash","costClass":"subscription","quotaKind":"unknown","capabilities":{"tools":True},"eligibility":elig},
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
        import socket,urllib.request,urllib.error
        # --- Adaptador Claude: contrato con queryFn falsa (sin proveedor real) ---
        with tempfile.TemporaryDirectory() as d:
            mod=pathlib.Path(d,"fake-query.mjs")
            mod.write_text("export async function queryClaudeNative(req){ if(req.prompt.includes('CANCEL')){ const e=new Error('cancelled'); throw e;} return {text:'respuesta de contrato',usage:{inputTokens:10,outputTokens:5},sessionId:'sess-contract-1',events:['message_start','message_stop'],toolsUsed:req.tools}; }\n")
            def run_adapter(payload,env_extra=None):
                env=dict(os.environ,FACTORY_NATIVE_CLAUDE_QUERY_MODULE=str(mod)); env.update(env_extra or {})
                r=subprocess.run(["node",str(PLUGIN/"runtime"/"claude-adapter.mjs")],input=json.dumps(payload),text=True,capture_output=True,timeout=30,env=env,cwd=ROOT)
                return r.returncode,(json.loads(r.stdout) if r.stdout.strip() else {})
            code,out=run_adapter({"prompt":"hola","modelId":"anthropic/claude-sonnet-4-5","cwd":d,"permissionProfile":"read-only"})
            self.assertEqual(code,0,out); self.assertEqual(out["sessionId"],"sess-contract-1"); self.assertEqual(out["usage"]["inputTokens"],10)
            self.assertIn("Read",out["toolsUsed"]); self.assertNotIn("Bash",out["toolsUsed"])  # read-only
            code,out=run_adapter({"prompt":"CANCEL","modelId":"x/y","cwd":d})
            self.assertEqual(code,2); self.assertEqual(out["code"],"cancelled")
            # Sin queryFn ni SDK ⇒ fail-closed not-implemented (jamás éxito fingido)
            r=subprocess.run(["node",str(PLUGIN/"runtime"/"claude-adapter.mjs")],input=json.dumps({"prompt":"hola","modelId":"x/y","cwd":d}),text=True,capture_output=True,timeout=30,cwd=ROOT)
            self.assertEqual(r.returncode,3); self.assertIn("claude_engine_not_implemented_productively",r.stdout)
            # --- Gateway: upstream OpenAI-compatible FALSO local (solo contrato) ---
            from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
            seen={}
            class Up(BaseHTTPRequestHandler):
                def log_message(self,*a): pass
                def do_POST(self):
                    body=json.loads(self.rfile.read(int(self.headers.get("content-length",0))))
                    seen["last"]=body; seen["auth"]=self.headers.get("authorization")
                    model=body.get("model","")
                    if "rate" in model:
                        self.send_response(429); self.send_header("retry-after","42"); self.end_headers(); self.wfile.write(b'{"error":"slow"}'); return
                    if body.get("stream"):
                        self.send_response(200); self.send_header("content-type","text/event-stream"); self.end_headers()
                        for chunk in [{"choices":[{"delta":{"content":"hola "}}]},{"choices":[{"delta":{"content":"mundo"}}]},{"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}]:
                            self.wfile.write(("data: "+json.dumps(chunk)+"\n\n").encode())
                        self.wfile.write(b"data: [DONE]\n\n"); return
                    self.send_response(200); self.send_header("content-type","application/json"); self.end_headers()
                    msg={"choices":[{"message":{"content":"respuesta upstream","tool_calls":[{"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\"path\":\"README.md\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":11,"completion_tokens":7}}
                    self.wfile.write(json.dumps(msg).encode())
            up=ThreadingHTTPServer(("127.0.0.1",0),Up); uport=up.server_address[1]
            import threading; threading.Thread(target=up.serve_forever,daemon=True).start()
            sock=socket.socket(); sock.bind(("127.0.0.1",0)); gport=sock.getsockname()[1]; sock.close()
            env=dict(os.environ,FACTORY_GATEWAY_PORT=str(gport),FACTORY_GATEWAY_TOKEN="gw-test-token",FACTORY_GATEWAY_UPSTREAM_BASE=f"http://127.0.0.1:{uport}/v1",FACTORY_GATEWAY_UPSTREAM_KEY_ENV="FAKE_UP_KEY",FAKE_UP_KEY="up-secret",FACTORY_GATEWAY_MODELS="openrouter/meta/muse-ember-1.1:free,groq/openai/gpt-oss-120b,opencode/deepseek-v4.1-flash,groq/rate-model")
            gw=subprocess.Popen(["node",str(PLUGIN/"runtime"/"gateway.mjs")],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,env=env,cwd=ROOT)
            def gwreq(path,payload=None,token="gw-test-token",method=None):
                data=json.dumps(payload).encode() if payload is not None else None
                rq=urllib.request.Request(f"http://127.0.0.1:{gport}{path}",data=data,method=method or ("POST" if data else "GET"),headers={"content-type":"application/json",**({"authorization":f"Bearer {token}"} if token else {})})
                try:
                    with urllib.request.urlopen(rq,timeout=10) as resp: return resp.status,dict(resp.headers),resp.read().decode()
                except urllib.error.HTTPError as e: return e.code,dict(e.headers),e.read().decode()
            try:
                for _ in range(50):
                    try:
                        code,_,body=gwreq("/healthz",token=None)
                        if code==200: break
                    except Exception: time.sleep(0.1)
                self.assertEqual(code,200)
                code,_,_=gwreq("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":"hola"}]},token=None)
                self.assertEqual(code,401)  # sin auth no hay gateway
                code,_,body=gwreq("/v1/messages",{"model":"opencode/deepseek-v4.1-flash","messages":[{"role":"user","content":"hola"}]})
                self.assertEqual(code,403)  # prefijo opencode/ denegado (OpenCode Free no es upstream)
                code,_,body=gwreq("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":"lee"},{"role":"assistant","content":[{"type":"tool_use","id":"call_1","name":"read_file","input":{"path":"README.md"}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_1","content":"contenido"}]}]})
                self.assertEqual(code,200,body)
                parsed=json.loads(body)
                tus=[b for b in parsed["content"] if b["type"]=="tool_use"]
                self.assertEqual(tus[0]["input"],{"path":"README.md"}); self.assertEqual(parsed["stop_reason"],"tool_use")
                self.assertEqual(parsed["usage"]["input_tokens"],11)
                self.assertEqual(seen["auth"],"Bearer up-secret")  # clave solo por env del proceso gateway
                code,_,body=gwreq("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_x","content":"huérfano"}]}]})
                self.assertEqual(code,400)  # tool_result huérfano: jamás inventar la llamada
                code,hdrs,body=gwreq("/v1/messages",{"model":"groq/openai/gpt-oss-120b","messages":[{"role":"user","content":"hola"}],"stream":True})
                self.assertEqual(code,200); self.assertIn("message_stop",body); self.assertIn("hola",body)
                code,hdrs,body=gwreq("/v1/messages",{"model":"groq/rate-model","messages":[{"role":"user","content":"hola"}]})
                self.assertEqual(code,429); self.assertEqual(hdrs.get("retry-after"),"42")  # Retry-After del upstream respetado
            finally:
                gw.terminate()
                try: gw.wait(timeout=5)
                except Exception: gw.kill()
                up.shutdown()
    def test_famr_delegate_guard(self):
        mock=str(ROOT/"test"/"opencode-mock.mjs")
        with tempfile.TemporaryDirectory() as d:
            env=dict(os.environ,FACTORY_STATE_DIR=d,FACTORY_NATIVE_OPENCODE_REAL="1",FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="100000",FACTORY_NATIVE_OPENCODE_REAL_BINARY=mock,FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="30000")
            tid=body(rpc("ledger.mjs",[tool(1,"create_task",{"objective":"Guardia FAMR"})],ROOT,env)[0])["threadId"]
            seed_assignments(d,agents=("architect",))
            rid=body(rpc("ledger.mjs",[tool(1,"start_run",{"threadId":tid,"roster":["architect"]})],ROOT,env)[0])["runId"]
            dbp=os.path.join(d,"control-center","control-center.sqlite")
            c=sqlite3.connect(dbp)
            c.executescript("CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'cloud', connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL);")
            c.execute("INSERT INTO router_providers VALUES ('opencode-go','opencode',NULL,'free','cloud','env:FAKE',1,NULL,'2026-01-01')")
            c.execute("INSERT INTO router_agent_prefs VALUES ('architect',?,?)",(json.dumps({"preferredEngine":"opencode","providerPolicy":"subscription-only"}),"2026-01-01"))
            c.commit(); c.close()
            blocked=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"x"})],ROOT,env)[0])
            self.assertTrue(blocked["blocked"]); self.assertIn("FAMR",blocked["reason"]); self.assertIn("subscription-only",blocked["reason"])
            # Pref alineada con la asignación ⇒ ejecuta (contrato) y la reserva se liquida
            c=sqlite3.connect(dbp); c.execute("UPDATE router_agent_prefs SET payload_json=? WHERE agent_id='architect'",(json.dumps({"preferredEngine":"opencode","providerPolicy":"subscription+free"}),)); c.commit(); c.close()
            ok=body(rpc("delegate.mjs",[tool(1,"run_delegation",{"runId":rid,"agentId":"architect","instructions":"Analiza"})],ROOT,env)[0])
            self.assertEqual(ok["mode"],"contract-test")
            c=sqlite3.connect(dbp)
            rows=c.execute("SELECT state FROM router_budget_reservations").fetchall(); c.close()
            self.assertTrue(rows and all(s[0] in ("settled","settled_unknown") for s in rows))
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
            self.assertIn("HANDOFF-ID",result["resultText"])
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
            self.assertEqual(usageRecord["usage"],{"input":1234,"output":567})
            usageTotals=rpc("ledger.mjs",[tool(1,"get_usage",{"threadId":tid})],ROOT,env)
            totals=body(usageTotals[0])
            self.assertEqual(totals["structuredUsageEvents"],1)
            self.assertEqual(totals["observedUsage"],{"input":1234,"output":567})
            self.assertIn("bloqueado",totals["modes"]["real"])
    def hook(self,payload):
        p=subprocess.run(["node",str(PLUGIN/"runtime"/"auditor-hook.mjs")],input=payload,text=True,capture_output=True,cwd=ROOT,timeout=10)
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
              t("mcp__otro_servidor__alguna_tool",{})]
        for rc,err,out in asks:
            self.assertEqual(rc,0); decision=json.loads(out)["hookSpecificOutput"]
            self.assertEqual(decision["permissionDecision"],"ask")
            self.assertEqual(decision["hookEventName"],"PreToolUse")
        # Allow: exit 0 sin salida estructurada
        for rc,_,out in [t("Read",{}),
                     t("Task",{"description":"delegación"}),
                     t("mcp__plugin_factory_filesystem__read_file",{"path":"README.md"}),
                     t("mcp__plugin_factory_planner__pilot_status",{}),
                     t("mcp__plugin_factory_ledger__get_task",{"threadId":"x"}),
                     t("mcp__plugin_factory_delegate__delegate_status",{}),
                     t("mcp__plugin_factory_audit__audit_status",{})]:
            self.assertEqual(rc,0); self.assertEqual(out.strip(),"")
if __name__=="__main__": unittest.main()
