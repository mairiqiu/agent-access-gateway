#!/usr/bin/env python3
"""Derive candidate runtime source/patch outputs from the *evaluated* lock graph.
This does not identify which static archive object members were actually linked.
"""
import json,pathlib,re,sys
raw=json.loads(pathlib.Path(sys.argv[1]).read_text())
graph=raw.get('derivations',raw)
if not isinstance(graph,dict):raise SystemExit('unknown Nix graph format')
def store(s):
 if not isinstance(s,str):return None
 if re.fullmatch(r'[a-z0-9]{32}-[^/\s]+',s):return '/nix/store/'+s
 if re.fullmatch(r'/nix/store/[a-z0-9]{32}-[^/\s]+',s):return s
 return None
outputs={}
for drv,d in graph.items():
 if not isinstance(d,dict):continue
 for _,v in d.get('outputs',{}).items():
  if isinstance(v,dict):
   p=store(v.get('path'))
   if p:outputs[p]=store(drv)
patterns=re.compile(r'^(glibc|libcap|libseccomp|json[-_]c|criu|protobuf[-_]?c|protobuf|libnl|libnet|libcrypt|libxcrypt|libselinux|libsepol|libapparmor|libbsd|libmd|gcc)(?:$|-[0-9].*)$')
records=[]; picks={}
for drv,d in graph.items():
 if not isinstance(d,dict):continue
 env=d.get('env',{}); name=env.get('pname') or env.get('name') or pathlib.Path(drv).name.split('-',1)[-1].removesuffix('.drv')
 if not isinstance(name,str) or not patterns.match(name):continue
 # A wrapper/compiler bootstrap is not proof of actual linked library; preserve
 # all matching candidate metadata and fetch only recognized source/patch paths.
 src=store(env.get('src'))
 patch=[x for x in (store(v) for v in str(env.get('patches','')).split()) if x]
 if not src or re.search(r'bootstrap|prebuilt|binary-toolchain',src,re.I):continue
 r={'name':name,'version':env.get('version'),'drv':store(drv),'src':src,'srcDerivation':outputs.get(src),'patches':patch}
 records.append(r)
 for p in [src]+patch:picks[p]=outputs.get(p)
if not records:raise SystemExit('no recognized runtime source derivations; Nix output requires manual review')
records.sort(key=lambda x:(x['name'],str(x['version']),str(x['drv'])))
pathlib.Path(sys.argv[2]).write_text(json.dumps({'scope':'candidate source graph, not verified link map or complete corresponding source','packages':records,'artifacts':[{'source':k,'derivation':v} for k,v in sorted(picks.items())]},indent=2)+'\n')
