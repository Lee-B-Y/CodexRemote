"""Bounded read-only checks; print metadata, never credentials or private links."""
import base64
import concurrent.futures
import datetime
import json
from pathlib import Path
import subprocess
import urllib.error
import urllib.request

http=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def fetch(url,headers=None):
    try:
        response=http.open(urllib.request.Request(url,headers=headers or {}),timeout=7)
    except urllib.error.HTTPError as error: response=error
    except Exception as error: return {'url':url,'error':str(error)}
    with response:
        data=response.read(256*1024)
        value={'url':url,'status':response.status,'bytes':len(data)}
        if '/health' in url or url.endswith('/diagnostics'):
            try: value['health']=json.loads(data)
            except ValueError: pass
        return value

urls=['https://codex.hitlee.de5.net/edge-health','https://codex.hitlee.de5.net/health',
      'https://codex.hitlee.de5.net/diagnostics','https://hitlee.de5.net/',
      'https://admin.hitlee.qd.je/','https://tickets.hitlee.qd.je/']
registry_file=Path('/etc/codex-remote/hosts.json')
primary_headers={}
if registry_file.exists():
    registry=json.loads(registry_file.read_text())
    primary=next(host for host in registry['hosts'] if host['id']=='lee-main' and host.get('enabled',True))
    primary_headers={'Authorization':'Bearer '+primary['token']}
def scoped_fetch(url):
    scoped=url in urls[1:3]
    return fetch(url,primary_headers if scoped else None)
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool: checks=list(pool.map(scoped_fetch,urls))
credentials=json.loads(Path('/etc/server-overview/credentials.json').read_text())
auth=base64.b64encode((credentials['username']+':'+credentials['password']).encode()).decode()
overview=fetch(credentials['url'],{'Authorization':'Basic '+auth})
protected_status=fetch(credentials['url'].rstrip('/')+'/status.json',{'Authorization':'Basic '+auth})
unauth_status=fetch(credentials['url'].rstrip('/')+'/status.json')
status=json.loads(Path('/var/lib/server-overview/status.json').read_text())
units=['nginx','ssh','server-overview.timer','snap.certbot.renew.timer','certificate-monitor.timer']
report={'at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'http':checks,
        'overviewAuthenticated':overview,'overviewStatusAuthenticated':protected_status,
        'overviewStatusUnauthenticated':unauth_status,'overview':{'generated_at':status['generated_at'],
        'cards':len(status['services']),'codex':status.get('codex_remote')},
        'units':{unit:subprocess.run(['systemctl','is-active',unit],capture_output=True,text=True).stdout.strip() for unit in units},
        'listeners':subprocess.run(['ss','-ltn','sport = :18787'],capture_output=True,text=True).stdout,
        'containers':subprocess.run(['docker','ps','--format','{{.Names}}\t{{.Status}}'],capture_output=True,text=True).stdout,
        'certificate':subprocess.run(['openssl','x509','-in','/etc/letsencrypt/live/hitlee-direct-services/fullchain.pem','-noout','-dates'],capture_output=True,text=True).stdout}
if registry_file.exists():
    metadata=json.loads(Path('/opt/codex-remote/state.json').read_text())
    report['sharedDomain']={
        'hosts':[{'id':host['id'],'port':host['port'],'enabled':host['enabled']} for host in registry['hosts']],
        'registryMode':oct(registry_file.stat().st_mode & 0o777),
        'routingMode':oct(Path('/etc/nginx/conf.d/codex-remote-routing.conf').stat().st_mode & 0o777),
        'directoryMode':oct(registry_file.parent.stat().st_mode & 0o777),
        'anonymousHealthStatus':fetch(urls[1]).get('status'),
        'unknownTokenStatus':fetch(urls[1],{'Authorization':'Bearer '+'unregistered-'+'x'*64}).get('status'),
        'androidPublishedVersion':metadata['androidPublishedVersion'],
        'androidLastInstalledVersion':metadata['androidLastInstalledVersion'],
        'secondWindowsConnected':metadata.get('secondWindowsConnected',False),
        'overviewCodexScope':metadata.get('overviewCodexScope')}
    assert report['sharedDomain']['registryMode']==report['sharedDomain']['routingMode']=='0o600'
    assert report['sharedDomain']['directoryMode']=='0o700'
    assert report['sharedDomain']['anonymousHealthStatus']==report['sharedDomain']['unknownTokenStatus']==401
assert checks[0].get('status')==200 and checks[1].get('status')==200
assert checks[1]['health']['ok'] and checks[1]['health']['desktopIpcReady']
assert checks[3].get('status')==401 and overview.get('status')==200
assert protected_status.get('status')==200 and unauth_status.get('status')==401
assert all(value=='active' for value in report['units'].values())
assert report['overview']['cards']==18 and all(report['overview']['codex'].values())
assert '127.0.0.1:18787' in report['listeners'] and '0.0.0.0:18787' not in report['listeners']
print(json.dumps(report,ensure_ascii=False,indent=2))
