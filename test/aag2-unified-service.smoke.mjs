import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync,randomBytes } from "node:crypto";
import { Miniflare } from "miniflare";
import { loginOwner,browser } from "./fixture.mjs";
const files=["hub/v2/app-worker.mjs","hub/v2/ui.generated.mjs","hub/v2/worker.mjs","hub/v2/core.mjs","hub/v2/store.mjs","hub/v2/outcome.mjs","hub/v2/protocol.mjs","worker/auth.mjs","worker/notifications.mjs","worker/limits.mjs","shared/approval-links.mjs","shared/aag2-ui-static.mjs","worker/game.mjs","worker/game.generated.mjs"];
test("coherent V2 Worker entrypoint: neutral public arcade, private UI assets, real auth, no legacy route",async()=>{
 const pw=randomBytes(32).toString("base64url"), key=generateKeyPairSync("ed25519").privateKey.export({type:"pkcs8",format:"der"}).toString("base64");
 const mf=new Miniflare({host:"127.0.0.1",port:0,telemetry:{enabled:false},enableDevRegistry:false,workers:[{dev:{outboundService:{type:"fetcher",handler:()=>new Response(null,{status:503})}},config:{name:"aag2-app-local-only",compatibilityDate:"2025-11-01",manifest:{mainModule:files[0],modulesRoot:process.cwd(),modules:Object.fromEntries(files.map(n=>[n,{type:"esm",contents:readFileSync(n,"utf8")}]))},env:{DB:{type:"d1",id:"fresh-integrated-only"},ADMIN_PASSWORD:{type:"text",value:pw},AAG_HUB_SIGNING_KEY:{type:"text",value:key}}}}]});
 try{
  const db=await mf.getD1Database("DB"), ddl=readFileSync("hub/v2/schema.sql","utf8").replace(/^--.*$/gm,"").trim().split(/;\n(?=(?:CREATE|PRAGMA|INSERT) )/).filter(Boolean);
  await db.batch(ddl.map(s=>db.prepare(s)));
  const f=mf.dispatchFetch.bind(mf), origin="https://owner.example";
  const publicHome=await f(origin+"/");assert.equal(publicHome.status,200);const homepage=await publicHome.text();assert.match(homepage,/Neon Swarm/);assert.doesNotMatch(homepage,/Agent Access Gateway|\/console|\/api\/v2/);assert.match(publicHome.headers.get("content-security-policy"),/connect-src 'none'/);
  const child=await f(origin+"/.arcade/neon");assert.equal(child.status,200);assert.match(child.headers.get("content-security-policy"),/sandbox allow-scripts/);
  const admin=await f(origin+"/console"),other=await f(origin+"/console");assert.equal(admin.status,200);assert.notEqual(admin.headers.get("content-security-policy"),other.headers.get("content-security-policy"));assert.match(await admin.text(),/\/console\/ui\.js/);assert.match(admin.headers.get("content-security-policy"),/frame-ancestors 'none'/);
  const logo=await f(origin+"/console/logo.svg");assert.equal(logo.status,200);assert.equal(await logo.text(),readFileSync("web/assets/aag-logo.svg","utf8"));
  const favicon=await f(origin+"/console/favicon.svg");assert.equal(favicon.status,200);assert.equal(await favicon.text(),readFileSync("web/assets/aag-favicon.svg","utf8"));
  const script=await f(origin+"/console/ui.js");assert.equal(script.status,200);assert.doesNotMatch(await script.text(),/aag2-fixture-demo-only|fixture-generated-example-only|NAS 演示机/);
  assert.equal((await f("http://owner.example/console")).status,403);
  assert.equal((await f(origin+"/api/v2/admin/devices")).status,401);
  for(const old of ["/api/admin/devices","/console/admin/devices","/api/v1/devices","/console/admin/approve"]){const r=await f(origin+old);assert.equal(r.status,404,old);}
  const sess=await loginOwner(f,origin,pw), owner=browser(f,origin,sess);
  const list=await owner("/api/v2/admin/devices");assert.equal(list.status,200);assert.deepEqual((await list.json()).items,[]);
  const legacy=await owner("/console/admin/devices");assert.equal(legacy.status,404);
  console.log("PASS actual V2 Worker app with public game, private Soybean UI, fresh D1 auth, legacy routes denied");
 }finally{await mf.dispose();}
});
