export const home = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent 授权台</title><link rel="stylesheet" href="/ui.css"><script src="/ui.js" defer></script></head>
<body><main><header><small>AGENT ACCESS GATEWAY</small><h1>设备授权台</h1><p>这里审批谁可以做什么。SSH 连接和操作数据不经过此服务。</p></header>
<section id="auth" aria-labelledby="auth-title"><h2 id="auth-title">正在检查登录状态…</h2><button id="retry" hidden>重新检查</button>
<p id="not-configured" hidden>管理员密码尚未配置。请登录你自己的 Cloudflare 控制台，在 Worker 的 Settings → Variables and Secrets 中添加名为 ADMIN_PASSWORD 的 Secret（建议使用至少 16 个字符的长密码），保存并部署后点“重新检查”。本页面不会创建或修改管理员账户。</p>
<form id="login" hidden><label>管理员密码<input name="password" type="password" required autocomplete="current-password"></label><button type="submit">登录</button><p class="dim">使用你在 Cloudflare Worker 中自行设置的 ADMIN_PASSWORD。</p></form></section>
<p id="note" role="status" aria-live="polite"></p><article hidden id="panel"><nav><button id="refresh">刷新</button><button id="logout" class="secondary">退出登录</button></nav>
<h2>待我审批</h2><div id="pending"></div><h2>近期许可</h2><div id="leases"></div>
<details><summary>Agent 身份</summary><div id="agents"></div><form id="new-agent"><label>名称<input name="id" required placeholder="assistant-one" pattern="[a-z][a-z0-9-]{0,47}"></label><label>OpenSSH 公钥<input name="pub" required placeholder="ssh-ed25519 AAAA…"></label><button>登记公钥</button></form></details>
<details><summary>设备</summary><div id="devices"></div><form id="new-device"><label>设备名称<input name="id" required placeholder="test-device" pattern="[a-z][a-z0-9-]{0,47}"></label><button>生成一次性注册码</button></form><output id="enrollment"></output></details>
<details><summary>审计 · 最近 100 项</summary><div id="audit"></div></details></article></main></body></html>`;
export const css = `*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:#f3f6f6;color:#172927;font:16px/1.5 system-ui,sans-serif}main{max-width:750px;margin:auto;padding:24px 16px 64px}header{border-top:6px solid #087666;padding:18px 0}header small{font-weight:700;letter-spacing:.14em;color:#08695e}h1{font-size:2.2em;margin:0}h2{font-size:1.15em}p{margin:8px 0}section,details,.card{border:1px solid #cedad6;background:white;border-radius:9px;padding:14px;margin:10px 0;overflow-wrap:anywhere}summary,button{cursor:pointer}label{display:block;margin:9px 0}input{width:100%;padding:10px;border:1px solid #aab9b7;border-radius:5px;font:inherit}button{color:white;background:#0b6659;border:0;border-radius:5px;font:inherit;margin:5px 8px 3px 0;padding:8px 14px;min-height:44px}button.secondary{background:#445652}button.danger{background:#8e3129}button:disabled{opacity:.55;cursor:wait}.dim,small{color:#4c5b59}#note,output{display:block;overflow-wrap:anywhere}#note:not(:empty){padding:10px;background:#fff1ca}nav{text-align:right}#auth{max-width:520px;margin-inline:auto}`;
export const ui = String.raw`(function(){
 'use strict';
 let csrf='',timer=null,epoch=0,refreshSequence=0,authBusy=false,logoutBusy=false;
 const $=s=>document.querySelector(s),note=s=>{$('#note').textContent=s;};
 const target=s=>{const n=$(s);n.replaceChildren();return n;};
 const el=(tag,s)=>{const n=document.createElement(tag);n.textContent=s;return n;};
 function clearSession(){
  epoch++;refreshSequence++;csrf='';clearInterval(timer);timer=null;
  $('#panel').hidden=true;$('#enrollment').textContent='';
  for(const s of ['#pending','#leases','#agents','#devices','#audit'])target(s);
  for(const s of ['#new-agent','#new-device','#login'])$(s).reset();
 }
 function showAuth(configured){
  clearSession();$('#auth').hidden=false;
  $('#not-configured').hidden=configured!==false;$('#login').hidden=configured!==true;$('#retry').hidden=configured===true;
  $('#auth-title').textContent=configured===false?'管理员密码未配置':configured===true?'管理员登录':'检查登录状态';
 }
 function requireSession(j){
  if(typeof j.csrf!=='string'||!j.csrf)throw Error('登录状态无效，请重新检查。');
  clearSession();csrf=j.csrf;$('#auth').hidden=true;$('#panel').hidden=false;
  timer=setInterval(()=>{if(!document.hidden&&!logoutBusy)refresh().catch(report);},15000);
 }
 function report(e){
  if(e && e.sessionExpired)return;
  note(e instanceof Error?e.message:String(e));
 }
 async function api(path,payload){
  const rev=epoch,mutate=payload!==undefined,admin=path.startsWith('/admin/'),protectedMutation=mutate&&(admin||path==='/auth/logout');
  const opt={method:mutate?'POST':'GET',headers:{},credentials:'same-origin',cache:'no-store',redirect:'error'};
  if(protectedMutation){
   if(!csrf)throw Error('请先登录。');
   opt.headers['X-AAG-CSRF']=csrf;
  }
  if(mutate){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(payload);}
  let r;
  try{r=await fetch(path,opt);}catch{throw Error('连接失败，请检查网络后重试。');}
  if(!r.ok){
   const e=Error('操作未完成（'+r.status+'）。');e.status=r.status;
   if((admin||path==='/auth/logout')&&r.status===401&&rev===epoch){
    showAuth(true);note('登录已失效，请重新登录。');e.sessionExpired=true;
   }
   if(r.status===429)e.message='请求次数过多，请稍后再试。';
   else if(admin&&!e.sessionExpired){
    try{const j=await r.json();if(typeof j.error==='string'&&j.error.length<=250)e.message+=' '+j.error;}catch{}
   }
   throw e;
  }
  if(r.status===204)return {};
  return r.json();
 }
 async function syncAuth(message=''){
  if(authBusy)return;authBusy=true;showAuth(null);$('#retry').disabled=true;note('正在检查登录状态…');
  try{
   const s=await api('/auth/status');
   if(typeof s.configured!=='boolean'||typeof s.authenticated!=='boolean')throw Error('登录服务返回了无效状态。');
   if(s.configured&&s.authenticated){requireSession(s);note(message);await refresh();}
   else{showAuth(s.configured);note(message);}
  }catch(e){if(!csrf&&!e.sessionExpired){showAuth(null);report(e);}else report(e);}
  finally{authBusy=false;$('#retry').disabled=false;}
 }
 async function submitLogin(e){
  e.preventDefault();if(authBusy)return;
  const form=e.currentTarget,input=form.elements.password;
  const data={password:input.value};
  authBusy=true;const b=form.querySelector('button[type=submit]');b.disabled=true;note('正在登录…');input.value='';
  let recheck=false;
  try{
   const j=await api('/auth/login',data);
   if(j.ok!==true)throw Error('登录服务返回了无效结果。');
   requireSession(j);note('已登录。');await refresh();
  }catch(x){
   if(x.sessionExpired)return;
   if(x.status===503){recheck=true;}
   else if(x.status===401||x.status===403)note('管理员密码错误。');
   else report(x);
  }finally{b.disabled=false;authBusy=false;data.password='';}
  if(recheck)await syncAuth();
 }
 function button(card,name,cls,fn){const b=el('button',name);b.className=cls;b.onclick=async()=>{b.disabled=true;try{await fn();await refresh();}catch(e){report(e);}finally{b.disabled=false;}};card.append(b);}
 function card(parent,title,desc){const node=el('div','');node.className='card';node.append(el('strong',title),el('p',desc));parent.append(node);return node;}
 function decide(g,v){return api('/admin/decision',{id:g.id,decision:v});}
 async function refresh(){
  if(!csrf||logoutBusy)return;const rev=epoch,seq=++refreshSequence,d=await api('/admin/state');
  if(!csrf||rev!==epoch||seq!==refreshSequence||logoutBusy)return;
  const pending=target('#pending'),leases=target('#leases'),ag=target('#agents'),dev=target('#devices'),aud=target('#audit');
  const fmt=t=>new Date(t*1000).toLocaleString();let count=0;
  for(const g of d.requests){
   const desc=g.action==='login'?'SSH（5 分钟，可查询设备状态；无交互 shell）':'单次特权验证（60 秒内执行固定的 /usr/bin/id -u；不给 root shell）';
   const live=g.until>d.now;
   if(g.state==='pending'&&live){count++;const c=card(pending,g.agent+' → '+g.device,desc+' · 申请于 '+fmt(g.created));button(c,'允许','',()=>decide(g,'allow'));button(c,'拒绝','danger',()=>decide(g,'deny'));}
   else{const c=card(leases,g.agent+' → '+g.device,desc+' · '+(g.state==='allowed'&&!live?'已过期':g.state)+(g.result?' / '+g.result:''));if(g.state==='allowed'&&live)button(c,'撤销','danger',()=>decide(g,'revoke'));}
  }
  if(!count)pending.append(el('p','没有待审批请求。'));if(!leases.childElementCount)leases.append(el('p','暂无记录。'));
  function toggle(c,kind,i){button(c,i.enabled?'停用':'启用',i.enabled?'danger':'secondary',()=>api('/admin/enable',{id:i.id,kind,enabled:!i.enabled}));}
  for(const a of d.agents){const c=card(ag,a.id,(a.enabled?'已启用':'已停用')+' · ssh-ed25519 '+a.pub);toggle(c,'agent',a);}
  for(const i of d.devices){const c=card(dev,i.id,(i.enrolled?'已注册':'等待注册')+' · '+(i.enabled?'已启用':'已停用'));toggle(c,'device',i);}
  for(const e of d.audit)card(aud,e.kind+' · '+e.detail,fmt(e.at)+' · '+e.subject);
 }
 $('#login').onsubmit=submitLogin;
 $('#retry').onclick=()=>syncAuth();
 $('#logout').onclick=async()=>{
  if(logoutBusy||!csrf)return;logoutBusy=true;$('#logout').disabled=true;
  try{await api('/auth/logout',{});showAuth(true);note('已退出登录。');}
  catch(e){if(!e.sessionExpired)note('无法确认退出登录，请重试。 '+e.message);}
  finally{logoutBusy=false;$('#logout').disabled=false;}
 };
 $('#refresh').onclick=()=>refresh().then(()=>{if(csrf)note('已刷新。');}).catch(report);
 for(const [sel,route] of [['#new-agent','/admin/agent'],['#new-device','/admin/device']])$(sel).onsubmit=async e=>{e.preventDefault();if(!csrf||logoutBusy)return;const rev=epoch,b=e.target.querySelector('button');b.disabled=true;
  try{const v=await api(route,Object.fromEntries(new FormData(e.target)));if(rev!==epoch||!csrf)return;e.target.reset();note('已保存。');if(v.token)$('#enrollment').textContent='一次性注册码（10 分钟有效，请在设备上输入，不要发到聊天）：'+v.token;await refresh();}catch(x){report(x);}finally{b.disabled=false;}
 };
 // Never keep credentials in localStorage/sessionStorage, URL or request headers.
 // If restored from browser history, re-check the cookie before showing the panel.
 window.addEventListener('pageshow',e=>{if(e.persisted)syncAuth();});
 syncAuth();
})();`;
