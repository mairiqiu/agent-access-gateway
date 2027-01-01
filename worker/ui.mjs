export const home = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent 授权台</title><link rel="stylesheet" href="/ui.css"><script src="/ui.js" defer></script></head>
<body><main><header><small>AGENT ACCESS GATEWAY</small><h1>设备授权台</h1><p>这里审批谁可以做什么。SSH 连接和操作数据不经过此服务。</p></header>
<section id="auth"><h2>管理员登录</h2><form id="unlock"><label>管理员令牌<input id="secret" type="password" autocomplete="off" required></label><button>解锁</button></form><p>令牌只在当前标签页内存中使用；关闭页面需重新解锁。</p></section>
<p id="note" role="status"></p><article hidden id="panel"><nav><button id="refresh">刷新</button><button id="lock">锁定</button></nav>
<h2>待我审批</h2><div id="pending"></div><h2>近期许可</h2><div id="leases"></div>
<details><summary>Agent 身份</summary><div id="agents"></div><form id="new-agent"><label>名称<input name="id" required placeholder="assistant-one" pattern="[a-z][a-z0-9-]{0,47}"></label><label>OpenSSH 公钥<input name="pub" required placeholder="ssh-ed25519 AAAA…"></label><button>登记公钥</button></form></details>
<details><summary>设备</summary><div id="devices"></div><form id="new-device"><label>设备名称<input name="id" required placeholder="test-device" pattern="[a-z][a-z0-9-]{0,47}"></label><button>生成一次性注册码</button></form><output id="enrollment"></output></details>
<details><summary>审计 · 最近 100 项</summary><div id="audit"></div></details></article></main></body></html>`;
export const css = `*{box-sizing:border-box}body{margin:0;background:#f3f6f6;color:#172927;font:16px/1.5 system-ui,sans-serif}main{max-width:750px;margin:auto;padding:24px 16px 64px}header{border-top:6px solid #087666;padding:18px 0}header small{font-weight:700;letter-spacing:.14em;color:#08695e}h1{font-size:2.2em;margin:0}h2{font-size:1.15em}p{margin:8px 0}section,details,.card{border:1px solid #cedad6;background:white;border-radius:9px;padding:14px;margin:10px 0;overflow-wrap:anywhere}summary,button{cursor:pointer}label{display:block;margin:9px 0}input{width:100%;padding:10px;border:1px solid #aab9b7;border-radius:5px;font:inherit}button{color:white;background:#0b6659;border:0;border-radius:5px;font:inherit;margin:5px 8px 3px 0;padding:8px 14px}button.secondary{background:#445652}button.danger{background:#8e3129}button:disabled{opacity:.55}.dim,small{color:#4c5b59}#note,output{display:block;overflow-wrap:anywhere}#note:not(:empty){padding:10px;background:#fff1ca}nav{text-align:right}`;
export const ui = String.raw`(function(){
 let token='',timer;
 const $=s=>document.querySelector(s),note=s=>{$('#note').textContent=s;};
 async function api(path,payload){const opt={method:payload?'POST':'GET',headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error'};if(payload){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(payload);}const r=await fetch(path,opt);if(!r.ok){const j=await r.json();throw Error(r.status+' '+j.error);}return r.json();}
 const target=(selector)=>{const n=$(selector);n.replaceChildren();return n;};
 const el=(tag,s)=>{const n=document.createElement(tag);n.textContent=s;return n;};
 function button(card,name,cls,fn){const b=el('button',name);b.className=cls;b.onclick=async()=>{b.disabled=true;try{await fn();await refresh();}catch(e){note(String(e));}finally{b.disabled=false;}};card.append(b);}
 function card(parent,title,desc){const node=el('div','');node.className='card';node.append(el('strong',title),el('p',desc));parent.append(node);return node;}
 function decide(g,v){return api('/admin/decision',{id:g.id,decision:v});}
 async function refresh(){
  if(!token)return;const d=await api('/admin/state');if(!token)return;$('#auth').hidden=true;$('#panel').hidden=false;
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
 function lock(){token='';clearInterval(timer);$('#auth').hidden=false;$('#panel').hidden=true;$('#enrollment').textContent='';for(const s of ['#pending','#leases','#agents','#devices','#audit'])target(s);note('');}
 $('#unlock').onsubmit=async e=>{e.preventDefault();token=$('#secret').value;$('#secret').value='';try{await refresh();note('');clearInterval(timer);timer=setInterval(()=>{if(!document.hidden)refresh().catch(e=>note(String(e)));},15000);}catch(e){lock();note(String(e));}};
 $('#lock').onclick=lock;$('#refresh').onclick=()=>refresh().catch(e=>note(String(e)));
 for(const [sel,route] of [['#new-agent','/admin/agent'],['#new-device','/admin/device']])$(sel).onsubmit=async e=>{e.preventDefault();try{const v=await api(route,Object.fromEntries(new FormData(e.target)));e.target.reset();note('已保存。');if(v.token)$('#enrollment').textContent='一次性注册码（10 分钟有效，请在设备上输入，不要发到聊天）：'+v.token;await refresh();}catch(x){note(String(x));}};
})();`;
