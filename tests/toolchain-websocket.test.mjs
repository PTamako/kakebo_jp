import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import {Miniflare,Log,LogLevel,convertV4MiniflareOptions} from 'miniflare'

const require=createRequire(import.meta.url)
// Exercise the dependency Miniflare actually resolves, not another ws copy.
const miniflareRequire=createRequire(require.resolve('miniflare'))
const WebSocket=miniflareRequire('ws')

test('patched Miniflare transport preserves local HTTP and WebSocket handshakes, frames and close',
 {timeout:30000},async()=>{
  assert.equal(miniflareRequire('ws/package.json').version,'8.23.0')
  const mf=new Miniflare({...convertV4MiniflareOptions({
   modules:true,host:'127.0.0.1',port:0,cf:false,
   compatibilityDate:'2026-10-01',log:new Log(LogLevel.ERROR),
   // Isolated simulator: no application config, database, remote binding or secret.
   script:`export default {
    fetch(request) {
     if (request.headers.get('Upgrade') !== 'websocket')
      return Response.json({ok:true,scope:'local-toolchain'});
     const [client,server]=Object.values(new WebSocketPair());
     server.binaryType='arraybuffer';
     server.accept();
     server.addEventListener('message',event=>server.send(event.data));
     return new Response(null,{status:101,webSocket:client});
    }
   }`
  }),enableDevRegistry:false,telemetry:{enabled:false},unsafeObservability:false})
  let socket,dispatched
  try{
   const origin=await mf.ready
   const http=await fetch(origin,{signal:AbortSignal.timeout(10000)})
   assert.equal(http.status,200)
   assert.deepEqual(await http.json(),{ok:true,scope:'local-toolchain'})

   const url=new URL('/socket',origin);url.protocol='ws:'
   socket=new WebSocket(url)
   const upgrade=once(socket,'upgrade',{signal:AbortSignal.timeout(10000)})
   const opened=once(socket,'open',{signal:AbortSignal.timeout(10000)})
   assert.equal((await upgrade)[0].statusCode,101)
   await opened

   const text=once(socket,'message',{signal:AbortSignal.timeout(10000)})
   socket.send('local handshake 日本語')
   const [textFrame,isTextBinary]=await text
   assert.equal(textFrame.toString(),'local handshake 日本語')
   assert.equal(isTextBinary,false)

   const binary=once(socket,'message',{signal:AbortSignal.timeout(10000)})
   const bytes=Buffer.from([0,1,2,127,128,255])
   socket.send(bytes)
   const [binaryFrame,isBinary]=await binary
   assert.deepEqual(binaryFrame,bytes)
   assert.equal(isBinary,true)

   const pong=once(socket,'pong',{signal:AbortSignal.timeout(10000)})
   socket.ping('toolchain-heartbeat')
   assert.equal((await pong)[0].toString(),'toolchain-heartbeat')
   const closed=once(socket,'close',{signal:AbortSignal.timeout(10000)})
   socket.close(1000,'completed')
   assert.equal((await closed)[0],1000)

   // The in-process API also passes through Miniflare's WebSocket bridge.
   const response=await mf.dispatchFetch('http://localhost/socket',{
    headers:{Upgrade:'websocket'}
   })
   assert.equal(response.status,101)
   dispatched=response.webSocket
   assert.ok(dispatched)
   dispatched.accept()
   const event=once(dispatched,'message',{signal:AbortSignal.timeout(10000)})
   dispatched.send('dispatch-fetch-echo')
   assert.equal((await event)[0].data,'dispatch-fetch-echo')
   dispatched.close(1000,'completed')
  }finally{
   if(socket&&socket.readyState!==WebSocket.CLOSED)socket.terminate()
   if(dispatched&&dispatched.readyState===1)dispatched.close(1000,'cleanup')
   await mf.dispose()
  }
 })
