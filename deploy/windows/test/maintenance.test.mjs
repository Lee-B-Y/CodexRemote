import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { validateManifest, validateArtifact, applyRelease, chooseMaintenance } from "../maintenance-core.mjs";

const bytes = Buffer.from("test release");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const release = {schemaVersion:1, product:"codexremote-windows", sequence:2, version:"test", artifact:"codexremote-windows-2-"+sha256.slice(0,12)+".zip", bytes:bytes.length, sha256};
const key = generateKeyPairSync("ed25519");
function envelope(payload) {
  const content = Buffer.from(JSON.stringify(payload));
  return Buffer.from(JSON.stringify({signed:content.toString("base64"), signature:sign(null,content,key.privateKey).toString("base64")}));
}

test("only signed manifests and exact immutable release bytes are accepted", () => {
  assert.deepEqual(validateManifest(envelope(release),key.publicKey),release);
  validateArtifact(release,bytes);
  assert.throws(()=>validateArtifact(release,Buffer.alloc(bytes.length)),/hash/i);
  assert.throws(()=>validateManifest(envelope({...release,artifact:"../other.zip"}),key.publicKey),/artifact/i);
  assert.throws(()=>validateManifest(envelope(release),generateKeyPairSync("ed25519").publicKey),/signature/i);
});

test("new work waits for an idle, safe window and old feeds cannot replay", () => {
  assert.deepEqual(chooseMaintenance({release,highest:2,desktopClosed:true,quiet:true,ownerDrift:false}),[]);
  assert.deepEqual(chooseMaintenance({release,highest:1,desktopClosed:false,quiet:true,ownerDrift:true}),[]);
  assert.deepEqual(chooseMaintenance({release,highest:1,desktopClosed:true,quiet:false,ownerDrift:true}),[]);
  assert.deepEqual(chooseMaintenance({release,highest:1,desktopClosed:true,quiet:true,ownerDrift:true}),["appserver","bridge"]);
  assert.deepEqual(chooseMaintenance({highest:2,desktopClosed:true,quiet:true,ownerDrift:true}),["appserver"]);
});

test("release failure restores the last healthy version and retains the rejected sequence", async () => {
  const records=[];
  const changes=[];
  const initial={active:1,highest:1};
  await assert.rejects(applyRelease(initial,2,{
    save:state=>records.push(structuredClone(state)),
    switchTo:async sequence=>changes.push(sequence),
    verify:async sequence=>{if(sequence===2)throw Error("readiness failed");}
  }),/readiness failed/);
  assert.deepEqual(changes,[2,1]);
  assert.deepEqual(records.at(-1),{active:1,highest:2});
});
