import {createHash} from 'node:crypto'
import {inspectProjectTarget,parseProjectReference,readProjectDirectory,readProjectBytes,decodeProjectText,normalizeProjectLineEndings,maxPreviewBytes,WorkspaceAccessError} from '../../projects/projectFilesystem.ts'
import {projectDocumentVersion} from '../../projects/projectDocuments.ts'
import {createProjectRegexScanner} from '../../projects/projectRegexWorker.ts'
import {excludedSearchDirectory} from '../../projects/searchExclusions.ts'
import {maxSearchBytes,maxSearchEntries} from '../../projects/projectSearchFiles.ts'
import type {WorkspaceEntry} from '../../../src/shared/projectWorkspace.ts'
import {absoluteToolPath,protectControlRead,publicPath} from './locations.ts'
import {maxExecResultBytes} from './executor.ts'
import {formatToolResultMarkdown} from './resultMarkdown.ts'

type Position={path:string;kind:WorkspaceEntry['kind'];offset:number;revision?:string}
type Match={path:string;line?:number;column?:number;text?:string}
type SearchPage={matches:Match[];limited:boolean;nextCursor:string|null;skippedFiles?:number}
type Options={path:string;query:string;mode:'files'|'content';regex:boolean;caseSensitive:boolean;limit:number;cursor?:string;external:boolean}
const join=(parent:string,name:string)=>parent?parent+'/'+name:name
const position=(path:string,kind:WorkspaceEntry['kind'],offset=0,revision?:string):Position=>({path,kind,offset,...(revision?{revision}:{})})
function stale():never {throw new WorkspaceAccessError('Search cursor is stale or invalid. Restart the search.')}
function safeTarget(root:string,path:string){
  protectControlRead(absoluteToolPath(root,path))
  return inspectProjectTarget(root,parseProjectReference(path))
}

/** Stable depth-first order from the same guarded, sorted directory pages as List.
 * Resume at the exact next entry, jumping over earlier branches instead of
 * retaining a huge tree or depending on native enumeration order. */
async function* walk(root:string,folder:string,signal:AbortSignal,resume?:Position):AsyncGenerator<Position>{
  let after:WorkspaceEntry|undefined
  if(resume){
    const parts=parseProjectReference(resume.path)
    const prefix=parseProjectReference(folder)
    if(parts.length<=prefix.length||prefix.some((part,i)=>parts[i]!==part))stale()
    const name=parts[prefix.length]
    const child=join(folder,name)
    const kind:WorkspaceEntry['kind']=parts.length>prefix.length+1?'directory':resume.kind
    let info
    try{info=(await safeTarget(root,child)).info}catch{stale()}
    signal.throwIfAborted()
    if(kind==='directory'?!info.isDirectory():!info.isFile())stale()
    if(child===resume.path){
      yield resume
      if(kind==='directory')yield* walk(root,child,signal)
    }else yield* walk(root,child,signal,resume)
    after={name,kind}
  }
  for(;;){
    signal.throwIfAborted()
    const page=await readProjectDirectory(root,folder,after)
    signal.throwIfAborted()
    for(const entry of page.entries){
      signal.throwIfAborted()
      const child=join(folder,entry.name)
      if(entry.name.startsWith('.tidecode-save-')||entry.kind==='directory'&&excludedSearchDirectory(entry.name))continue
      try{protectControlRead(absoluteToolPath(root,child))}catch{continue}
      yield position(child,entry.kind)
      if(entry.kind==='directory'){
        // A disappearing/inaccessible child is an explicit incomplete search,
        // not a silent jump to an unrelated sibling.
        yield* walk(root,child,signal)
      }
    }
    if(!page.limited)return
    after=page.entries.at(-1)
    if(!after)throw new WorkspaceAccessError('Could not continue the directory search safely.')
  }
}

export async function searchWorkspacePage(root:string,options:Options,signal:AbortSignal):Promise<SearchPage>{
  const {path,query,mode,regex,caseSensitive,limit,external}=options
  const key=createHash('sha256').update(JSON.stringify([root,path,query,mode,regex,caseSensitive])).digest('base64url')
  const encode=(next:Position)=>Buffer.from(JSON.stringify({key,next})).toString('base64url')
  let resume:Position|undefined
  if(options.cursor!==undefined){
    try{
      const decoded=JSON.parse(Buffer.from(options.cursor,'base64url').toString('utf8'))
      if(decoded.key!==key||!decoded.next||typeof decoded.next.path!=='string'||!['file','directory'].includes(decoded.next.kind)||!Number.isSafeInteger(decoded.next.offset)||decoded.next.offset<0||(decoded.next.revision!==undefined&&typeof decoded.next.revision!=='string'))stale()
      resume=decoded.next
      parseProjectReference(resume!.path)
    }catch{stale()}
  }
  const inspected=await safeTarget(root,path)
  const isDirectory=inspected.info.isDirectory()
  if(!isDirectory&&!inspected.info.isFile())throw new WorkspaceAccessError('This location is not searchable.')
  if(!isDirectory&&resume&&(resume.path!==path||resume.kind!=='file'))stale()
  const patternSource=regex?query:query.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&')
  const flags=caseSensitive?'gu':'giu'
  let pattern:RegExp
  try{pattern=new RegExp(patternSource,flags)}catch{throw new WorkspaceAccessError('Invalid regular expression.')}
  const matches:Match[]=[]
  let skipped=0,visited=0,remaining=maxSearchBytes
  const deadline=Date.now()+3000
  let scanner:ReturnType<typeof createProjectRegexScanner>|undefined
  const scanRegex=(text:string,count:number,offset=0)=>(scanner??=createProjectRegexScanner(patternSource,flags+'d',signal)).scan(text,count,offset)
  const page=(next?:Position):SearchPage=>({matches,limited:!!next||skipped>0,nextCursor:next?encode(next):null,...(skipped?{skippedFiles:skipped}:{})})
  const add=(item:Match,next:Position)=>{
    if(matches.length>=limit)return false
    matches.push(item)
    const serialized=JSON.stringify(page(next))
    if(Buffer.byteLength(serialized)>maxExecResultBytes||Buffer.byteLength(formatToolResultMarkdown(serialized))>maxExecResultBytes){
      matches.pop()
      if(!matches.length)throw new WorkspaceAccessError('A search match exceeds the shared result limit. Narrow the search.')
      return false
    }
    return true
  }
  try{
    const candidates=isDirectory?walk(root,path,signal,resume):(async function*(){yield resume??position(path,'file')})()
    for await(const candidate of candidates){
      signal.throwIfAborted()
      if(++visited>maxSearchEntries||(visited>1&&Date.now()>deadline))return page(candidate)
      if(candidate.kind==='directory')continue
      const name=publicPath(root,candidate.path,external)
      if(mode==='files'){
        pattern.lastIndex=0
        const matched=regex?(await scanRegex(candidate.path,1)).length>0:pattern.test(candidate.path)
        if(matched&&!add({path:name},candidate))return page(candidate)
        continue
      }
      let read:Awaited<ReturnType<typeof readProjectBytes>>
      try{
        const {info}=await safeTarget(root,candidate.path)
        signal.throwIfAborted()
        if(info.size>maxPreviewBytes){if(candidate.revision)stale();skipped++;continue}
        if(info.size>remaining)return page(candidate)
        read=await readProjectBytes(root,candidate.path)
      }catch(error){
        signal.throwIfAborted()
        if(candidate.revision)stale()
        skipped++;continue
      }
      remaining-=read.bytes.length
      const revision=projectDocumentVersion(read)
      if(candidate.revision!==undefined&&candidate.revision!==revision)stale()
      let text:string
      try{text=normalizeProjectLineEndings(decodeProjectText(read.bytes))}catch{skipped++;continue}
      const append=(offset:number,length:number,line:number,start:number,end:number)=>{
        const beforeStart=Math.max(start,offset-60),matchedEnd=Math.min(offset+256,offset+length),afterEnd=Math.min(end,offset+length+100)
        const snippet=(beforeStart>start?'.':'')+text.slice(beforeStart,matchedEnd)+(matchedEnd<offset+length?'.':'')+text.slice(offset+length,afterEnd)+(afterEnd<end?'.':'')
        const next=position(candidate.path,'file',offset,revision)
        return add({path:name,line,column:offset-start+1,text:snippet},next)?undefined:next
      }
      if(regex){
        const found=await scanRegex(text,limit-matches.length+1,candidate.offset)
        for(const item of found){
          const start=item.offset-item.column+1,newline=text.indexOf('\n',start)
          const next=append(item.offset,item.length,item.line,start,newline<0?text.length:newline)
          if(next)return page(next)
        }
      }else{
        pattern.lastIndex=candidate.offset
        let start=0,line=1,end=-1
        for(const match of text.matchAll(pattern)){
          while(match.index>end){
            if(end>=0){start=end+1;line++}
            const newline=text.indexOf('\n',start)
            end=newline<0?text.length:newline
          }
          const next=append(match.index,match[0].length,line,start,end)
          if(next)return page(next)
        }
      }
    }
    return page()
  }finally{scanner?.stop()}
}
