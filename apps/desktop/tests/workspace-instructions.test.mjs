import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,unlink,realpath,rm,rmdir,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {registerHooks} from 'node:module'
registerHooks({resolve(specifier,context,next){try{return next(specifier,context)}catch(error){if(error.code==='ERR_MODULE_NOT_FOUND'&&specifier.startsWith('.')&&!path.extname(specifier))return next(specifier+'.ts',context);throw error}}})
const {WorkspaceInstructionCache}=await import('../electron/ai/codeMode/workspaceInstructions.ts')
const {preflightMessages}=await import('../electron/ai/codeMode/preflight.ts')
const signal=()=>new AbortController().signal
async function fixture(t){
  const parent=await realpath(tmpdir()),dir=await mkdtemp(path.join(parent,'tidecode-instructions-'))
  t.after(async()=>{assert.equal(path.dirname(await realpath(dir)),parent);assert.ok(path.basename(dir).startsWith('tidecode-instructions-'));await rm(dir,{recursive:true,force:true})})
  return dir
}

test('automatic read actually loads every root instruction, caches only unchanged per-thread reads, and tracks addition/removal',async t=>{
  const dir=await fixture(t)
  await writeFile(path.join(dir,'agents.md'),'FIRST\n  second\n')
  await mkdir(path.join(dir,'nested'));await writeFile(path.join(dir,'nested','AGENTS.md'),'NESTED PRIVATE')
  await writeFile(path.join(dir,'CLAUDE.md'),'CLAUDE RULE')
  const cache=new WorkspaceInstructionCache()
  const first=await cache.read('a',dir,signal())
  assert.deepEqual(first.map(r=>[r.result.kind,r.result.path]),[['file','agents.md']])
  assert.equal(first[0].result.text,'FIRST\n  second\n')
  assert.doesNotMatch(JSON.stringify(first),/NESTED PRIVATE|CLAUDE RULE|INSTRUCTIONS.md/)
  assert.equal((await cache.read('a',dir,signal()))[0],first[0],'Actual unchanged result reused')
  await writeFile(path.join(dir,'agents.md'),'UPDATED RULE with new size')
  await unlink(path.join(dir,'CLAUDE.md'))
  await writeFile(path.join(dir,'INSTRUCTIONS.md'),'NEW ROOT RULE')
  const changed=await cache.read('a',dir,signal())
  assert.equal(changed[0].result.text,'UPDATED RULE with new size')
  assert.doesNotMatch(JSON.stringify(changed),/CLAUDE RULE|FIRST|NEW ROOT RULE/)
  assert.notEqual(changed[0],first[0])
  assert.deepEqual(await cache.read('b',dir,signal()),changed)
  assert.notEqual((await cache.read('b',dir,signal()))[0],changed[0],'Each chat owns its cached read')
  assert.deepEqual(await cache.read('b',null,signal()),[],'Unbound chat never gets workspace contents')
})
test('preflight respects actual files and aborts; matched hidden read results use the provider tool protocol',async t=>{
  const dir=await fixture(t),root=path.join(dir,'root')
  await mkdir(root);await mkdir(path.join(root,'AGENTS.md'))
  await writeFile(path.join(dir,'outside.md'),'OUTSIDE PRIVATE')
  try{await symlink(path.join(dir,'outside.md'),path.join(root,'CLAUDE.md'),'file')}catch(error){if(!['EPERM','EACCES'].includes(error.code))throw error}
  const cache=new WorkspaceInstructionCache()
  assert.deepEqual(await cache.read('a',root,signal()),[])
  const controller=new AbortController();controller.abort()
  await assert.rejects(cache.read('a',root,controller.signal))
  await writeFile(path.join(root,'INSTRUCTIONS.md'),'IGNORED RULE')
  await rmdir(path.join(root,'AGENTS.md'))
  await writeFile(path.join(root,'AGENTS.md'),'CURRENT RULE')
  const calls=await cache.read('a',root,signal())
  const paired=preflightMessages(calls)
  assert.equal(paired[0].role,'assistant')
  assert.equal(paired[1].role,'tool')
  assert.equal(paired[0].content[0].toolCallId,paired[1].content[0].toolCallId)
  assert.match(paired[1].content[0].output.value,/CURRENT RULE/)
  assert.doesNotMatch(JSON.stringify(paired),/OUTSIDE PRIVATE|IGNORED RULE/)
})

test('direct hidden preflight preserves guest-verified built-in catalog and exact protocol bytes in every availability configuration',async()=>{
  const {listPreflight,previewListPreflight}=await import('../electron/ai/codeMode/preflight.ts')
  const {createWorkspaceRegistry}=await import('../electron/ai/codeMode/registry.ts')
  const {executeConfiguredCodeMode}=await import('../electron/ai/codeMode/executor.ts')
  const policy={mode:'Manual',ask:async()=>assert.fail(),apply:async()=>assert.fail(),recycle:async()=>assert.fail()}
  for(const budget of [768,8192])for(const terminal of [false,true])for(const skills of [false,true]){
    const registry=createWorkspaceRegistry(async()=>null,undefined,policy,budget,undefined,terminal?{}:undefined,undefined,skills?{}:undefined)
    const preview=previewListPreflight(terminal,skills)
    const calls=[]
    const direct=await listPreflight(async(name,args,...rest)=>{
      calls.push([name,args])
      return registry.dispatch(name,args,...rest)
    },terminal,signal(),skills)
    assert.deepEqual(calls,preview.map(call=>['discover',{category:call.result.tools[0].category,limit:10}]))
    assert.deepEqual(direct,preview)
    const guest=[]
    for(const call of preview)guest.push({...call,result:await executeConfiguredCodeMode(call.input.code,registry.dispatch,signal())})
    assert.equal(JSON.stringify(direct),JSON.stringify(guest))
    assert.equal(JSON.stringify(preflightMessages(direct)),JSON.stringify(preflightMessages(guest)))
  }
})
test('hidden native built-in preflight does not persist live MCP discovery',async()=>{
  const {listPreflight,previewListPreflight}=await import('../electron/ai/codeMode/preflight.ts')
  const {createWorkspaceRegistry}=await import('../electron/ai/codeMode/registry.ts')
  const policy={mode:'Manual',ask:async()=>assert.fail(),apply:async()=>assert.fail(),recycle:async()=>assert.fail()}
  let available=[{name:'mcp.Fixture.read',category:'mcp',server:'Fixture',tool:'read',description:'Read fixture external resource.'}]
  const registry=createWorkspaceRegistry(async()=>null,undefined,policy,8192,undefined,undefined,{contracts:()=>available})
  const builtins=await listPreflight(registry.dispatch,false,signal())
  assert.deepEqual(builtins,previewListPreflight(false))
  const discovered=await registry.dispatch('discover',{category:'mcp',limit:10},signal())
  assert.deepEqual(discovered.tools.map(tool=>tool.name),['mcp.Fixture.read'])
  available=[{name:'mcp.Fixture.search',category:'mcp',server:'Fixture',tool:'search',description:'Search fixture external resource.'}]
  assert.deepEqual(await listPreflight(registry.dispatch,false,signal()),builtins)
  assert.deepEqual((await registry.dispatch('discover',{category:'mcp',limit:10},signal())).tools.map(tool=>tool.name),['mcp.Fixture.search'])
})

test('hidden direct discovery rejects mismatched catalogs and both pre-dispatch and in-dispatch aborts',async()=>{
  const {listPreflight,previewListPreflight}=await import('../electron/ai/codeMode/preflight.ts')
  await assert.rejects(listPreflight(async()=>({kind:'tool-list',tools:[],nextCursor:null}),false,signal()),/complete TideCode workspace catalog/)
  const before=new AbortController();before.abort()
  await assert.rejects(listPreflight(async()=>assert.fail('aborted call must not dispatch'),true,before.signal,true))
  const during=new AbortController()
  let calls=0
  await assert.rejects(listPreflight(async()=>{
    calls++;during.abort();return previewListPreflight(true,true)[0].result
  },true,during.signal,true))
  assert.equal(calls,1,'No later category can dispatch after cancellation')
})
test('empty and whitespace-only AGENTS.md never enter the preflight; blanking revokes prior instructions',async t=>{
  const {nextPreflightCheckpoint,initialPreflightMessages,previewListPreflight}=await import('../electron/ai/codeMode/preflight.ts')
  const root=await fixture(t),name=path.join(root,'AGENTS.md')
  const cache=new WorkspaceInstructionCache()
  await writeFile(name,'')
  assert.deepEqual(await cache.read('a',root,signal()),[])
  await writeFile(name,' \r\n\t')
  assert.deepEqual(await cache.read('a',root,signal()),[])
  assert.deepEqual(await cache.read('a',root,signal()),[])
  await writeFile(name,'CURRENT RULE')
  const first=await cache.read('a',root,signal())
  assert.equal(first[0].result.text,'CURRENT RULE')
  const descriptions=previewListPreflight(false)
  const initial=nextPreflightCheckpoint(undefined,0,descriptions,first)
  assert.deepEqual(initial.messages,initialPreflightMessages(descriptions,first))
  assert.equal(initial.messages[0].role,'user')
  assert.equal(initial.messages.at(-1).role,'tool')
  assert.match(JSON.stringify(initial.messages.at(-1)),/Please describe the tools you need/)
  assert.equal((JSON.stringify(initial.messages).match(/Please describe the tools you need/g)??[]).length,1)
  const legacy={...initial,messages:initial.messages.map(message=>message.role==='tool'?{...message,content:message.content.map(part=>{
    const value=JSON.parse(part.output.value)
    delete value.hint
    return {...part,output:{...part.output,value:JSON.stringify(value)}}
  })}:message)}
  assert.equal(nextPreflightCheckpoint(legacy,1,descriptions,first),undefined,'Previously saved prefixes are not upgraded with a new hint')
  assert.match(initial.messages[0].content,/Strictly follow the current complete Read results below/)
  assert.doesNotMatch(JSON.stringify(initialPreflightMessages(descriptions,[])),/AGENTS[.]md/)
  await writeFile(name,'')
  const blank=await cache.read('a',root,signal())
  assert.deepEqual(blank,[])
  const update=nextPreflightCheckpoint(initial,1,descriptions,blank)
  assert.equal(update.messages.length,1)
  assert.doesNotMatch(JSON.stringify(update.messages),/Please describe the tools you need/)
  assert.match(update.messages[0].content,/earlier versions are no longer current workspace instructions/i)
  assert.equal(nextPreflightCheckpoint(update,2,descriptions,blank),undefined)
  await writeFile(name,'NEW RULE')
  const current=await cache.read('a',root,signal())
  assert.equal(current[0].result.text,'NEW RULE')
  const revived=nextPreflightCheckpoint(update,3,descriptions,current)
  assert.match(revived.messages[0].content,/Strictly follow.*workspace-specific instructions/)
  assert.match(JSON.stringify(revived.messages),/NEW RULE/)
  assert.equal(nextPreflightCheckpoint(revived,4,descriptions,current),undefined)
})


test('unbound chats receive a stable workspace availability notice without losing tools',async()=>{
  const {nextPreflightCheckpoint,initialPreflightMessages,previewListPreflight,parsePreflightCheckpoint}=await import('../electron/ai/codeMode/preflight.ts')
  const catalog=previewListPreflight(true)
  const initial=nextPreflightCheckpoint(undefined,0,catalog,[],false)
  assert.deepEqual(initial.messages,initialPreflightMessages(catalog,[],false))
  assert.match(initial.messages[0].content,/No project is currently selected/)
  assert.match(initial.messages[0].content,/explicit absolute path/)
  assert.doesNotMatch(initial.messages[0].content,/AGENTS[.]md/)
  assert.deepEqual(initial.messages.slice(1),initialPreflightMessages(catalog,[],true))
  const saved=parsePreflightCheckpoint(JSON.stringify(initial))
  assert.equal(nextPreflightCheckpoint(saved,1,catalog,[],false),undefined)
  const selected=nextPreflightCheckpoint(saved,1,catalog,[],true)
  assert.equal(selected.messages.length,1)
  assert.match(selected.messages[0].content,/A project is now selected/)
  assert.equal(nextPreflightCheckpoint(selected,2,catalog,[],true),undefined)
  const {workspaceAvailable,...legacy}=nextPreflightCheckpoint(undefined,0,catalog,[],true)
  const update=nextPreflightCheckpoint(legacy,1,catalog,[],false)
  assert.equal(update.messages.length,1)
  assert.match(update.messages[0].content,/No project is currently selected/)
  assert.equal(nextPreflightCheckpoint(update,2,catalog,[],false),undefined)
})
