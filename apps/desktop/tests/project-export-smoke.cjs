const electron = require('electron')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { createReadStream, mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, openSync, closeSync, writeSync, readFileSync, statSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { setTimeout: wait } = require('node:timers/promises')

delete process.env.VITE_DEV_SERVER_URL
const tempRoot = realpathSync(tmpdir())
const stage = process.env.TIDECODE_EXPORT_STAGE
const name = 'app release 測試.apk'
const largeSize = 82 * 1024 * 1024 + 137
const fileHash = async filename => {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(filename)) digest.update(chunk)
  return digest.digest('hex')
}
async function until(fn, label) {
  for(let i=0;i<200;i++){ const result=await fn(); if(result)return result; await wait(100) }
  throw Error('Timed out: ' + label)
}
function fixturePath(value) {
  const actual = realpathSync(value)
  assert.equal(path.dirname(actual), tempRoot)
  assert.match(path.basename(actual), /^tidecode-native-export-/)
  return actual
}
async function child(location) {
  const { app, BrowserWindow, dialog, shell, session } = electron
  const home = path.join(location, 'home')
  const downloads = path.join(location, 'saved')
  const profile = path.join(location, 'profile-' + stage)
  mkdirSync(profile)
  app.setPath('home', home)
  app.setPath('userData', profile)
  app.setPath('downloads', downloads)
  const catalog = JSON.parse(readFileSync(path.join(home, '.tidecode', 'projects.json')))
  const [a,b] = catalog.projects
  const saved = path.join(downloads, 'saved.apk'), other = path.join(downloads, 'other.apk')
  let picked
  let confirm = false
  let pickerCalls = 0, confirmations = 0, launches = 0
  dialog.showSaveDialog = async (owner, options) => {
    assert.ok(owner instanceof BrowserWindow)
    assert.equal(path.dirname(options.defaultPath), downloads)
    assert.equal(path.extname(options.defaultPath), '.apk')
    pickerCalls++
    return picked ? { canceled: false, filePath:picked } : { canceled:true }
  }
  dialog.showMessageBox = async (owner, options) => {
    assert.ok(owner instanceof BrowserWindow)
    assert.equal(options.title,'Replace existing file?')
    confirmations++
    return {response:confirm?1:0,checkboxChecked:false}
  }
  shell.openExternal = async () => { launches++ }
  shell.openPath = async () => { launches++ }
  await app.whenReady()
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_details,callback)=>callback({cancel:true}))
  await import(pathToFileURL(path.join(__dirname,'../dist-electron/main.cjs')).href)
  const win = await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/dist/index.html')),'main window')
  win.hide()
  win.webContents.setBackgroundThrottling(false)
  const js = (fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')')
  await until(()=>js(()=>!!window.tidecodeProjects?.saveProjectFile),'project export preload')
  const list=await js(()=>window.tidecodeProjects.listProjects())
  assert.equal(list.ok,true)
  assert.deepEqual(list.value.map(p=>p.id),[a.id,b.id])
  const save=(id,relative,options)=>js((id,relative,options)=>window.tidecodeProjects.saveProjectFile(id,relative,options),id,relative,options)
  const inspect=(id,relative)=>js((id,relative)=>window.tidecodeProjects.inspectMarkdownFile(id,relative),id,relative)
  if(stage==='initial'){
    assert.deepEqual(await inspect(a.id,name),{ok:true,value:{kind:'artifact',size:largeSize}})
    assert.equal((await inspect(b.id,name)).value.size,13)
    for(const bad of [['unknown-project',name],[a.id,'../outside.apk'],[a.id,'nonexistent.apk']]){
      assert.equal((await save(...bad)).ok,false)
    }
    assert.equal(pickerCalls,0)
    picked=undefined
    assert.deepEqual(await save(a.id,name),{ok:true,value:{canceled:true}})
    picked=saved
    assert.deepEqual(await save(a.id,name,{suggestedName:'download.apk'}),{ok:true,value:{canceled:false,filename:'saved.apk',bytes:largeSize}})
    assert.equal(await fileHash(saved),await fileHash(path.join(a.root,name)))
    assert.deepEqual(await save(b.id,name),{ok:true,value:{canceled:true}})
    assert.equal(confirmations,1)
    assert.equal(statSync(saved).size,largeSize)
    assert.equal(pickerCalls,3)
  }else{
    // A fresh application process reloads the registered projects. The original
    // project ID, not whichever UI project is selected, chooses the bytes.
    picked=other
    assert.deepEqual(await save(b.id,name),{ok:true,value:{canceled:false,filename:'other.apk',bytes:13}})
    assert.equal(readFileSync(other,'utf8'),'other project')
    assert.equal(await fileHash(saved),await fileHash(path.join(a.root,name)))
    picked=saved;confirm=true
    assert.deepEqual(await save(b.id,name),{ok:true,value:{canceled:false,filename:'saved.apk',bytes:13}})
    assert.equal(readFileSync(saved,'utf8'),'other project')
    assert.equal(statSync(path.join(a.root,name)).size,largeSize)
    assert.equal(confirmations,1)
  }
  assert.equal(launches,0)
  console.log('PASS native project export:',stage)
  app.exit(0)
}

async function parent() {
  const location = mkdtempSync(path.join(tempRoot,'tidecode-native-export-'))
  try {
    const home = path.join(location,'home'), profile = path.join(home,'.tidecode')
    mkdirSync(home);mkdirSync(profile);mkdirSync(path.join(location,'saved'))
    const roots = ['project-a','project-b'].map(label=>{const folder=path.join(location,label);mkdirSync(folder);return realpathSync(folder)})
    const data = {version:1,projects:roots.map(root=>({id:randomUUID(),root}))}
    writeFileSync(path.join(profile,'projects.json'),JSON.stringify(data))
    const fd=openSync(path.join(roots[0],name),'wx')
    const bytes=Buffer.alloc(1024*1024,0x3c)
    try{ for(let at=0;at<largeSize;at+=bytes.length){bytes.writeUInt32LE(at,0);let n=0,length=Math.min(bytes.length,largeSize-at);while(n<length)n+=writeSync(fd,bytes,n,length-n,at+n)} }finally{closeSync(fd)}
    writeFileSync(path.join(roots[1],name),'other project')
    for(const name of ['initial','restarted']){
      await new Promise((resolve,reject)=>{
        const child=spawn(electron,[__filename],{windowsHide:true,stdio:'inherit',env:{...process.env,TIDECODE_EXPORT_STAGE:name,TIDECODE_EXPORT_FIXTURE:location}})
        const timer=setTimeout(()=>{child.kill();reject(Error('Native export smoke timeout'))},35000)
        child.once('error',e=>{clearTimeout(timer);reject(e)})
        child.once('exit',code=>{clearTimeout(timer);code===0?resolve():reject(Error('Native export smoke failed: '+code))})
      })
    }
  }finally{ rmSync(fixturePath(location),{recursive:true,force:true}) }
}
if(stage) child(fixturePath(process.env.TIDECODE_EXPORT_FIXTURE)).catch(error=>{console.error(error);electron.app.exit(1)})
else parent().catch(error=>{console.error(error);process.exitCode=1})
