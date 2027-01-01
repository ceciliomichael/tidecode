import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
registerHooks({resolve(specifier,context,next){
  try{return next(specifier,context)}catch(error){if(error.code==='ERR_MODULE_NOT_FOUND'&&specifier.startsWith('.')&&!path.extname(specifier))return next(specifier+'.ts',context);throw error}
}})
const {executePythonCodeMode}=await import('../electron/ai/codeMode/executor.ts')
const {createWorkspaceRegistry}=await import('../electron/ai/codeMode/registry.ts')
const {runCodeMode}=await import('../electron/ai/codeMode/loop.ts')
const {listPreflight,initialPreflightMessages}=await import('../electron/ai/codeMode/preflight.ts')
const {workspaceContracts,terminalContracts,skillContracts}=await import('../src/shared/builtinFunctions.ts')
const {DeferredOperation}=await import('../electron/ai/codeMode/approval.ts')
const signal=()=>new AbortController().signal

test('Python keywords, triple quotes, literal escapes, lists, tuples and local data work through QuickJS',async()=>{
  const calls=[]
  const dispatch=async(name,args,s,options)=>{calls.push({name,args,options});return args}
  const literal='<a href="a">Michael</a>\nconst x='+String.fromCharCode(96)+'foo'+String.fromCharCode(36)+'{value}'+String.fromCharCode(96)+';\nC:\\Users\\Admin\n'
  const code='content = r"""'+literal+'"""\nreturn tools.create_file(path="index.html", content=content), tools.read(path=".")'
  assert.deepEqual(await executePythonCodeMode(code,dispatch,signal()),[{path:'index.html',content:literal},{path:'.'}])
  assert.equal(calls.length,2)
  assert.deepEqual(await executePythonCodeMode('x = tools.read(path="a")\nif x["path"] == "a":\n    return [x, True, None]\nelse:\n    return []',dispatch,signal()),[{path:'a'},true,null])
  assert.deepEqual(await executePythonCodeMode('return tools.mcp["Example"]["route.list"](**{"foo-bar": True}, _options={"requireApproval": True})',dispatch,signal()),{'foo-bar':true})
  assert.deepEqual(calls.at(-1),{name:'mcp.Example["route.list"]',args:{'foo-bar':true},options:{requireApproval:true}})
})

test('Unsupported syntax and incomplete calls never start any host operation',async()=>{
  let calls=0
  for(const code of ['tools.read(path=".")\nimport os','return open("secret")','return tools.read(path="."','return tools.create_file(path="x", content="""incomplete)','return tools.read({path:"."})','return tools.read(path="a", path="b")','return tools.read(path=f"{unknown}")','return tools.constructor()','return tools.read(path="a"); subprocess.run("whoami")']){
    const result=await executePythonCodeMode(code,async()=>{calls++;return {}},signal())
    assert.equal(result.status,'error',code)
  }
  assert.equal(calls,0)
})

test('Every built-in example compiles, and auto-approval options retain separate semantics',async t=>{
  let calls=0
  for(const contract of [...workspaceContracts,...terminalContracts,...skillContracts]){
    const result=await executePythonCodeMode(contract.example.code,async(name,args)=>{calls++;return {name,args}},signal())
    assert.equal(result.name,contract.name)
  }
  assert.equal(calls,11)
  const root=await mkdtemp(path.join(await realpath(tmpdir()),'tidecode-python-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  let asked=0,applied=0
  const policy={mode:'Approve for me',ask:async()=>{asked++;return false},recycle:async()=>assert.fail(),apply:async()=>{applied++;return {status:'applied'}}}
  const {dispatch}=createWorkspaceRegistry(async()=>root,undefined,policy)
  const result=await executePythonCodeMode('return tools.create_file(path="notes.txt", content="hello", _options={"requireApproval": True})',dispatch,signal())
  assert.ok(result instanceof DeferredOperation)
  assert.equal((await result.complete(signal())).result.status,'denied')
  assert.equal(asked,1);assert.equal(applied,0)
})

test('Default provider loop receives Python preflight, describes and writes multiline content through same registry',async t=>{
  const root=await mkdtemp(path.join(await realpath(tmpdir()),'tidecode-python-loop-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const receipts=[]
  const policy={mode:'Full access',ask:async()=>assert.fail(),recycle:async()=>assert.fail(),apply:async(prepared,s)=>{const result=await prepared.apply(s);return {status:result.changed?'applied':'unchanged',revision:result.revision}}}
  const hidden=createWorkspaceRegistry(async()=>root,undefined,policy)
  const preflight=initialPreflightMessages(await listPreflight(hidden.dispatch,false,signal()),[])
  assert.match(preflight[0].content[0].input.code,/^return tools\.discover/)
  const {dispatch}=createWorkspaceRegistry(async()=>root,async r=>receipts.push(r),policy)
  const user={role:'user',content:'Create a page.'}
  let round=0,saved
  const inputs=['return tools.describe(name=["read", "create_file"])','return tools.create_file(path="index.html", content="""<h1>Hello</h1>\n<p>Welcome!</p>\n""")']
  await runCodeMode({id:'python-fixture',profileId:'fixture',model:'fixture',messages:[user],codeModePreflight:preflight},32000,true,signal(),()=>{},dispatch,
    async(request,s,emit,step)=>{
      assert.match(request.system,/restricted Python/)
      if(round===1){
        const result=step.messages.find(m=>m.role==='tool'&&m.content.some(c=>c.toolCallId==='python-1')).content[0]
        assert.match(result.output.value,/return tools\.create_file/)
        assert.match(result.output.value,/python/)
      }
      if(round<inputs.length){
        const call={type:'tool-call',toolCallId:'python-'+(round+1),toolName:'exec',input:{code:inputs[round++]}}
        step.complete({messages:[{role:'assistant',content:[call]}],calls:[call],finishReason:'tool-calls'})
      }else step.complete({messages:[{role:'assistant',content:'Done.'}],calls:[],finishReason:'stop'})
      return {inputTokens:1,outputTokens:1}
    },async messages=>{saved=structuredClone(messages)})
  assert.equal(await readFile(path.join(root,'index.html'),'utf8'),'<h1>Hello</h1>\n<p>Welcome!</p>\n')
  assert.deepEqual(receipts.filter(r=>r.kind==='discovery').map(r=>r.entries[0].name),['read','create_file'])
  assert.ok(saved.some(m=>m.role==='assistant'&&Array.isArray(m.content)&&m.content.some(c=>c.input?.code===inputs[1])))
})


test('Python List and Read have disjoint scope; Delete is discoverable and handles folders',async t=>{
  const root=await mkdtemp(path.join(await realpath(tmpdir()),'tidecode-python-list-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const {mkdir,writeFile,rename}=await import('node:fs/promises')
  await mkdir(path.join(root,'nested'))
  await writeFile(path.join(root,'nested','hello.txt'),'Hello')
  const policy={mode:'Full access',ask:async()=>assert.fail(),recycle:target=>rename(target,path.join(root,'recycled')),apply:async(prepared,s)=>{await prepared.apply(s);return {status:'applied'}}}
  const {dispatch}=createWorkspaceRegistry(async()=>root,undefined,policy)
  const run=code=>executePythonCodeMode(code,dispatch,signal())
  const catalog=(await listPreflight(dispatch,false,signal()))[0].result.tools.map(t=>t.name)
  for(const name of ['list','read','delete'])assert.ok(catalog.includes(name))
  const listing=await run('return tools.list()')
  assert.equal(listing.kind,'directory');assert.deepEqual(listing.entries,[{name:'nested',kind:'directory'}])
  assert.match((await run('return tools.read(path=".")')).message,/tools.list/)
  assert.equal((await run('return tools.read(path="nested/hello.txt")')).text,'Hello')
  assert.equal((await run('return tools.list(path="nested/hello.txt")')).status,'error')
  assert.equal((await run('return tools.delete(path="nested")')).status,'error')
  assert.equal((await run('return tools.delete(path="nested", recursive=True)')).status,'applied')
  assert.equal(await readFile(path.join(root,'recycled','hello.txt'),'utf8'),'Hello')
})



test('Source-owned parser preserves CRLF, Unicode and exact multiline tool receipts', async () => {
  const calls = []
  const dispatch = async (name, args, signal, options) => {
    calls.push({ name, args, options })
    return args
  }
  const source = [
    'payload = r"""div { color: red; }',
    'C:\\Users\\Admin\\notes',
    '雪 😀',
    '"""',
    'decoded = "\\u2603\\U0001f600\\x41\\101"',
    'for path in ["app.css", "view.tsx"]:',
    '    tools.create_file(path=path, content=payload)',
    'return tools.read(path=decoded), tools.read(path="app.css")',
  ].join('\r\n')
  const result = await executePythonCodeMode(source, dispatch, signal())
  assert.deepEqual(result, [{ path: '☃😀AA' }, { path: 'app.css' }])
  const literal = 'div { color: red; }\nC:\\Users\\Admin\\notes\n雪 😀\n'
  assert.deepEqual(calls, [
    { name: 'create_file', args: { path: 'app.css', content: literal }, options: undefined },
    { name: 'create_file', args: { path: 'view.tsx', content: literal }, options: undefined },
    { name: 'read', args: { path: '☃😀AA' }, options: undefined },
    { name: 'read', args: { path: 'app.css' }, options: undefined },
  ])
})

test('Source-owned parser rejects malformed final syntax and bounded pathological input before dispatch', async () => {
  let calls = 0
  const invalid = [
    'tools.create_file(path="x", content="ok")\nreturn tools.read(path="x"',
    'tools.read(path=".")\nreturn ' + '('.repeat(120) + '1' + ')'.repeat(120),
    'tools.read(path=".")\nreturn ' + '1+'.repeat(300) + '1',
    'tools.read(path=".")\nreturn tools.read.constructor()',
    'tools.read(path=".")\nreturn tools.read(**{"path":"a"},path="b")',
  ]
  for (const code of invalid) {
    const result = await executePythonCodeMode(code, async () => { calls++; return {} }, signal())
    assert.equal(result.status, 'error', code)
    assert.match(result.message, /Python tool code, line \d+, column \d+:/)
  }
  assert.equal(calls, 0)
})


test('Optional injected tool imports preserve namespace, dispatch, and approval options',async()=>{
  const calls=[]
  const dispatch=async(name,args,s,options)=>{calls.push({name,args,options});return args}
  const expected=[{path:'a'},{path:'b'},{path:'c'}]
  const code='import tools as t\nfrom tools import read, list as ls\nreturn [t.read(path="a"),read(path="b"),ls(path="c",_options={"requireApproval":True})]'
  assert.deepEqual(await executePythonCodeMode(code,dispatch,signal()),expected)
  assert.deepEqual(calls.map(c=>c.name),['read','read','list'])
  assert.deepEqual(calls.at(-1).options,{requireApproval:true})
  calls.length=0
  for(const code of [
    'import os\nreturn tools.read(path=".")',
    'from tools import unknown\nreturn tools.read(path=".")',
    'from tools import read\nreturn read',
    'import tools as t\nreturn t',
    'from tools import read\nread = 1\nreturn read',
    'tools.read(path=".")\nimport tools',
    'from tools import constructor\nreturn tools.read(path=".")',
  ]){
    const result=await executePythonCodeMode(code,dispatch,signal())
    assert.equal(result.status,'error',code)
    assert.match(result.message,/Python tool code, line \d+, column \d+:/,code)
  }
  assert.equal(calls.length,0)
})

test('Python batches List and Read within loops using local JSON methods without additional provider calls',async t=>{
  const root=await mkdtemp(path.join(await realpath(tmpdir()),'tidecode-data-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const {mkdir,writeFile}=await import('node:fs/promises')
  await mkdir(path.join(root,'src'));await mkdir(path.join(root,'docs'))
  await writeFile(path.join(root,'src','a.ts'),'const a=1')
  await writeFile(path.join(root,'docs','b.md'),'# B')
  const {dispatch}=createWorkspaceRegistry(async()=>root,undefined,{mode:'Manual',ask:async()=>assert.fail(),apply:async()=>assert.fail(),recycle:async()=>assert.fail()})
  const called=[]
  const run=code=>executePythonCodeMode(code,async(...args)=>{called.push(args[0]);return dispatch(...args)},signal())
  const described=await run('return tools.describe(name=["list","read"])')
  assert.deepEqual(described.tools.map(tool=>tool.name),['list','read'])
  called.length=0
  const r=await run([
    'out = []',
    'for folder in ["src", "docs"]:',
    '    r = tools.list(path=folder)',
    '    for entry in r.get("entries", []):',
    '        if entry.get("kind") != "file": continue',
    '        if not entry.get("name", "").endswith(".ts"): continue',
    '        out.append(tools.read(path=folder + "/" + entry.get("name")))',
    'return {"count": len(out), "files": out}',
  ].join('\n'))
  assert.deepEqual(called,['list','read','list'])
  assert.equal(r.count,1,JSON.stringify(r))
  assert.match(r.files[0].text,/const a=1/)
  called.length=0
  const data=await run([
    'd = {"nil": None, "count": 0, "items": [" A ", "B"]}',
    'out = []',
    'for i, v in enumerate(d.get("items")):',
    '    out.append([i, v.strip().lower()])',
    'for k, v in d.items():',
    '    if k == "count": break',
    '    out.append([k, v])',
    'out.extend(range(2, 5))',
    'return [out, d.get("nil", 5), d.get("missing", 5), d.get("constructor", 5), "count" in d, "x" not in d, d.get("nil") is None, [] or [1], [1] and 3, not [], sorted([3,1,2]), sum(range(4)), ",".join(["x","y"]), "ababa".replace("a","z",2), int("12")]',
  ].join('\n'))
  assert.deepEqual(data,[[[0,'a'],[1,'b'],['nil',null],2,3,4],null,5,5,true,true,true,[1],3,true,[1,2,3],6,'x,y','zbzba',12])
  for(const code of [
    'tools.list(path=".")\nreturn {}.constructor()',
    'tools.list(path=".")\nreturn {}["constructor"]()',
    'tools.list(path=".")\nreturn tools.list.get("x")',
    'tools.list(path=".")\nreturn open("secret")',
    'tools.list(path=".")\nbreak',
    'tools.list(path=".")\nreturn {}.get()',
  ]){
    const denied=await run(code)
    assert.equal(denied.status,'error',code)
  }
  assert.equal(called.length,0)
  const bounded=await run('return range(100001)')
  assert.equal(bounded.status,'error')
  assert.match(bounded.message,/range exceeds/)
})
