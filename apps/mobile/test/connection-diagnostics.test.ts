import {describe,it,expect,vi,afterEach} from 'vitest';
import {connectionDiagnosis,diagnoseConnection} from '../src/lib/connectionDiagnostics';
afterEach(()=>vi.unstubAllGlobals());
describe('Lee direct HTTPS reverse-tunnel diagnostics',()=>{
 it('distinguishes an available cloud edge from an unavailable Windows path',()=>{
  expect(connectionDiagnosis(true,null)).toMatch(/入口正常.*隧道.*Bridge/);
  expect(connectionDiagnosis(false,null)).toMatch(/域名.*TLS.*网络/);
 });
 it('uses fresh cloud diagnostics to distinguish absent SSH from an unresponsive Bridge',()=>{
  const generated_at=new Date().toISOString();
  expect(connectionDiagnosis(true,null,{generated_at,tunnelListening:false})).toMatch(/SSH.*未建立/);
  expect(connectionDiagnosis(true,null,{generated_at,tunnelListening:true})).toMatch(/SSH.*存在.*Bridge.*不可达/);
  expect(connectionDiagnosis(true,null,{generated_at:'2000-01-01T00:00:00Z',tunnelListening:false})).toMatch(/隧道或本机 Bridge/);
 });
 it('distinguishes the auxiliary app-server, Desktop IPC and WebSocket/auth layers',()=>{
  expect(connectionDiagnosis(true,{ok:false})).toMatch(/App Server.*未就绪/);
  expect(connectionDiagnosis(true,{ok:true,desktopIpcReady:false})).toMatch(/桌面 IPC.*未就绪/);
  expect(connectionDiagnosis(true,{ok:true,desktopIpcReady:true})).toMatch(/WebSocket.*配对令牌/);
 });
});

describe('shared-domain device diagnostics',()=>{
 it('uses only the selected token for device probes and leaves edge checks anonymous',async()=>{
  const fetchMock=vi.fn(async(url:URL,init:RequestInit)=>new Response(JSON.stringify(url.pathname==='/edge-health'?{ok:true}:{ok:true,desktopIpcReady:true,service:'codex-mobile-remote'})));
  vi.stubGlobal('fetch',fetchMock);
  expect(await diagnoseConnection('https://codex.hitlee.de5.net','selected-token')).toMatch(/WebSocket.*配对令牌/);
  for(const [url,init] of fetchMock.mock.calls){
   expect(new Headers(init.headers).get('Authorization')).toBe(url.pathname==='/edge-health'?null:'Bearer selected-token');
  }
 });
 it('reports a rejected token instead of trusting a rejected response body',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:URL)=>new Response(JSON.stringify(url.pathname==='/edge-health'?{ok:true}:{service:'codex-mobile-remote',ok:true,desktopIpcReady:true}),{status:url.pathname==='/edge-health'?200:401})));
  expect(await diagnoseConnection('https://codex.hitlee.de5.net','wrong-token')).toMatch(/令牌.*无效|令牌.*登记/);
 });
 it('does not diagnose another Windows when the selected device is offline',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:URL)=>new Response(JSON.stringify(url.pathname==='/edge-health'?{ok:true}:{}),{status:url.pathname==='/edge-health'?200:502})));
  expect(await diagnoseConnection('https://codex.hitlee.de5.net','offline-host-token')).toMatch(/隧道.*Bridge.*不可达/);
 });
 it('does not send unauthenticated device health requests when no token exists',async()=>{
  const fetchMock=vi.fn(async(_url:URL,_init:RequestInit)=>new Response(JSON.stringify({ok:true})));
  vi.stubGlobal('fetch',fetchMock);
  expect(await diagnoseConnection('https://codex.hitlee.de5.net','')).toMatch(/令牌/);
  expect(fetchMock.mock.calls.every(call=>call[0].pathname==='/edge-health')).toBe(true);
 });
});
