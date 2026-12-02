export const recipes = [
  {command:"npm run typecheck",family:"Node.js",script:"typecheck"},
  {command:"npm run verify",family:"Node.js",script:"verify"},
  {command:"npm run check",family:"Node.js",script:"check"},
  {command:"npm run build",family:"Node.js",script:"build"},
  {command:"python3 -m unittest discover",family:"Python"},
  {command:"./mvnw -o test",family:"Maven"},
  {command:"./gradlew test --offline",family:"Gradle"}
] as const;
export function testCatalog(){return recipes.map(({command,family})=>({command,family}));}
export function catalogTestCandidate(command:string):boolean{return recipes.some(r=>r.command===command)||/^(?:npm test|npm run (?:test(?::[a-z0-9][a-z0-9_-]{0,39})?|doctor|vision:model))$/.test(command);}
function normalize(text:string){return text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();}
/** Explicit mandatory lists in the original user instruction, not handoffs.
 * A heading must be standalone, followed by exact command-only list items.
 * Scoped restrictions on real assessments remain restrictions, not a ban on local tests. */
export function testInstructionsProhibit(instructions:string):boolean {
 const text=normalize(instructions).replace(/^\s*no realices pruebas sobre evaluaciones academicas reales ni eludas mecanismos de integridad\.\s*/gm, "");
 return /\b(?:no|nunca|sin|evita|prohibid\w*)\b[^.!;\n]{0,120}\b(?:ejecut\w*|corr\w*|lanz\w*|realiz\w*|pruebas?|tests?|build|compil\w*)\b[^.!;\n]{0,60}\b(?:pruebas?|tests?|npm|build)\b|\bsolo lectura\b|\b(?:no|nunca)\s+(?:ejecut\w*|corr\w*|lanz\w*|realiz\w*)\s+(?:(?:las|los|ninguna|ningun)\s+)?(?:pruebas?|tests?|npm|build)\b/.test(text);
}
export function mandatoryTestCommands(instructions:string):string[]{
 if(testInstructionsProhibit(instructions))return [];
 let active=false,started=false,fenced=false;const result:string[]=[];
 for(const raw of instructions.split(/\r?\n/)){
  const line=raw.trim(), heading=normalize(line).replace(/^#{1,6}\s+/, "").replace(/\*\*/g, "");
  if(/^(```|~~~)/.test(line)){fenced=!fenced;active=false;continue;}
  if(fenced)continue;
  if(/^(?:verificaciones|pruebas|comandos de (?:prueba|verificacion)) obligatori[ao]s\s*:$/.test(heading)){active=true;started=false;continue;}
  if(!active)continue;
  if(!line){if(started)active=false;continue;}
  const m=/^(?:[-*]|\d+\.)\s+(`?)([^`]+)\1$/.exec(line);
  if(!m||!catalogTestCandidate(m[2]!)){active=false;continue;}
  started=true;result.push(m[2]!);
 }
 return [...new Set(result)];
}
export function explicitlyRequestsCatalogTest(instructions:string,command?:string):boolean {
  const text=normalize(instructions);
  if(testInstructionsProhibit(instructions))return false;
  if(mandatoryTestCommands(instructions).some(c=>command===undefined||c===command))return true;
  // Preserve the conservative legacy rule for free-form imperative requests.
  if(/[?¿]/.test(text)||/\b(?:no|sin|nunca|evita|prohibid\w*|ejemplo|simul\w*|hipotetic\w*|si|cuando|podria|supong\w*)\b/.test(text))return false;
  return recipes.some(r=>{
    if(command!==undefined&&command!==r.command)return false;
    const exact=r.command.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    return new RegExp("(?:^|[.!;\\n])\\s*(?:por favor[, ]+)?(?:ejecuta|ejecute|corre|corra|lanza|lance)\\s+(?:`"+exact+"`|"+exact+")\\s*(?:[.!;](?=\\s|$)|\\n|$)").test(text);
  });
}

// Only the independently validated form field is a source of declarations.
// A declaration in a handoff or tool response is not accepted by callers.
export function declaredTestCommands(scope:string):string[]{
  return [...new Set(scope.split(/\r?\n/).map(line=>/^AUDITOR_TEST_COMMAND: (.+)$/.exec(line.trim())?.[1])
    .filter((command):command is string=>typeof command==="string"&&catalogTestCandidate(command)))];
}
export function roundTestAuthority(instructions:string,scope="",command?:string):boolean{
  if(testInstructionsProhibit(instructions))return false;
  return explicitlyRequestsCatalogTest(instructions,command)||declaredTestCommands(scope).some(c=>command===undefined||c===command);
}
