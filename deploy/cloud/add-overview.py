import datetime
import json
from pathlib import Path
import shutil
import subprocess

directory=Path('/opt/server-overview')
collector=directory/'collector.py'
test=directory/'test_codex_remote.py'
site=Path('/etc/nginx/sites-enabled/zz-codex-remote')
backup=Path('/var/backups/codex-remote')/('overview-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
backup.mkdir(parents=True,mode=0o700)
for p in [collector,site]: shutil.copy2(p,backup/p.name)
assert not test.exists(), 'Review an existing Codex overview test before replacing'
test.write_text('''import unittest
import collector as c
class CodexTests(unittest.TestCase):
    def test_tunnel_down(self):
        states=c.codex_view(False,{})
        self.assertFalse(states['tunnelListening'])
        self.assertIsNone(states['appServerReady'])
    def test_bridge_down_does_not_claim_codex_is_stopped(self):
        states=c.codex_view(True,{})
        self.assertTrue(states['tunnelListening'])
        self.assertFalse(states['bridgeAvailable'])
        self.assertIsNone(states['desktopIpcReady'])
    def test_independent_codex_layers(self):
        states=c.codex_view(True,{'service':'codex-mobile-remote','ok':False,'desktopIpcReady':True})
        self.assertTrue(states['bridgeAvailable'])
        self.assertFalse(states['appServerReady'])
        self.assertTrue(states['desktopIpcReady'])
    def test_whitelist(self):
        states=c.codex_view(True,{'service':'codex-mobile-remote','ok':True,'desktopIpcReady':True,'token':'secret'})
        self.assertNotIn('secret',str(states))
if __name__=='__main__': unittest.main()
''')
red=subprocess.run(['python3','-m','unittest','test_codex_remote','-v'],cwd=directory,capture_output=True,text=True)
print('RED:',red.returncode,red.stderr[-2500:])
assert red.returncode!=0, 'Expected new tests to expose the missing status mapping'
source=collector.read_text()
helpers='''
def codex_view(tunnel,health):
    available=health.get('service')=='codex-mobile-remote'
    return {'tunnelListening':bool(tunnel),'bridgeAvailable':available,
            'appServerReady':bool(health.get('ok')) if available else None,
            'desktopIpcReady':bool(health.get('desktopIpcReady')) if available else None}

def probe_codex():
    tunnel=False
    try:
        with socket.create_connection(('127.0.0.1',18787),timeout=1): tunnel=True
    except OSError: pass
    value={}
    try:
        http=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try: response=http.open('http://127.0.0.1:18787/health',timeout=2)
        except urllib.error.HTTPError as error: response=error
        with response: value=json.loads(response.read(4096))
    except (OSError,ValueError): pass
    return codex_view(tunnel,value)

'''
assert source.count('def collect():')==1
source=source.replace('def collect():',helpers+'def collect():')
old='    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool: checks=dict(zip(urls,pool.map(probe,urls.values())))'
new='''    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        codex_future=pool.submit(probe_codex)
        checks=dict(zip(urls,pool.map(probe,urls.values())))
        codex=codex_future.result()'''
assert old in source
source=source.replace(old,new)
position="    mem=pressure.get('memory_kib',{});disk=shutil.disk_usage('/')"
cards='''    for key,title,detail in [
        ('tunnelListening','CodexRemote SSH 入口','阿里云回环 18787 可连接，仅表示反向监听存在'),
        ('bridgeAvailable','CodexRemote Bridge','Lee Windows 回环 8787 的 HTTP 健康响应'),
        ('appServerReady','Codex 辅助 App Server','历史枚举与手机新建会话；不替代桌面活动任务'),
        ('desktopIpcReady','Codex 桌面 IPC','需 Lee 已登录且 Codex 桌面持续运行')]:
        value=codex.get(key)
        status='unknown' if value is None else 'ok' if value else 'error'
        card('codex-'+key,title,'Codex Remote',status,detail+('；上游不可达，无法核实' if value is None else ''),
             'https://codex.hitlee.de5.net/' if key=='bridgeAvailable' else None)
'''
assert position in source
source=source.replace(position,cards+position)
source=source.replace("'routes':routes,'certificates':certificates}","'routes':routes,'certificates':certificates,'codex_remote':codex}")
position="    temp=ROOT/'status.tmp';temp.write_text(json.dumps(value,ensure_ascii=False));temp.chmod(0o640)"
diagnostics="""    diagnostic=ROOT/'codex-health.tmp'
    diagnostic.write_text(json.dumps({'generated_at':value['generated_at'],**value['codex_remote']}))
    diagnostic.chmod(0o644);os.replace(diagnostic,ROOT/'codex-health.json')
"""
assert position in source
source=source.replace(position,diagnostics+position)
collector.write_text(source)
green=subprocess.run(['python3','-m','unittest','test_collector','test_codex_remote','-v'],cwd=directory,capture_output=True,text=True)
print('GREEN:',green.returncode,green.stderr)
if green.returncode:
    shutil.copy2(backup/'collector.py',collector)
    raise RuntimeError('Overview regression tests failed; original collector restored')
source=site.read_text()
position='    location = /health {'
assert source.count(position)==1
source=source.replace(position,'''    location = /diagnostics {
        alias /var/lib/server-overview/codex-health.json;
        default_type application/json;
        add_header Access-Control-Allow-Origin '*' always;
        add_header Cache-Control no-store always;
    }
'''+position)
site.write_text(source)
subprocess.run(['nginx','-t'],check=True)
subprocess.run(['systemctl','reload','nginx'],check=True)
subprocess.run(['systemctl','start','server-overview.service'],check=True)
state=json.loads(Path('/var/lib/server-overview/status.json').read_text())
assert len([v for v in state['services'] if v['id'].startswith('codex-')])==4
print(json.dumps({'backup':str(backup),'services':len(state['services']),'codex':state['codex_remote']}))
