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
export function explicitlyRequestsCatalogTest(instructions:string,command?:string):boolean {
  const text=normalize(instructions);
  // Fail closed on questions, examples, conditional/negated instructions.
  // Only complete imperative sentences containing one exact recipe.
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
  const text=normalize(instructions);
  // Do not resolve contradictory direct instructions by expanding authority.
  if(/\b(?:no|nunca|sin|evita|prohibid\w*)\b[^.!;\n]{0,120}\b(?:ejecut\w*|corr\w*|lanz\w*|pruebas?|tests?|build|compil\w*)\b|\bsolo lectura\b/.test(text))
    return false;
  return explicitlyRequestsCatalogTest(instructions,command)||declaredTestCommands(scope).some(c=>command===undefined||c===command);
}
