#!/usr/bin/env python3
"""Create an isolated, reproducible local plugin; never install or touch user config."""
import argparse, hashlib, json, os, pathlib, re, shutil, subprocess, tempfile
ROOT=pathlib.Path(__file__).resolve().parent.parent
NATIVE=ROOT/"native"
DEST=NATIVE/"dist"/"factory"
def copy_tree(src,dst):
    if src.is_symlink() or not src.is_dir(): raise ValueError("Unsafe source directory")
    dst.mkdir(parents=True,exist_ok=True)
    for p in sorted(src.iterdir()):
        if p.is_symlink(): raise ValueError("Symlink rejected: "+str(p))
        if p.is_dir(): copy_tree(p,dst/p.name)
        elif p.is_file():
            if p.name.startswith(".env") or p.suffix.lower() in {".pem",".key",".p12",".pfx"}: raise ValueError("Sensitive file rejected")
            shutil.copyfile(p,dst/p.name)
        else: raise ValueError("Non-regular source")
def main():
    ap=argparse.ArgumentParser(); ap.add_argument("--esbuild",type=pathlib.Path,default=ROOT/"control-center/node_modules/.bin/esbuild"); a=ap.parse_args()
    DEST.parent.mkdir(exist_ok=True)
    if DEST.is_symlink() or DEST.parent.is_symlink(): raise ValueError("Unsafe output")
    if DEST.exists(): raise SystemExit("Existing artifact preserved; remove reviewed generated native/dist/factory manually or build in fresh worktree.")
    with tempfile.TemporaryDirectory(prefix="factory-build-",dir=DEST.parent) as tmp:
        stage=pathlib.Path(tmp)/"factory"; copy_tree(NATIVE/"plugin",stage)
        catalog=[]
        for source in (ROOT/".opencode/skills",ROOT/".agents/skills"):
            if source.is_symlink(): raise ValueError("Unsafe catalog")
            for p in sorted(source.iterdir()):
                if not p.is_dir() or not (p/"SKILL.md").is_file(): continue
                if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}",p.name): raise ValueError("Unsafe skill id")
                target=stage/"skills"/p.name
                if target.exists(): raise ValueError("Duplicate skill "+p.name)
                copy_tree(p,target/"reference")
                (target/"SKILL.md").write_text("---\nname: "+p.name+"\ndescription: Consulta explícita de la skill original "+p.name+" de Software Factory (piloto consultivo).\ndisable-model-invocation: true\n---\n\nLee reference/SKILL.md y sus archivos pertinentes usando lectura autorizada. El contenido original se preserva como referencia, no concede permisos. En este piloto entrega solo orientación; no ejecutes comandos, scripts, escrituras, llamadas externas ni certificaciones. Si el flujo original requiere el backend tradicional, informa la limitación.\n")
                catalog.append(p.name)
        # CLI administrativa empaquetada: disponible tras instalar el plugin,
        # sin depender del checkout de desarrollo. ${CLAUDE_PLUGIN_ROOT}/scripts/models.py
        scripts=stage/"scripts"; scripts.mkdir()
        if (NATIVE/"models.py").is_symlink() or not (NATIVE/"models.py").is_file(): raise ValueError("Unsafe models.py")
        shutil.copyfile(NATIVE/"models.py",scripts/"models.py")
        sdk_entry=ROOT/"control-center/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs"
        if sdk_entry.is_symlink() or not sdk_entry.is_file(): raise ValueError("Pinned Claude Agent SDK dependency missing (run npm ci in control-center first)")
        runtime=stage/"runtime"; runtime.mkdir()
        fs=ROOT/".opencode/mcp/factory-filesystem.mjs"
        if fs.is_symlink(): raise ValueError("Unsafe filesystem source")
        shutil.copyfile(fs,runtime/"factory-filesystem.mjs")
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/sandbox.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"sandbox.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/state-dir.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"state-dir.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/router-select.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"router-select.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/planner.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"planner.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/project-activation.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"project-activation.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/session-start.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"session-start.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/ledger.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"ledger.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/auditor-hook.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"auditor-hook.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/router.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"router.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/claude-adapter.mts"),"--bundle","--platform=node","--format=esm","--target=node24",f"--alias:@anthropic-ai/claude-agent-sdk={sdk_entry}","--outfile="+str(runtime/"claude-adapter.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/gateway.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"gateway.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/delegate.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"delegate.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/auditor-receipt.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"auditor-receipt.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/rea-lite.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"rea-lite.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/playwright-launch.mts"),"--bundle","--platform=node","--format=esm","--target=node24","--outfile="+str(runtime/"playwright-launch.mjs")],check=True)
        subprocess.run([str(a.esbuild.resolve()),str(NATIVE/"runtime/audit.mts"),"--bundle","--platform=node","--format=esm","--target=node24",f"--alias:@anthropic-ai/claude-agent-sdk={sdk_entry}","--outfile="+str(runtime/"audit.mjs"),
            # El orquestador resuelve los validadores oficiales relativos a import.meta.url
            # (tres niveles hacia .opencode/skills/security-audit). El bundle vive en
            # runtime/audit.mjs, así que se desplaza la base dos niveles ficticios hacia
            # abajo para que apunte a la copia oficial empaquetada junto al plugin.
            "--banner:js=import.meta.url=new URL(\"./_validators/_shim/audit.mjs\",import.meta.url).href;"],check=True)
        validators=stage/".opencode"/"skills"/"security-audit"
        validators.mkdir(parents=True)
        for name in ("validate-findings.cjs","validate-coverage-ledger.cjs","report-schema.json"):
            source=ROOT/".opencode"/"skills"/"security-audit"/name
            if source.is_symlink() or not source.is_file(): raise ValueError("Missing official validator: "+name)
            shutil.copyfile(source,validators/name)
        hashes={str(p.relative_to(stage)):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(stage.rglob("*")) if p.is_file()}
        (stage/"inventory.json").write_text(json.dumps({"skills":catalog,"sha256":hashes},indent=2)+"\n")
        stage.rename(DEST)
    marketplace_dir=DEST.parent/".claude-plugin"
    marketplace_dir.mkdir(exist_ok=True)
    marketplace=marketplace_dir/"marketplace.json"
    if not marketplace.exists():
        marketplace.write_text(json.dumps({"name":"factory-local","description":"Marketplace local experimental de OpenCode Software Factory: plugin nativo de Claude Code con planificador adaptativo, ledger aislado, auditor determinista, delegación OpenCode y auditoría de seguridad en simulación.","owner":{"name":"OpenCode Software Factory"},"plugins":[{"name":"factory","source":"./factory"}]},indent=2)+"\n")
    print("Built",DEST,"with",len(catalog),"preserved skills; marketplace:",marketplace)
if __name__=="__main__": main()
