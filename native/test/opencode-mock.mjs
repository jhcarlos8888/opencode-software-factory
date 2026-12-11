#!/usr/bin/env node
// Mock controlado de `opencode serve` para pruebas E2E simuladas del adaptador
// nativo. Implementa el subconjunto del contrato HTTP real que usa la fábrica:
// password en logs, /api/info, /api/session (create/get), /prompt, la espera
// experimental de inactividad, /message, /interrupt y DELETE. Sin red externa,
// sin modelo, sin TUI. La respuesta del "especialista" incluye un secreto para
// verificar que el adaptador redacta antes de persistir.
import {createServer} from "node:http";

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
  send(200,{data:{id,projectID:"proj_mock"}});
  return;
 }
 if(sessMatch&&req.method==="GET"){
  const s=sessions.get(sessMatch[1]);
  if(!s){send(404,{error:"not_found"});return;}
  send(200,{data:{id:s.id,projectID:s.projectID,usage:{input:1234,output:567}}});
  return;
 }
 if(sessMatch&&req.method==="DELETE"){sessions.delete(sessMatch[1]);send(200,{});return;}
 if(sessMatchSub){
  const id=sessMatchSub[1],sub=sessMatchSub[2],s=sessions.get(id);
  if(!s){send(404,{error:"not_found"});return;}
  if(sub==="prompt"&&req.method==="POST"){
   const body=await readBody(req);
   const respond=()=>{
    s.messages=[
     {id:"msg_user_1",info:{role:"user",finish:"stop"},parts:[{type:"text",text:String(body.text??"")}]},
     {id:"msg_assistant_1",info:{role:"assistant",finish:"stop"},parts:[{type:"text",text:"HANDOFF-ID: ninguna (delegación simulada). Informe del especialista simulado: análisis estático completado sobre el alcance entregado. Credenciales de prueba password=mock-secret-value para verificar redacción."}]}
    ];
    s.prompted=true;
   };
   if(String(body.text??"").includes("LENTO_")){ setTimeout(respond,12000); } else { respond(); }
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
