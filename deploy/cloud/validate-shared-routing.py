"""Exercise actual isolated Nginx routing against two temporary loopback mocks. No production writes."""
import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import http.client
import importlib.util
import json
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--module',type=Path,required=True)
    parser.add_argument('--site',type=Path,default=Path('/etc/nginx/sites-enabled/zz-codex-remote'))
    args=parser.parse_args()
    spec=importlib.util.spec_from_file_location('shared_hosts',args.module)
    module=importlib.util.module_from_spec(spec)
    sys.modules[spec.name]=module
    spec.loader.exec_module(module)
    tokens={'qa-a':'aB3_'+'x'*60,'qa-b':'bC4_'+'y'*60}
    servers=[]
    checks=[]
    nginx=None
    try:
        def handler_for(identity):
            expected=tokens[identity]
            class MockBridge(BaseHTTPRequestHandler):
                protocol_version='HTTP/1.1'
                def log_message(self,*_):pass
                def do_GET(self):
                    if self.path=='/ws':
                        wanted='codex-mobile-v1, token.'+base64.urlsafe_b64encode(expected.encode()).decode().rstrip('=')
                        if self.headers.get('Sec-WebSocket-Protocol')!=wanted or self.headers.get('Origin')!='https://localhost':
                            self.reply(401,{'error':'mock-auth'});return
                        accept=base64.b64encode(hashlib.sha1((self.headers['Sec-WebSocket-Key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
                        self.send_response(101)
                        for key,value in {'Upgrade':'websocket','Connection':'Upgrade','Sec-WebSocket-Accept':accept,'Sec-WebSocket-Protocol':'codex-mobile-v1'}.items():self.send_header(key,value)
                        self.end_headers()
                        payload=json.dumps({'type':'welcome','testHost':identity}).encode()
                        self.wfile.write(bytes([0x81,len(payload)])+payload)
                        self.wfile.flush();self.close_connection=True;return
                    if self.headers.get('Authorization')!='Bearer '+expected:
                        self.reply(401,{'error':'mock-auth'});return
                    if self.path=='/health':self.reply(200,{'service':'codex-mobile-remote','ok':True,'desktopIpcReady':True,'testHost':identity})
                    elif self.path=='/api/files/download/ticket-'+identity:self.reply(200,{'testHost':identity,'file':'owned'})
                    else:self.reply(404,{'testHost':identity,'error':'not_found'})
                def do_POST(self):
                    body=self.rfile.read(int(self.headers.get('Content-Length',0)))
                    if self.headers.get('Authorization')!='Bearer '+expected:self.reply(401,{'error':'mock-auth'});return
                    if self.path=='/api/files/upload':self.reply(201,{'testHost':identity,'bytes':len(body)})
                    else:self.reply(404,{'testHost':identity})
                def reply(self,status,body):
                    raw=json.dumps(body).encode();self.send_response(status)
                    self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)))
                    self.end_headers();self.wfile.write(raw)
            return MockBridge
        hosts=[]
        for identity in tokens:
            for candidate in range(18890,19000):
                try:server=ThreadingHTTPServer(('127.0.0.1',candidate),handler_for(identity));break
                except OSError:continue
            else:raise RuntimeError('No free temporary mock port in registration range')
            servers.append(server)
            threading.Thread(target=server.serve_forever,daemon=True).start()
            key_type=b'ssh-ed25519'
            key_blob=len(key_type).to_bytes(4,'big')+key_type+(32).to_bytes(4,'big')+hashlib.sha256(identity.encode()).digest()
            public_key='ssh-ed25519 '+base64.b64encode(key_blob).decode()
            hosts.append({'id':identity,'nickname':identity,'token':tokens[identity],'port':server.server_port,'sshUser':'cmr-'+identity,'publicKey':public_key,'enabled':True})
        registry={'schemaVersion':1,'hosts':hosts}
        # Test renderer accepts operational ports too; use temporary high ports without registry/SSH mutation.
        maps=module.render_maps(registry)
        site=module.render_site(args.site.read_text())
        port=free_port();redirect_port=free_port()
        site=re.sub(r'^\s*listen\s+\[::\]:\d+[^;]*;\s*$', '', site, flags=re.M)
        site=re.sub(r'^\s*listen\s+80[^;]*;',f'    listen 127.0.0.1:{redirect_port};',site,flags=re.M)
        site=re.sub(r'^\s*listen\s+443[^;]*;',f'    listen 127.0.0.1:{port};',site,flags=re.M)
        site=re.sub(r'^\s*ssl_[^;]+;\s*$', '', site, flags=re.M)
        with tempfile.TemporaryDirectory(prefix='codex-shared-routing-') as temporary:
            root=Path(temporary)
            config='pid '+str(root/'nginx.pid')+';\nerror_log '+str(root/'error.log')+' warn;\nevents {}\nhttp {\naccess_log off;\nmap $http_upgrade $sub2api_connection_upgrade { default upgrade; "" close; }\n'+maps+'\n'+site+'\n}\n'
            (root/'nginx.conf').write_text(config)
            subprocess.run(['nginx','-t','-p',str(root),'-c',str(root/'nginx.conf')],check=True,capture_output=True)
            nginx=subprocess.Popen(['nginx','-p',str(root),'-c',str(root/'nginx.conf'),'-g','daemon off; master_process off;'],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for _ in range(50):
                if nginx.poll() is not None:raise RuntimeError(nginx.stderr.read().decode())
                try:
                    with socket.create_connection(('127.0.0.1',port),timeout=.1):break
                except OSError:time.sleep(.05)
            def request(path,token=None,method='GET',body=None,extra=None):
                headers={'Host':'codex.hitlee.de5.net',**(extra or {})}
                if token is not None:headers['Authorization']='Bearer '+token
                conn=http.client.HTTPConnection('127.0.0.1',port,timeout=4)
                try:
                    conn.request(method,path,body,headers)
                    response=conn.getresponse();raw=response.read()
                    try:value=json.loads(raw)
                    except ValueError:value=None
                    return response.status,value,dict(response.headers)
                finally:conn.close()
            def check(name,condition):
                if not condition:raise AssertionError(name)
                checks.append(name)
            for identity,token in tokens.items():
                for route in ['/health','/diagnostics']:
                    status,value,_=request(route,token)
                    check(identity+route,status==200 and value.get('testHost')==identity)
                status,value,_=request('/api/files/upload',token,'POST',b'only-'+identity.encode())
                check(identity+' upload',status==201 and value.get('testHost')==identity)
                status,value,_=request('/api/files/download/ticket-'+identity,token)
                check(identity+' download',status==200 and value.get('testHost')==identity)
                other='qa-b' if identity=='qa-a' else 'qa-a'
                status,_,_=request('/api/files/download/ticket-'+other,token)
                check(identity+' cannot read other ticket',status==404)
            for route in ['/health','/diagnostics']:
                status,value,headers=request(route,tokens['qa-a'],extra={'Origin':'https://localhost'})
                lowered={k.lower():v for k,v in headers.items()}
                check(route+' authenticated CORS',status==200 and value['testHost']=='qa-a' and lowered.get('access-control-allow-origin')=='https://localhost')
            connection=http.client.HTTPConnection('127.0.0.1',port,timeout=4)
            try:
                connection.putrequest('GET','/api/files/download/ticket-qa-a',skip_host=True)
                connection.putheader('Host','codex.hitlee.de5.net')
                connection.putheader('Authorization','Bearer '+tokens['qa-a'])
                connection.putheader('Authorization','Bearer '+tokens['qa-b'])
                connection.endheaders();response=connection.getresponse();response.read()
                check('duplicate Authorization rejected',response.status in [400,401])
            finally:connection.close()
            for route in ['/health','/diagnostics','/api/files/download/probe']:
                for invalid in [None,'unregistered-'+'z'*40,tokens['qa-a'].swapcase()]:
                    status,_,_=request(route,invalid)
                    check(route+' rejects '+('missing' if invalid is None else 'invalid'),status==401)
            for route in ['/health','/diagnostics','/api/files/upload']:
                status,_,headers=request(route,method='OPTIONS',extra={'Origin':'https://localhost','Access-Control-Request-Method':'POST' if route.endswith('/upload') else 'GET','Access-Control-Request-Headers':'authorization, content-type, x-cmr-filename'})
                lowered={k.lower():v for k,v in headers.items()}
                allowed=lowered.get('access-control-allow-headers','').lower()
                check(route+' preflight',status==204 and lowered.get('access-control-allow-origin')=='https://localhost' and 'authorization' in allowed and (not route.endswith('/upload') or 'x-cmr-filename' in allowed))
            mixed_protocol='codex-mobile-v1, token.'+base64.urlsafe_b64encode(tokens['qa-b'].encode()).decode().rstrip('=')
            for route in ['/health','/diagnostics','/api/files/download/ticket-qa-a']:
                status,_,_=request(route,tokens['qa-a'],extra={'Sec-WebSocket-Protocol':mixed_protocol})
                check(route+' rejects mixed credentials',status==401)
            def websocket(protocol,authorization=None,origin='https://localhost',duplicate_protocol=None):
                with socket.create_connection(('127.0.0.1',port),timeout=4) as connection:
                    head={'Host':'codex.hitlee.de5.net','Upgrade':'websocket','Connection':'Upgrade','Sec-WebSocket-Key':'YWJjZGVmZ2hpamtsbW5vcA==','Sec-WebSocket-Version':'13','Sec-WebSocket-Protocol':protocol,'Origin':origin}
                    if authorization is not None:head['Authorization']=authorization
                    additional='' if duplicate_protocol is None else 'Sec-WebSocket-Protocol: '+duplicate_protocol+'\r\n'
                    connection.sendall(('GET /ws HTTP/1.1\r\n'+''.join(k+': '+v+'\r\n' for k,v in head.items())+additional+'\r\n').encode())
                    stream=connection.makefile('rb');status=int(stream.readline().split()[1])
                    while stream.readline() not in [b'\r\n',b'']:pass
                    value=None
                    if status==101:
                        frame=stream.read(2);value=json.loads(stream.read(frame[1]&127))
                    return status,value
            encoded=lambda token:base64.urlsafe_b64encode(token.encode()).decode().rstrip('=')
            protocols={host:'codex-mobile-v1, token.'+encoded(token) for host,token in tokens.items()}
            for identity,protocol in protocols.items():
                status,value=websocket(protocol)
                check(identity+' websocket',status==101 and value['testHost']==identity)
            for name,protocol,authorization,origin in [
                ('missing','codex-mobile-v1',None,'https://localhost'),
                ('unknown','codex-mobile-v1, token.'+encoded('z'*64),None,'https://localhost'),
                ('two-tokens',protocols['qa-a']+', token.'+encoded(tokens['qa-b']),None,'https://localhost'),
                ('mixed-auth',protocols['qa-a'],'Bearer '+tokens['qa-b'],'https://localhost'),
                ('bad-origin',protocols['qa-a'],None,'https://untrusted.invalid')]:
                status,_=websocket(protocol,authorization,origin);check(name+' websocket rejected',status in ([401,403] if name=='bad-origin' else [401]))
            for duplicate in [protocols['qa-a'],protocols['qa-b']]:
                status,_=websocket(protocols['qa-a'],duplicate_protocol=duplicate)
                check('duplicate websocket protocol rejected',status in [400,401])
            status,_,_=request('/edge-health');check('edge remains public',status==200)
            status,manifest,_=request('/updates/android/latest.json');check('updates remain public',status==200 and manifest.get('packageName')=='dev.codexmobile.remote')
            servers[1].shutdown();servers[1].server_close()
            status,_,_=request('/health',tokens['qa-b'])
            check('offline host does not fall back',status in [502,504])
            status,value,_=request('/health',tokens['qa-a'])
            check('other host remains independent',status==200 and value.get('testHost')=='qa-a')
            print(json.dumps({'ok':True,'checks':checks,'count':len(checks),'productionModified':False}))
    finally:
        if nginx is not None:
            nginx.terminate()
            try:nginx.wait(timeout=5)
            except subprocess.TimeoutExpired:nginx.kill();nginx.wait()
        for server in servers:server.shutdown();server.server_close()


if __name__=='__main__':main()
