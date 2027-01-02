import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {mkdtemp,realpath,writeFile,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {registerHooks} from 'node:module'
registerHooks({resolve(specifier,context,next){try{return next(specifier,context)}catch(error){if(error.code==='ERR_MODULE_NOT_FOUND'&&specifier.startsWith('.')&&!path.extname(specifier))return next(specifier+'.ts',context);throw error}}})
const {createWorkspaceRegistry}=await import('../electron/ai/codeMode/registry.ts')
const {executeConfiguredCodeMode,maxExecResultBytes}=await import('../electron/ai/codeMode/executor.ts')
const {codeModeToolCall}=await import('../src/shared/pythonToolExamples.ts')
const {AiTerminalProcesses}=await import('../electron/ai/terminal/processes.ts')
const controller=()=>new AbortController().signal
async function fixture(t){
 const parent=await realpath(tmpdir()),root=await mkdtemp(path.join(parent,'tidecode-pages-'))
 t.after(async()=>{assert.equal(path.dirname(await realpath(root)),parent);assert.ok(path.basename(root).startsWith('tidecode-pages-'));await rm(root,{recursive:true,force:true})})
 return root
}

test('List reaches 500 entries through actual Code Mode and respects the opaque continuation',async t=>{
 const root=await fixture(t)
 for(let i=0;i<1002;i++)await writeFile(path.join(root,'doc-'+String(i).padStart(4,'0')+'-longer-filename.txt'),'x')
 const {dispatch}=createWorkspaceRegistry(async()=>root)
 const first=await executeConfiguredCodeMode(codeModeToolCall('list',{path:'.',limit:500}),dispatch,controller())
 assert.equal(first.entries.length,500);assert.ok(first.nextCursor)
 assert.ok(Buffer.byteLength(JSON.stringify(first))>16_384)
 const second=await dispatch('list',{path:'.',limit:500,cursor:first.nextCursor},controller())
 const third=await dispatch('list',{path:'.',limit:500,cursor:second.nextCursor},controller())
 assert.deepEqual([first.entries.length,second.entries.length,third.entries.length],[500,500,2])
 assert.equal(third.nextCursor,null)
 assert.equal(new Set([...first.entries,...second.entries,...third.entries].map(item=>item.name)).size,1002)
 assert.equal((await dispatch('list',{path:'.',limit:501},controller())).status,'error')
})

test('Search resumes exact positions across huge lines, files and sorted directories for literal and regex',async t=>{
 const root=await fixture(t)
 await mkdir(path.join(root,'nested'))
 await writeFile(path.join(root,'nested','a.txt'),'x'.repeat(100_000)+'hit '.repeat(1100))
 await writeFile(path.join(root,'z.txt'),'hit\n'.repeat(101))
 const {dispatch}=createWorkspaceRegistry(async()=>root)
 for(const regex of [false,true]){
   const args={query:regex?'h.t':'hit',path:'.',limit:500,regex}
   let cursor,all=[]
   do {
     const result=await dispatch('search',{...args,...(cursor?{cursor}:{})},controller())
     assert.ok(Array.isArray(result.matches),JSON.stringify(result))
     assert.ok(result.matches.length<=500)
     all.push(...result.matches)
     cursor=result.nextCursor
   }while(cursor)
   assert.equal(all.length,1201)
   assert.equal(new Set(all.map(item=>JSON.stringify([item.path,item.line,item.column]))).size,1201)
   assert.equal(all[0].column,100001)
   assert.equal(all[1099].column,100001+4*1099)
   assert.equal(all[1100].line,1)
 }
 const first=await dispatch('search',{query:'hit',limit:500},controller())
 assert.equal((await dispatch('search',{query:'other',limit:500,cursor:first.nextCursor},controller())).status,'error')
 await writeFile(path.join(root,'nested','a.txt'),'changed')
 assert.match((await dispatch('search',{query:'hit',limit:500,cursor:first.nextCursor},controller())).message,/cursor is stale/)
})

test('Terminal page splits retained chunks at 500 lines and resumes without changing the buffer',()=>{
 const manager=new AiTerminalProcesses()
 const chunks=Array.from({length:3},(_,index)=>({seq:index,stream:'stdout',text:'x\n'.repeat(250),bytes:500}))
 const session={id:'terminal-fixture',status:'exited',exitCode:0,shell:'fixture',cwd:'fixture',output:chunks,bytes:1500,next:3}
 // Split inside a chunk, not merely at existing chunk boundaries.
 chunks[0].text='x\n'.repeat(299);chunks[0].bytes=598
 chunks[1].text='y\n'.repeat(299);chunks[1].bytes=598
 const first=manager.page(session,{seq:0,offset:0})
 const second=manager.page(session,manager.cursor(session,first.nextCursor))
 assert.equal(first.output.map(item=>item.text).join('').split('\n').length-1,500)
 assert.equal(first.hasMore,true);assert.equal(second.hasMore,false)
 assert.equal(first.output.concat(second.output).map(item=>item.text).join(''),chunks.map(item=>item.text).join(''))
 assert.equal(session.output,chunks)
 const prior=manager.cursor(session,Buffer.from(JSON.stringify([session.id,1])).toString('base64url'))
 assert.deepEqual(prior,{seq:1,offset:0})
 session.output=chunks.slice(1)
 const evicted=manager.page(session,{seq:0,offset:0})
 assert.equal(evicted.truncated,true)
 assert.equal(evicted.output[0].text,chunks[1].text)
 assert.ok(Buffer.byteLength(JSON.stringify(first))<=maxExecResultBytes)
})
