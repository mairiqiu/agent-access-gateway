#!/usr/bin/env python3
"""Read-only public Ubuntu exact binary build provenance; no guessed versions."""
import json
import gzip
import io
import hashlib
import pathlib
import re
import ssl
import subprocess
import sys
import urllib.parse
import urllib.request

version = "1:1.36.1-6ubuntu3.1"
binary_sha = "944b2728f53ceb3916cec2c962873c9951e612408099601751db2a0a5d81e0ed"
allowed = {"api.launchpad.net", "launchpad.net", "launchpadlibrarian.net", "librarian.launchpad.net"}
class VerifiedPublicRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)
def check_url(url):
    x=urllib.parse.urlsplit(url)
    if x.scheme!="https" or x.hostname not in allowed or x.username or x.password or x.port not in (None,443):
        raise ValueError("unexpected public provenance address")
    return url
opener=urllib.request.build_opener(VerifiedPublicRedirect(),urllib.request.HTTPSHandler(context=ssl.create_default_context()))
def read(url,maxbytes=3_000_000):
    with opener.open(urllib.request.Request(check_url(url),headers={"User-Agent":"AAG-source-provenance-audit/1"}),timeout=35) as response:
        data=response.read(maxbytes+1)
        if len(data)>maxbytes:raise ValueError("metadata too large")
        return data

def fields(txt):
    # Strip clear-sign framing, if present, without trusting an unverified signer.
    if txt.startswith("-----BEGIN PGP SIGNED MESSAGE-----"):
        txt=txt.split("\n\n",1)[1].split("\n-----BEGIN PGP SIGNATURE-----",1)[0]
        txt=txt.replace("\n- ","\n")
    out={};key=None
    for line in txt.splitlines():
        if line.startswith((' ','\t')) and key:
            out[key]+='\n'+line.strip()
        elif ':' in line:
            key,value=line.split(':',1);out[key]=value.strip()
    return out

def run(out):
    q=urllib.parse.urlencode({'ws.op':'getPublishedBinaries','binary_name':'busybox-static','version':version,'distro_arch_series':'https://api.launchpad.net/1.0/ubuntu/noble/amd64','exact_match':'true'})
    raw=json.loads(read('https://api.launchpad.net/1.0/ubuntu/+archive/primary?'+q))
    entries=[e for e in raw.get('entries',[]) if e.get('binary_package_name')=='busybox-static' and e.get('binary_package_version')==version and e.get('source_package_version')==version]
    builds={e.get('build_link') for e in entries if e.get('build_link')}
    if len(builds)!=1:raise ValueError("could not uniquely bind exact publication to its build")
    link=builds.pop(); build=json.loads(read(link))
    if build.get('arch_tag')!='amd64' or build.get('buildstate')!='Successfully built' or build.get('source_package_version')!=version:raise ValueError('unexpected build record')
    if not build.get('buildinfo_url'):raise ValueError('official buildinfo unavailable')
    record={k:build.get(k) for k in ('self_link','web_link','arch_tag','source_package_version','datebuilt','buildinfo_url','build_log_url','changesfile_url')}
    (out/'build-record.json').write_text(json.dumps(record,indent=2)+'\n')
    data=read(build['buildinfo_url']);(out/'busybox-amd64.buildinfo').write_bytes(data)
    d=fields(data.decode('utf-8'))
    # Strong association to the already authenticated/pinned Ubuntu .deb.
    if not any(x.split()[0]==binary_sha and x.split()[-1].endswith('_amd64.deb') and 'busybox-static_' in x for x in d.get('Checksums-Sha256','').splitlines() if len(x.split())==3):raise ValueError('buildinfo does not contain exact tested package SHA256')
    deps=d.get('Installed-Build-Depends','')
    if not deps:raise ValueError('buildinfo lacks installed dependency versions')
    pkg={}
    for name,ver in re.findall(r'([a-zA-Z0-9.+:-]+)\s+\(=\s*([^)]*)\)',deps):pkg[name]=ver
    # Likely runtime inputs only; not definitive link map. Preserve entire
    # buildinfo so a reviewer can recover all actual build inputs, not guesses.
    likely={k:v for k,v in pkg.items() if re.match(r'^(libc6-dev|libc6|libgcc|gcc-[0-9]+|libcrypt|libxcrypt|libselinux|libsepol|libpam|linux-libc-dev)(:|$|[-0-9])',k)}
    keyring='/usr/share/keyrings/ubuntu-archive-keyring.gpg'
    verified=False
    if pathlib.Path(keyring).is_file():
        p=subprocess.run(['gpgv','--keyring',keyring,str(out/'busybox-amd64.buildinfo')],capture_output=True,timeout=20)
        verified=(p.returncode==0)
    # Exact official build log's static command and final optional library set.
    # Retain only the public relevant lines and digest, not the entire log.
    static_lines=[]; pending=False
    logdata=read(build['build_log_url'],12_000_000)
    with gzip.GzipFile(fileobj=io.BytesIO(logdata)) as f:
        logtext=f.read(40_000_001)
    if len(logtext)>40_000_000:raise ValueError('build log exceeds audit bound')
    for line in logtext.decode('utf-8',errors='replace').splitlines():
        if '/scripts/trylink "busybox_unstripped" "gcc"' in line and not line.startswith('echo '):
            pending=' -static"' in line and '-static-libgcc' in line
            if pending:static_lines.append(line)
        elif pending and (line.startswith('Trying libraries:') or line.startswith('Final link with:')):
            static_lines.append(line)
            if line.startswith('Final link with:'):pending=False
    if not any(x=='Final link with: resolv' for x in static_lines):raise ValueError('expected exact final static link set was not observed')
    (out/'static-link-excerpt.txt').write_text('official build log gzip SHA256 '+hashlib.sha256(logdata).hexdigest()+'\n'+'\n'.join(static_lines)+'\n')
    result={'binary_sha256':binary_sha,'buildinfo_matches_binary':True,'buildinfo_signature_verified_with_archive_keyring':verified,'likely_static_build_input_versions':likely,'all_build_inputs_count':len(pkg),'static_link_log_observed':'-static -static-libgcc, final optional library resolv (glibc)','status':'PARTIAL: exact linked objects and corresponding runtime library source closure still require review'}
    (out/'buildinfo-audit.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))
    if not pkg or not likely:raise ValueError('dependency versions not parsed')

if len(sys.argv)!=2:raise SystemExit('usage: audit-busybox-buildinfo.py FRESH_OUTPUT_DIRECTORY')
out=pathlib.Path(sys.argv[1]);out.mkdir(mode=0o700,exist_ok=False)
try:run(out)
except Exception as e:
    result={'status':'BLOCKED','reason':str(e)}
    (out/'BLOCKER.json').write_text(json.dumps(result,indent=2)+'\n')
    raise SystemExit('BusyBox buildinfo audit incomplete: '+str(e))
