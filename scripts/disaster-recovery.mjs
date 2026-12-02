#!/usr/bin/env node
// Passwords/tokens/SQL/object names never appear in command output.
import {promises as fs} from 'node:fs'
import path from 'node:path'
import {packBundle,verifyBundle,restoreLocal,readPrivateFile,fail} from './lib/disaster-recovery.mjs'
import {captureBundle} from './lib/disaster-recovery-capture.mjs'

const usage=`Administrative disaster recovery (Node >=24.22.3 <25; no extra dependencies).
  node scripts/disaster-recovery.mjs capture --config <json> --out <new-encrypted-directory>
  node scripts/disaster-recovery.mjs pack --config <json> --out <new-encrypted-directory>
  node scripts/disaster-recovery.mjs verify --bundle <encrypted-directory>
  node scripts/disaster-recovery.mjs restore-local --bundle <encrypted-directory> --out <new-private-directory>
Password: KAKEIBO_DR_PASSWORD_FILE (private 0600 file, 16+ characters).
capture additionally reads CLOUDFLARE_API_TOKEN; it only reads existing resources.
No command restores to Cloudflare, changes production configuration or authorizes cutover.
Read docs/disaster-recovery.md before capture. It requires a coordinated write freeze.`
try{
 const [major,minor,patch]=process.versions.node.split('.').map(Number)
 if(major!==24||minor<22||minor===22&&patch<3)fail('NODE_24_22_3_TO_24_X_REQUIRED')
 const [command,...rest]=process.argv.slice(2)
 if(!command||command==='--help'){console.log(usage);process.exit(0)}
 if(!['capture','pack','verify','restore-local'].includes(command))fail('UNKNOWN_COMMAND')
 const args={}
 for(let i=0;i<rest.length;i+=2){
  if(!['--config','--out','--bundle'].includes(rest[i])||!rest[i+1]||rest[i+1].startsWith('--')||args[rest[i]])fail('INVALID_COMMAND_ARGUMENTS')
  args[rest[i]]=rest[i+1]
 }
 const allowed=command==='verify'?['--bundle']:command==='restore-local'?['--bundle','--out']:['--config','--out']
 if(Object.keys(args).sort().join(',')!==allowed.sort().join(','))fail('INVALID_COMMAND_ARGUMENTS')
 const file=process.env.KAKEIBO_DR_PASSWORD_FILE
 if(!file)fail('PRIVATE_PASSWORD_FILE_REQUIRED')
 const stat=await fs.lstat(file)
 if(!stat.isFile()||stat.isSymbolicLink()||process.platform!=='win32'&&(stat.mode&0o077)!==0)fail('PASSWORD_FILE_MUST_BE_PRIVATE')
 const password=(await readPrivateFile(file,4096)).toString('utf8').replace(/\r?\n$/,'')
 let result
 if(command==='verify')result=await verifyBundle(args['--bundle'],password)
 else if(command==='restore-local')result=await restoreLocal(args['--bundle'],password,args['--out'])
 else{
  const config=JSON.parse(await readPrivateFile(args['--config'],32*1024*1024))
  result=command==='capture'?await captureBundle(config,password,args['--out']):
   await packBundle(config,password,args['--out'],{root:path.dirname(path.resolve(args['--config']))})
 }
 console.log(JSON.stringify(result))
}catch(error){
 const code=/^[A-Z][A-Z0-9_]{3,80}$/.test(error?.message||'')?error.message:'RECOVERY_OPERATION_FAILED'
 console.error(JSON.stringify({ok:false,code,productionChanged:false}))
 process.exitCode=1
}
