import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'

const require=createRequire(import.meta.url)
const workboxRequire=createRequire(require.resolve('workbox-build'))

test('Workbox uses the external patched matcher through both supported glob entry formats',async t=>{
 const adapterPath=workboxRequire.resolve('glob')
 const adapterRequire=createRequire(adapterPath)
 const upstreamRequire=createRequire(adapterRequire.resolve('glob-upstream/package.json'))
 assert.equal(adapterRequire('./package.json').name,'@kakeibo/workbox-glob-raw')
 assert.equal(upstreamRequire('./package.json').version,'14.0.7')
 assert.equal(upstreamRequire('minimatch/package.json').version,'11.0.10')
 const rawPath=adapterRequire.resolve('glob-upstream/raw')
 const bundledPath=adapterRequire.resolve('glob-upstream')
 const glob=workboxRequire('glob')
 assert.strictEqual(glob,adapterRequire('glob-upstream/raw'))
 const esm=await import(pathToFileURL(join(dirname(adapterPath),'index.js')).href)

 const dir=await mkdtemp(join(tmpdir(),'kakeibo-pwa-glob-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 await writeFile(join(dir,'x\\*.js'),'literal asset')
 await writeFile(join(dir,'x\\secret.js'),'different asset')
 for(const api of [glob,esm]){
  assert.equal(api.escape('!secret.txt'),'\\!secret.txt')
  // Escaped backslashes must remain literal after brace expansion.
  assert.deepEqual(api.globSync(api.escape('x\\*')+'.{js,ts}',{cwd:dir}),['x\\*.js'])
 }
 assert.ok(require.cache[rawPath],'the CJS raw entry must actually execute')
 assert.equal(require.cache[bundledPath],undefined,'the prebundled matcher must not execute')
})

test('Workbox manifest preserves matching assets, ignore rules and content revisions',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'kakeibo-pwa-manifest-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const contents={
  'index.html':'<main>app</main>',
  'assets/app-123.js':'export const app=1',
  'assets/app-456.css':'body{margin:0}',
  'assets/runtime.wasm':'wasm fixture',
  'assets/app-123.js.map':'source map fixture',
  'sw.js':'service worker',
  'workbox-runtime.js':'runtime',
  'ignored/hidden.js':'ignored fixture',
  'node_modules/dependency.js':'dependency fixture'
 }
 for(const [file,content] of Object.entries(contents)){
  await mkdir(dirname(join(dir,file)),{recursive:true})
  await writeFile(join(dir,file),content)
 }
 const {getManifest}=workboxRequire('workbox-build')
 const result=await getManifest({globDirectory:dir,globPatterns:['**/*.{js,wasm,css,html}'],
  globIgnores:['**/node_modules/**/*','sw.js','workbox-*.js','ignored/**'],globFollow:true})
 const wanted=['assets/app-123.js','assets/app-456.css','assets/runtime.wasm','index.html']
 assert.deepEqual(result.warnings,[])
 assert.equal(result.count,wanted.length)
 assert.deepEqual(result.manifestEntries.slice().sort((a,b)=>a.url.localeCompare(b.url)),
  wanted.map(url=>({url,revision:createHash('md5').update(contents[url]).digest('hex')})))
 const adapterRequire=createRequire(workboxRequire.resolve('glob'))
 assert.equal(require.cache[adapterRequire.resolve('glob-upstream')],undefined,
  'manifest generation must not load the prebundled upstream entry')
})
