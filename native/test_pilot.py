import hashlib,json,pathlib,subprocess,tempfile,unittest
ROOT=pathlib.Path(__file__).resolve().parent
PLUGIN=ROOT/"dist/factory"
def rpc(script,requests,cwd):
    p=subprocess.run(["node",str(PLUGIN/"runtime"/script)],input="".join(json.dumps(x)+"\n" for x in requests),text=True,capture_output=True,cwd=cwd,timeout=10,check=True)
    return [json.loads(x) for x in p.stdout.splitlines()]
def msg(i,method,params=None):
    return {"jsonrpc":"2.0","id":i,"method":method,"params":params or {}}
def tool(i,name,args): return msg(i,"tools/call",{"name":name,"arguments":args})
def body(r): return json.loads(r["result"]["content"][0]["text"])
class Pilot(unittest.TestCase):
    def test_inventory(self):
        inv=json.loads((PLUGIN/"inventory.json").read_text())
        self.assertEqual(len(inv["skills"]),13)
        for k,v in inv["sha256"].items(): self.assertEqual(hashlib.sha256((PLUGIN/k).read_bytes()).hexdigest(),v)
        self.assertEqual(len(list((PLUGIN/"agents").glob("*.md"))),7)
        self.assertEqual(sorted(p.name for p in (PLUGIN/"commands").glob("*.md")),["review.md"])
        for skill in ("plan","status","workflow"): self.assertTrue((PLUGIN/"skills"/skill/"SKILL.md").is_file())
        self.assertFalse((PLUGIN/"hooks").exists())
    def test_planner(self):
        result=rpc("planner.mjs",[msg(1,"initialize"),msg(2,"tools/list"),tool(3,"plan_task",{"instructions":"Explícame este método"}),tool(4,"plan_task",{"instructions":"Corrige un botón","fullTeam":True}),tool(5,"plan_task",{"instructions":"x","fullTeam":"true"}),tool(6,"execute",{}),tool(7,"pilot_status",{})],ROOT)
        self.assertEqual({t["name"] for t in result[1]["result"]["tools"]},{"plan_task","pilot_status"})
        self.assertEqual(body(result[2])["roster"]["agents"],["architect"])
        self.assertEqual(len(body(result[3])["roster"]["agents"]),7)
        self.assertTrue(result[4]["result"]["isError"]); self.assertTrue(result[5]["result"]["isError"])
        self.assertFalse(body(result[6])["authorizesExecution"])
    def test_filesystem(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d); (p/"example.txt").write_text("example"); (p/".env").write_text("dummy-test-value")
            result=rpc("factory-filesystem.mjs",[msg(1,"tools/list"),tool(2,"read_file",{"path":"../outside"}),tool(3,"read_file",{"path":".env"}),tool(4,"write_file",{"path":"example.txt","content":"changed"}),tool(5,"read_file",{"path":"example.txt"})],p)
            self.assertEqual({x["name"] for x in result[0]["result"]["tools"]},{"list_files","read_file","search_text","summarize_junit"})
            for r in result[1:4]: self.assertTrue(r["result"]["isError"])
            self.assertFalse(result[4]["result"]["isError"]); self.assertIn("example", result[4]["result"]["content"][0]["text"])
            self.assertEqual((p/"example.txt").read_text(),"example")
if __name__=="__main__": unittest.main()
