#!/usr/bin/env node
// Mock controlado de `opencode serve` para pruebas E2E simuladas del adaptador
// nativo. Implementa el subconjunto del contrato HTTP real que usa la fábrica:
// password en logs, /api/info, /api/session (create/get), /prompt, la espera
// experimental de inactividad, /message, /interrupt y DELETE. Sin red externa,
// sin modelo, sin TUI. La respuesta del "especialista" incluye un secreto para
// verificar que el adaptador redacta antes de persistir.
import {createServer} from "node:http";
import {appendFileSync} from "node:fs";

const args=process.argv.slice(2);
const portIdx=args.indexOf("--port");
const port=portIdx>=0?Number(args[portIdx+1]):4096;

const sessions=new Map();
const password="mock-password-4711";
const readBody=req=>new Promise(resolve=>{let raw="";req.on("data",c=>raw+=c);req.on("end",()=>{try{resolve(raw?JSON.parse(raw):{});}catch{resolve({});}});});

const server=createServer(async (req,res)=>{
 const url=new URL(req.url??"/","http://localhost");
 const send=(status,body)=>{res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(body));};
 const auth=req.headers.authorization??"";
 if(!auth.includes(Buffer.from("opencode:"+password).toString("base64"))){send(401,{error:"unauthorized"});return;}
 const path=url.pathname;
 const sessMatch=path.match(/^\/api\/session\/([^/]+)$/);
 const sessMatchSub=path.match(/^\/api\/session\/([^/]+)\/(.+)$/);
 if(path==="/api/info"){send(200,{version:"2.1.4-mock"});return;}
 if(path==="/api/session"&&req.method==="POST"){
  const body=await readBody(req);
  const id="sess_mock_"+(sessions.size+1);
  sessions.set(id,{id,prompted:false,projectID:"proj_mock",model:body.model??null,messages:[]});
  if(process.env.FACTORY_MOCK_SESSION_LOG){try{appendFileSync(process.env.FACTORY_MOCK_SESSION_LOG,JSON.stringify({id,model:body.model??null,permissions:body.permissions??null})+"\n");}catch{}}
  send(200,{data:{id,projectID:"proj_mock"}});
  return;
 }
 if(sessMatch&&req.method==="GET"){
  const s=sessions.get(sessMatch[1]);
  if(!s){send(404,{error:"not_found"});return;}
  send(200,{data:s.noTelemetry?{id:s.id,projectID:s.projectID}:{id:s.id,projectID:s.projectID,tokens:{input:1234,output:567,reasoning:10,cache:{read:100,write:2}}}});
  return;
 }
 if(sessMatch&&req.method==="DELETE"){sessions.delete(sessMatch[1]);send(200,{});return;}
 if(sessMatchSub){
  const id=sessMatchSub[1],sub=sessMatchSub[2],s=sessions.get(id);
  if(!s){send(404,{error:"not_found"});return;}
  if(sub==="prompt"&&req.method==="POST"){
   const body=await readBody(req);
   const text=String(body.text??"");
   // C1.1 (opt-in): registro de prompts recibidos para pruebas P4. Solo con
   // FACTORY_MOCK_PROMPT_LOG definido; una línea JSON por prompt. Sin la
   // variable el comportamiento es idéntico al previo.
   if(process.env.FACTORY_MOCK_PROMPT_LOG){try{appendFileSync(process.env.FACTORY_MOCK_PROMPT_LOG,JSON.stringify({sessionId:id,prompt:text})+"\n");}catch{}}
   // Modo auditoría (contrato): solo para prompts del orquestador, marcados con
   // "FASE N ·", "Unidad de cobertura" o "Fingerprint". Las delegaciones
   // ordinarias conservan la respuesta de handoff.
   const auditPrompt=/FASE \d · |Unidad de cobertura|Fingerprint/.test(text);
   if(auditPrompt)s.promptCount=(s.promptCount??0)+1;
   const structured=(()=>{
    if(text.includes("REVALIDACIÓN FOCALIZADA DE UN HALLAZGO")){
     // Contrato del verificador focalizado: decisión fixed + registro rejected + citas literales
     const fp=(text.match(/Fingerprint: (\S+)/)??[])[1]??"fp-desconocido";
     return JSON.stringify({fingerprint:fp,decision:"fixed",record:{fingerprint:fp,verdict:"rejected",title:"Reclamo descartado tras remediación (contrato)",description:"La ruta remediada cierra la frontera antes del cambio.",claimed_root_cause:"causa original alegada",trace:[{kind:"entrypoint",file:"src/api/handler.ts",line:1,scope:"handle",description:"Entrada de atacante."}],evidence:[{file:"src/api/handler.ts",line:1,description:"Comprobación de propiedad presente tras la remediación."}],reason:"la comprobación ahora precede al cambio"},source_checks:[{file:"src/api/handler.ts",line:1,quote:"verifyOwnershipOrReject();"}]});
    }
    if(text.includes("Fingerprint")){
     const fp=(text.match(/Fingerprint: (\S+)/)??[])[1]??"fp-desconocido";
     const record={verdict:"confirmed",fingerprint:fp,title:"Comprobación de propiedad ausente",description:"Un atacante alcanza una operación sin la comprobación prevista.",root_cause:"handle omite la comprobación antes de cambiar el objeto.",intended_behavior:"Solo el propietario puede cambiar el objeto.",trace:[{kind:"entrypoint",file:"src/api/handler.ts",line:10,scope:"handle",description:"Entrada de atacante."}],evidence:[{file:"src/api/handler.ts",line:10,description:"Falta la comprobación requerida."}],conditions:[],execution:{attacker_perspective:"usuario remoto sin privilegios",payloads:["identificador ajeno"],instructions:["enviar el identificador"],observed_result:"el objeto ajeno cambia"},remediation:{strategy:"comprobar la propiedad antes del cambio"},severity:{likelihood:{score:"medium",reason:"operación directa"},impact:{score:"medium",reason:"cambio de un objeto protegido"},overall_severity:"medium"},confidence:{score:"high",reason:"ruta y resultado reproducidos"}};
     return JSON.stringify({decision:"verified",fingerprint:fp,reason:"frontera confirmada en la fuente (contrato)",record,...(text.includes("Perfil quick")?{final_record_verification:{fingerprint:fp,decision:"verified"}}:{})});
    }
    if(text.includes("Unidad de cobertura")){
     const unit=(text.match(/Unidad de cobertura: (\S+)/)??[])[1]??"";
     const surface=(text.match(/Superficie: (\S+)/)??[])[1]??"src/api";
     const n=(s.hunterCount=(s.hunterCount??0)+1);
     const unitFiles=surface==="src/lib"?["src/lib/index.ts"]:["src/api/handler.ts","src/api/util.ts"];
     return JSON.stringify({unit_id:unit,candidates:[{fingerprint:"fp-"+n,title:"Candidato "+n,description:"Frontera cruzada demostrada en la fuente (contrato).",location:unitFiles[0]+":10",boundary:"frontera de autorización",impact:"lectura no autorizada"}],covered_paths:unitFiles,uncovered:[]});
    }
    if(/FASE 1 · RECONOCIMIENTO/.test(text)){
     return JSON.stringify({surfaces:[{path:"src/api",boundary:"src/api#trust-boundary",subsystem:"src",attack_class:"ATTACK-CLASSES.md#Coverage"},{path:"src/lib",boundary:"src/lib#trust-boundary",subsystem:"src",attack_class:"ATTACK-CLASSES.md#Coverage"}],prior_evidence:[],build_paths:[]});
    }
    return JSON.stringify({stop:true,missing_units:[],reassign_ids:[]});
   })();
   const respond=()=>{
    // Telemetría con la forma REAL del ejecutor v2: tokens por mensaje
    // assistant (suma 1234/567, caché 100/2). SIN_TELEMETRIA reproduce la
    // ausencia total de telemetría (consumo desconocido, jamás estimado).
    s.noTelemetry=text.includes("SIN_TELEMETRIA");
    const hid=(text.match(/HANDOFF-[A-Z0-9]+-[0-9A-F]{8}/g)??[]).at(-1);
    // Opt-in RC8 (solo si el prompt contiene INFORME_LARGO_<n>): informe
    // sintético largo y determinista, con un dato crítico al FINAL y un
    // secreto cerca del final para verificar redacción. Se calcula en una
    // variable APARTE (longReport): `report` se mantiene const con el literal
    // original para que la inyección de sonda de las pruebas (replace exacto
    // del literal `const report=...`) siga aplicando. Sin el disparador el
    // mock conserva el comportamiento previo.
    const longMatch=text.match(/INFORME_LARGO_(\d+)/);
    const longReport=(!auditPrompt&&longMatch)?(()=>{
     const n=longMatch[1];
     const target=n==="1"?13000:n==="2"?52000:12000+1000*Number(n);
     const line="Detalle determinista de la revisión estática: sección verificada sin hallazgos adicionales. ";
     let body="Informe largo sintético (INFORME_LARGO_"+n+") del especialista simulado: análisis estático completado sobre el alcance entregado.\n";
     while(body.length<target)body+=line;
     body+="\nSección final: credenciales de prueba password=mock-secret-value para verificar redacción.\nDATO_CRITICO_FINAL_9f3a_"+n;
     return (hid?hid+"\n\n":"")+body;
    })():null;
    const report=auditPrompt?structured:((hid?hid+"\n\n":"HANDOFF-ID: ninguna (delegación simulada). ")+"Informe del especialista simulado: análisis estático completado sobre el alcance entregado. Credenciales de prueba password=mock-secret-value para verificar redacción.");
    const t1=s.noTelemetry?undefined:{input:1000,output:500,reasoning:7,cache:{read:80,write:2}};
    const t2=s.noTelemetry?undefined:{input:234,output:67,reasoning:3,cache:{read:20,write:0}};
    s.messages=[
     {id:"msg_user_1",info:{role:"user",finish:"stop"},parts:[{type:"text",text}]},
     {id:"msg_assistant_1",info:{role:"assistant",finish:"tool-calls",...(t1?{tokens:t1,cost:0}:{})},parts:[{type:"tool",tool:"read"}]},
     {id:"msg_assistant_2",info:{role:"assistant",finish:"stop",...(t2?{tokens:t2,cost:0}:{})},parts:[{type:"text",text:(!auditPrompt&&text.includes("SOLO_ID_HANDOFF"))?hid:(!auditPrompt&&longMatch)?longReport:report}]}
    ];
    s.prompted=true;
   };
   if(text.includes("LENTO_")){ setTimeout(respond,12000); } else { respond(); }
   send(200,{});
   return;
  }
  if(sub==="message"&&req.method==="GET"){send(200,{data:s.messages});return;}
  if(sub==="interrupt"&&req.method==="POST"){s.prompted=false;send(200,{});return;}
  if(sub==="permission"&&req.method==="GET"){send(200,{data:[]});return;}
  if(sub==="form"&&req.method==="GET"){send(200,{data:[]});return;}
 }
 if(/^\/api\/experimental\/session\/([^/]+)\/wait$/.test(path)&&req.method==="POST"){
  const id=path.match(/^\/api\/experimental\/session\/([^/]+)\/wait$/)[1];
  const s=sessions.get(id);
  if(!s){send(404,{error:"not_found"});return;}
  const started=Date.now();
  const poll=setInterval(()=>{
   if(s.prompted||Date.now()-started>8000){clearInterval(poll);send(200,{});}
  },50);
  req.on("close",()=>clearInterval(poll));
  return;
 }
 send(404,{error:"route_not_found:"+path});
});
server.listen(port,"127.0.0.1",()=>{
 // Contraseña publicada SOLO después de escuchar: evita la carrera ECONNREFUSED.
 process.stderr.write(`mock listening ${port}\n`);
 process.stderr.write(`opencode mock server password ${password}\n`);
 process.stderr.write(`server password ${password}\n`);
});
