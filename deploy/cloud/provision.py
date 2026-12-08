"""Add only CodexRemote SSH/Nginx/DNS resources on Lee's private Alibaba host."""
import datetime
import importlib.util
import json
import os
from pathlib import Path
import pwd
import shutil
import subprocess

PUBLIC_KEY = '__PUBLIC_KEY__'
DOMAIN = 'codex.hitlee.de5.net'
USER = 'codex-remote-tunnel'
SITE = Path('/etc/nginx/sites-enabled/zz-codex-remote')
SSH_CONFIG = Path('/etc/ssh/sshd_config.d/zz-codex-remote.conf')
STAMP = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
BACKUP = Path('/var/backups/codex-remote') / STAMP
BACKUP.mkdir(parents=True, mode=0o700)
assert PUBLIC_KEY.startswith('ssh-ed25519 ') and '\n' not in PUBLIC_KEY
assert not SITE.exists() and not SSH_CONFIG.exists(), 'Refuse to overwrite an existing deployment'
assert Path('/etc/letsencrypt/live/hitlee-direct-services/fullchain.pem').exists()
with __import__('socket').socket() as s:
    s.bind(('127.0.0.1', 18787))
subprocess.run(['useradd', '--create-home', '--shell', '/usr/sbin/nologin', USER], check=True)
account = pwd.getpwnam(USER)
ssh_dir = Path(account.pw_dir) / '.ssh'
ssh_dir.mkdir(mode=0o700)
os.chown(ssh_dir, account.pw_uid, account.pw_gid)
authorized = ssh_dir / 'authorized_keys'
authorized.write_text('restrict,port-forwarding,permitlisten="127.0.0.1:18787" ' + PUBLIC_KEY + '\n')
authorized.chmod(0o600)
os.chown(authorized, account.pw_uid, account.pw_gid)
SSH_CONFIG.write_text('''# Lee CodexRemote: independent reverse forwarding only.
Match User codex-remote-tunnel
    AuthenticationMethods publickey
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    AllowTcpForwarding remote
    GatewayPorts no
    PermitListen 127.0.0.1:18787
    PermitOpen none
    PermitTTY no
    X11Forwarding no
    AllowAgentForwarding no
    PermitUserRC no
    MaxSessions 0
    ClientAliveInterval 20
    ClientAliveCountMax 3
Match all
''')
subprocess.run(['/usr/sbin/sshd', '-t'], check=True)
effective = subprocess.run(['/usr/sbin/sshd','-T','-C','user='+USER+',host=localhost,addr=127.0.0.1'],capture_output=True,text=True,check=True).stdout
(BACKUP / 'ssh-effective.txt').write_text(effective)
assert 'allowtcpforwarding remote' in effective and 'permitlisten 127.0.0.1:18787' in effective
SITE.write_text('''# CodexRemote: Alibaba only terminates TLS and forwards to Lee Windows.
server {
    listen 80;
    listen [::]:80;
    server_name codex.hitlee.de5.net;
    location / { return 308 https://codex.hitlee.de5.net$request_uri; }
}
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name codex.hitlee.de5.net;
    ssl_certificate /etc/letsencrypt/live/hitlee-direct-services/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/hitlee-direct-services/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SUB2API_SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;
    server_tokens off;
    access_log off;
    error_log /var/log/nginx/codex-remote-error.log warn;
    client_max_body_size 32m;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $sub2api_connection_upgrade;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 5s;
    proxy_buffering off;
    proxy_request_buffering off;
    location = /edge-health {
        default_type application/json;
        add_header Access-Control-Allow-Origin '*' always;
        add_header Cache-Control no-store always;
        return 200 '{"ok":true,"layer":"aliyun-nginx"}';
    }
    location = /health {
        proxy_read_timeout 5s;
        add_header Access-Control-Allow-Origin '*' always;
        add_header Cache-Control no-store always;
        proxy_pass http://127.0.0.1:18787;
    }
    location = / {
        default_type text/plain;
        return 200 'CodexRemote HTTPS entry. Configure this URL in the Android app. Control requires the independent pairing token.\n';
    }
    location = /ws { proxy_pass http://127.0.0.1:18787; }
    location ^~ /api/files/ { proxy_pass http://127.0.0.1:18787; }
    location / { return 404; }
}
''')
try:
    subprocess.run(['nginx','-t'],check=True)
except Exception:
    shutil.move(str(SITE), str(BACKUP / SITE.name))
    raise
subprocess.run(['systemctl','reload','ssh'],check=True)
subprocess.run(['systemctl','reload','nginx'],check=True)
spec=importlib.util.spec_from_file_location('dnshe','/opt/certificate-monitor/dnshe_dns_hook.py')
hook=importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)
found=[r for r in hook.records() if r.get('name','').rstrip('.')==DOMAIN]
if found:
    assert len(found)==1 and found[0]['type']=='A' and found[0]['content']=='39.108.229.16'
    record=found[0]
else:
    credentials=json.loads(hook.CREDENTIALS.read_text())
    record=hook.api('create',{'subdomain_id':credentials['subdomain_id'],'type':'A','name':'codex','content':'39.108.229.16','ttl':300,'proxied':False})
state={'deployedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'domain':DOMAIN,'upstream':'127.0.0.1:18787','windowsUpstream':'127.0.0.1:8787','sshUser':USER,'nginxSite':str(SITE),'sshConfig':str(SSH_CONFIG),'certificate':'hitlee-direct-services','backup':str(BACKUP),'dnsRecordId':record.get('id'),'upstreamCommit':'bbb5daa4a7228d4660ca3471ab88571c879db0ec'}
directory=Path('/opt/codex-remote')
directory.mkdir(mode=0o755,exist_ok=True)
(directory/'state.json').write_text(json.dumps(state,indent=2)+'\n')
(BACKUP/'created-resources.json').write_text(json.dumps(state,indent=2)+'\n')
print(json.dumps(state))
