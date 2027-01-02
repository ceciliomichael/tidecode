const {app, BrowserWindow, dialog, ipcMain}=require('electron')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {setTimeout:wait}=require('node:timers/promises')

delete process.env.VITE_DEV_SERVER_URL
const tempRoot=fs.realpathSync(os.tmpdir())
const scratch=fs.mkdtempSync(path.join(tempRoot,'tidecode-markdown-media-'))
const home=path.join(scratch,'home'),profile=path.join(scratch,'profile'),project=path.join(scratch,'Alpha')
for(const folder of [home,profile,project])fs.mkdirSync(folder)
fs.mkdirSync(path.join(project,'generated'))
fs.writeFileSync(path.join(project,'generated','local.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRaoAAAAASUVORK5CYII=','base64'))
app.setPath('home',home);app.setPath('userData',profile)
dialog.showOpenDialog=async()=>({canceled:false,filePaths:[project]})
const key='fixture-deepseek-key'
// Feed precise, held chunks through the actual preload/renderer event path.
// Provider smoothing would otherwise coalesce the very intermediate states
// this visual regression is intended to measure. Everything is isolated.
let startRequest
const register=ipcMain.handle.bind(ipcMain)
ipcMain.handle=(channel,callback)=>register(channel,(event,...args)=>{
  if(channel==='tidecode:ai:start'){
    startRequest=args[0]
    return {ok:true,value:{text:startRequest.text}}
  }
  if(channel==='tidecode:ai:cancel'){
    assert.equal(args[0],startRequest.id)
    event.sender.send('tidecode:ai:run-event',{type:'cancelled',id:startRequest.id,at:Date.now()})
    return {ok:true}
  }
  return callback(event,...args)
})
global.fetch=async(input,init)=>{
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+key)
  assert.equal(String(input),'https://api.deepseek.com/v1/models')
  return new Response(JSON.stringify({object:'list',data:[{id:'deepseek-flash',name:'DeepSeek-V4.1-Flash',context_window:1048576,max_output_tokens:393216,input_modalities:['text','image'],output_modalities:['text'],effort:{supported_levels:['low','high','max'],default_level:'high'}}]}),{headers:{'content-type':'application/json'}})
}
async function until(fn,label){
  const deadline=performance.now()+20000
  while(performance.now()<deadline){const value=await fn();if(value)return value;await wait(60)}
  throw Error('Timed out: '+label)
}
app.once('quit',()=>{
  try{const target=fs.realpathSync(scratch);if(path.dirname(target)===tempRoot&&path.basename(target).startsWith('tidecode-markdown-media-'))fs.rmSync(target,{recursive:true,force:true})}catch{}
})
app.whenReady().then(async()=>{
  const requests=[]; require('electron').session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(details,cb)=>{requests.push(details.url);cb({cancel:true})}); await import(pathToFileURL(path.join(__dirname,'../dist-electron/main.cjs')).href)
  const win=await until(()=>BrowserWindow.getAllWindows()[0],'desktop window')
  win.setSize(1000,710)
  win.webContents.setBackgroundThrottling(false)
  win.webContents.setZoomFactor(1)
  const js=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')')
  const click=(selector,text)=>until(()=>js((selector,text)=>{
    const node=[...document.querySelectorAll(selector)].find(el=>el.getClientRects().length&&(!text||el.textContent.trim()===text)&&!el.disabled)
    if(!node)return false;node.scrollIntoView({block:'center'});node.click();return true
  },selector,text),text??selector)
  const label=name=>click('button[aria-label="'+name+'"]')
  const fill=(name,value)=>until(()=>js((name,value)=>{
    const node=[...document.querySelectorAll('input,textarea')].find(el=>el.getAttribute('aria-label')===name&&el.getClientRects().length)
    if(!node||node.disabled)return false
    const setter=Object.getOwnPropertyDescriptor(node instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set
    setter.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));return true
  },name,value),name)
  await label('Settings')
  await until(()=>js(()=>{
    const item=[...document.querySelectorAll('[aria-label="Settings navigation"] [data-sidebar-item]')].find(el=>el.textContent.startsWith('Providers')&&el.getClientRects().length)
    if(!item)return false;item.click();return true
  }),'Providers')
  await click('[data-provider="deepseek"] button','Connect')
  await fill('DeepSeek API key',key);await click('dialog[open] button','Connect')
  await until(()=>js(()=>!document.querySelector('dialog[open]')&&document.querySelector('[data-provider="deepseek"]')?.innerText.includes('Connected')),'provider connected')
  await click('button','Back to app')
  await label('Add project')
  await until(()=>js(()=>document.querySelector('[aria-label="Conversation"]')?.innerText.includes('Start a conversation in Alpha')),'project selected')
  const editor=process.argv.includes('--editor')
  if(editor){
    await label('Settings')
    await until(()=>js(()=>{
      const item=[...document.querySelectorAll('[aria-label="Settings navigation"] [data-sidebar-item]')].find(el=>el.textContent.startsWith('General')&&el.getClientRects().length)
      if(!item)return false;item.click();return true
    }),'General')
    await click('button','Editor View')
    await click('button','Back to app')
    await until(()=>js(()=>[...document.querySelectorAll('textarea[aria-label="Message"]')].some(el=>el.getClientRects().length)),'Editor conversation opened')
  }
  await fill('Message','Markdown media and directives fixture');await label('Send message')
  await until(()=>!!startRequest,'run started')
  const send=(type,fields={})=>win.webContents.send('tidecode:ai:run-event',{type,id:startRequest.id,at:Date.now(),...fields})
  const md=[
    '# Media fixture',
    '![Guarded local image](generated/local.png)',
    '::image[Guarded local directive]{src="generated/local.png"}',
    '![Normal remote image](https://fixture.invalid/normal.png)',
    '::image[Directive remote image]{src="https://fixture.invalid/directive.png"}',
    '::audio[Remote audio]{src="https://fixture.invalid/speech.wav"}',
    '::video[Remote video]{src="https://fixture.invalid/video.mp4" poster="https://fixture.invalid/poster.png"}',
    '::link-preview[Preview]{href="https://fixture.invalid/page" src="https://fixture.invalid/thumb.png" description="Fixture description"}',
    '![Invalid source](javascript:alert(1))',
    '::image[Credential URL]{src="https://name:secret@fixture.invalid/private.png"}',
    '::audio[Local audio]{src="generated/speech.wav"}',
    '::attachment[APK fixture]{href="build/app.apk" filename="app.apk"}',
    ':attachment[Inline attachment]{href=build/app.apk}',
    '::::tabs[Working tabs]\n:::tab[One]\n\nTab content one.\n\n:::\n:::tab[Two]\n\nTab content two.\n\n:::\n::::',
    '::::tabs[Mixed tabs]\nUnexpected text outside a tab.\n\n:::tab[Actual tab]\n\nVisible tab content.\n\n:::\n::::',
    '::::accordion\nText outside a section.\n\n:::section[Section label]\n\nSection body.\n\n:::\n::::',
    '::::steps\nText outside a step.\n\n:::step[Step label]\n\nStep body.\n\n:::\n::::',
    '::::timeline\nText outside an event.\n\n:::event[Event label]\n\nEvent body.\n\n:::\n::::',
    ':::preview[Preserve preview label]{name="button"}\n\nPreview supplied content.\n\n:::',
    '```mermaid\nflowchart TD\nA --> B\nclick A "https://fixture.invalid/blocked"\n```',
    '<script>window.BADMARKDOWN=1</script>',
  ].join('\n\n')
  send('text',{delta:md});send('completed')
  const body=()=>js(()=>[...document.querySelectorAll('[data-response-body]')].find(el=>el.getClientRects().length)?.innerText)
  await until(async()=>(await body())?.includes('Unable to render diagram'),'settled invalid diagram')
  await until(()=>js(()=>!![...document.querySelectorAll('[data-response-body] button')].find(b=>b.textContent.includes('Load video from fixture.invalid'))),'remote load affordance')
  await js(()=>{const root=document.querySelector('[data-response-body]');root.querySelector('h1').scrollIntoView({block:'center'})})
  await until(()=>js(()=>[...document.querySelectorAll('img[alt="Guarded local image"]')].some(img=>img.naturalWidth===1 && img.src.startsWith('blob:'))),'project-scoped local image loaded through guarded blob')
  await label('Preview image: Guarded local directive')
  await until(()=>js(()=>!!document.querySelector('dialog[open] img[alt="Guarded local directive"][src^="blob:"]')),'guarded directive opens local preview dialog')
  await click('dialog[open] button[aria-label="Close dialog"]')
  await js(()=>{const root=document.querySelector('[data-response-body]');root.querySelector('h1').scrollIntoView({block:'center'});root.querySelector('[data-diagram-title]').scrollIntoView({block:'center'})})
  await wait(500)
  assert.deepEqual(requests,[],'No remote media requests before a click, including video posters and directive thumbnails')
  const initial=await js(()=>{
    const root=[...document.querySelectorAll('[data-response-body]')].find(el=>el.getClientRects().length)
    return { text:root.innerText, unsafe:!!root.querySelector('[src^="javascript:"],[src^="https://name:"],[href^="javascript:"],script'), ran:!!window.BADMARKDOWN,
      autoMedia:!!root.querySelector('[src^="http:"],[src^="https:"],audio[src],video[src],video[poster]'),rawDownload:!!root.querySelector('a[download]'),
      sourceCopy:!!root.querySelector('[data-code-block] button[aria-label="Copy code"]'),
      authorLabel:root.innerText.includes('Preview supplied by the message') }
  })
  assert.equal(initial.unsafe,false);assert.equal(initial.ran,false)
  assert.equal(initial.autoMedia,false);assert.equal(initial.rawDownload,false)
  for(const text of ['Unexpected text outside a tab.','Actual tab','Visible tab content.','Text outside a section.','Section label','Section body.','Text outside a step.','Step label','Step body.','Text outside an event.','Event label','Event body.','Preserve preview label','Preview supplied content.']) assert.ok(initial.text.includes(text), 'Retains '+text)
  assert.ok(!initial.text.includes('Preview unavailable'))
  assert.equal(initial.authorLabel,true)
  assert.equal(initial.sourceCopy,true,'Invalid diagram remains copyable')
  const diagramSource=await js(async()=>{
    let copied=''
    Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async text=>{copied=text}})
    document.querySelector('[data-response-body] [data-code-block] button[aria-label="Copy code"]').click()
    await new Promise(resolve=>setTimeout(resolve,100))
    return copied
  })
  assert.equal(diagramSource,'flowchart TD\nA --> B\nclick A "https://fixture.invalid/blocked"','Copies exact invalid diagram source without executing it')
  await click('[data-response-body] button[role="tab"]','Two')
  await until(async()=>(await body())?.includes('Tab content two.'),'valid tabs remain usable')
  await click('[data-response-body] button','Load audio from fixture.invalid')
  await until(()=>requests.includes('https://fixture.invalid/speech.wav'),'explicit audio load attempted')
  assert.ok(requests.every(s=>s==='https://fixture.invalid/speech.wav'),'Audio opt-in did not load another resource')
  await click('[data-response-body] button','Load video from fixture.invalid')
  await until(()=>requests.includes('https://fixture.invalid/video.mp4'),'explicit video load attempted')
  assert.ok(!requests.includes('https://fixture.invalid/poster.png'),'Poster never requested implicitly')
  await click('[data-response-body] button','Load image from fixture.invalid')
  await until(()=>requests.some(s=>s.endsWith('.png')),'explicit image load attempted')
  assert.ok(requests.every(s=>['https://fixture.invalid/speech.wav','https://fixture.invalid/video.mp4','https://fixture.invalid/normal.png','https://fixture.invalid/directive.png','https://fixture.invalid/thumb.png'].includes(s)),'Only approved valid URLs may be requested')
  console.log('PASS: native Markdown media opt-in, no implicit network, blocked raw HTML/URL schemes, contextual attachments, preserved malformed directive bodies, valid tabs, invalid-diagram source fallback')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
