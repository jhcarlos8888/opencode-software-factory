import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {ensureNativeGrantBoundary,nativeResetRequested,parseNativeSavedPermissions,NATIVE_RESET_DECLARATION} from "./opencode-native-grants.js";
const id="a".repeat(40);
const grant={id:"permission-1",projectID:id,action:"shell",resource:"rm *",time:{}};
test("native saved grants fail closed; malformed and cross-project responses are rejected",async()=>{
  for(const payload of [null,{},[],{data:[{...grant,projectID:"other"}]},{data:[grant,grant]}])assert.throws(()=>parseNativeSavedPermissions(payload,id));
  assert.equal(nativeResetRequested(NATIVE_RESET_DECLARATION),true);
  assert.equal(nativeResetRequested("example "+NATIVE_RESET_DECLARATION),false);
  let calls=0;
  await assert.rejects(ensureNativeGrantBoundary(async()=>{calls++;return {data:[grant]};},id,"/not-used",{reset:false,backupDir:"/not-used"}),/conserva 1 permisos/);
  assert.equal(calls,1);
});
test("scoped revocation preserves a private backup before deletion and verifies empty grants",async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),"factory-native-grants-")));
  try{
    let saved=[grant],deleted=0;
    const request=async(method:"GET"|"DELETE",path:string):Promise<unknown>=>{
      if(path==="/api/project")return [{id,canonical:root}];
      if(method==="DELETE"){assert.equal(path,"/api/permission/saved/permission-1");saved=[];deleted++;return undefined;}
      return {data:saved};
    };
    const result=await ensureNativeGrantBoundary(request,id,root,{reset:true,backupDir:join(root,"backups")});
    assert.equal(result.revoked,1);assert.equal(deleted,1);
    assert.equal((await stat(result.backup!)).mode&0o777,0o600);
    assert.deepEqual(JSON.parse(await readFile(result.backup!,"utf8")).grants,[grant]);
    assert.deepEqual(await ensureNativeGrantBoundary(request,id,root,{reset:false,backupDir:root}),{revoked:0});
    saved=[grant];
    await assert.rejects(ensureNativeGrantBoundary(async(m,p)=>p==="/api/project"?[{id,canonical:root+"/other"}]:request(m,p),id,root,{reset:true,backupDir:root}),/no corresponde/);
    assert.equal(deleted,1);
  }finally{await rm(root,{recursive:true,force:true});}
});
