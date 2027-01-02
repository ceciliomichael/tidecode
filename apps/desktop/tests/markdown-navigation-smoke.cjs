const {app, BrowserWindow, dialog, ipcMain}=require('electron')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {setTimeout:wait}=require('node:timers/promises')

delete process.env.VITE_DEV_SERVER_URL
const tempRoot=fs.realpathSync(os.tmpdir())
const scratch=fs.mkdtempSync(path.join(tempRoot,'tidecode-markdown-navigation-'))
const home=path.join(scratch,'home'),profile=path.join(scratch,'profile'),project=path.join(scratch,'Alpha')
for(const folder of [home,profile,project])fs.mkdirSync(folder)
app.setPath('home',home);app.setPath('userData',profile)
dialog.showOpenDialog=async()=>({canceled:false,filePaths:[project]})
const key='fixture-deepseek-key'
// Feed synthetic Markdown through the actual preload/renderer event path.
// Use an isolated mock provider; no external communication.
// Both Chat View and Editor View can run this regression.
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
  try{const target=fs.realpathSync(scratch);if(path.dirname(target)===tempRoot&&path.basename(target).startsWith('tidecode-markdown-navigation-'))fs.rmSync(target,{recursive:true,force:true})}catch{}
})
app.whenReady().then(async()=>{
  await import(pathToFileURL(path.join(__dirname,'../dist-electron/main.cjs')).href)
  const win=await until(()=>BrowserWindow.getAllWindows()[0],'desktop window')
  win.setSize(1000,710)
  win.webContents.setBackgroundThrottling(false)
  win.webContents.setZoomFactor(1)
  const js=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')')
  const click=(selector,text)=>until(()=>js((selector,text)=>{
    const node=[...document.querySelectorAll(selector)].find(el=>el.getClientRects().length&&(!text||el.textContent.trim()===text)&&!el.disabled)
    if(!node)return false;node.click();return true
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
  const md=[
    '[Reference][section] [Unicode](#caf%C3%A9) [Duplicate](#repeat-2) [Missing](#unavailable) [Start](#)',
    '[section]: #release-notes',
    'A footnote.[^note]',
    '[^note]: Footnote details.',
    '::toc',
    '# Release notes',
    'Release body.',
    '## Café',
    'Unicode body.',
    '## Repeat',
    'First occurrence.',
    '## Repeat',
    'Second occurrence.',
    ':::::tabs',
    '::::tab[First tab]',
    'This tab is initially active.',
    '::::',
    '::::tab[Second tab]',
    ':::details[Hidden details]',
    '### Nested heading',
    'Nested panels must reveal this text.',
    ':::',
    '::::',
    ':::::',
    'Closing paragraph.',
  ].join('\n\n')
  await fill('Message','Markdown navigation fixture')
  await label('Send message')
  await until(()=>!!startRequest,'run started')
  const send=(type,fields={})=>win.webContents.send('tidecode:ai:run-event',{type,id:startRequest.id,at:Date.now(),...fields})
  send('text',{delta:md})
  send('completed')
  await until(()=>js(()=>!!document.querySelector('[data-response-body] [data-markdown-root] h2')),'rendered headings')
  const current=()=>js(()=>location.href)
  const before=await current()
  const anchor=async(text,expected,within='[data-response-body]')=>{
    await click(within+' a',text)
    await until(()=>js(expected=>document.activeElement?.textContent.replace(/\s+/g,' ').trim()===expected,expected),'focused '+expected)
    assert.equal(await current(),before,'No renderer navigation')
  }
  await anchor('Reference','Release notes')
  await anchor('Unicode','Café')
  await anchor('Duplicate','Repeat')
  assert.equal(await js(()=>document.activeElement.getAttribute('data-md-heading')),'repeat-2')
  await until(()=>js(()=>!!document.querySelector('[data-response-body] [role="tabpanel"][hidden]')),'inactive tab present')
  await anchor('Nested heading','Nested heading','[data-response-body] nav')
  assert.equal(await js(()=>document.activeElement.closest('[role="tabpanel"]').hidden),false)
  assert.equal(await js(()=>document.activeElement.closest('[role="region"]').inert),false)
  await click('[data-response-body] a','1')
  await until(()=>js(()=>document.activeElement?.id.includes('-f-fn-note')),'focused footnote')
  await click('[data-response-body] a','↩')
  await until(()=>js(()=>document.activeElement?.id.includes('-f-fnref-note')),'focused backlink')
  assert.equal(await current(),before)
  await click('[data-response-body] a','Missing')
  await until(()=>js(()=>[...document.querySelectorAll('[role="status"]')].some(el=>el.textContent.includes('Section not found in this message.'))),'missing section feedback')
  assert.equal(await current(),before,'Missing fragment never changes renderer URL')
  await click('[data-response-body] a','Start')
  await until(()=>js(()=>![...document.querySelectorAll('[role="status"]')].some(el=>el.textContent.includes('Section not found in this message.'))),'valid navigation clears missing section feedback')
  assert.equal(await current(),before,'Empty fragment never changes renderer URL')
  console.log('PASS: native scoped reference/encoded/duplicate headings, nested tab and details reveal, footnotes, missing/empty links')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
