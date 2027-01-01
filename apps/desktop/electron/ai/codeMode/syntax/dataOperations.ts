// Local JSON operations. No dynamic dispatch to user-provided methods or host APIs.
export const builtinArity = new Map<string, readonly [number,number]>([
  ['len',[1,1]], ['range',[1,3]], ['sorted',[1,1]], ['list',[1,1]], ['sum',[1,1]],
  ['enumerate',[1,2]], ['str',[1,1]], ['int',[1,1]], ['bool',[1,1]],
])
export const methodArity = new Map<string, readonly [number,number]>([
  ['get',[1,2]], ['keys',[0,0]], ['values',[0,0]], ['items',[0,0]],
  ['append',[1,1]], ['extend',[1,1]], ['lower',[0,0]], ['upper',[0,0]],
  ['strip',[0,0]], ['startswith',[1,1]], ['endswith',[1,1]],
  ['split',[0,1]], ['join',[1,1]], ['replace',[2,3]],
])

// Serialized after TS compilation into the isolated guest. Keep self-contained.
function localData(name:string, receiver:unknown, args:unknown[]):unknown {
  const fail=(detail:string):never=>{throw new TypeError(name+': '+detail)}
  const own=(x:object,key:string)=>Object.prototype.hasOwnProperty.call(x,key)
  const dict=(x:unknown):Record<string,unknown>=>{
    if(x===null||typeof x!=='object'||Array.isArray(x))return fail('requires a dictionary')
    return x as Record<string,unknown>
  }
  const array=(x:unknown):unknown[]=>Array.isArray(x)?x:fail('requires a list')
  const string=(x:unknown):string=>typeof x==='string'?x:fail('requires a string')
  const integer=(x:unknown):number=>typeof x==='number'&&Number.isSafeInteger(x)?x:fail('requires a safe integer')
  const iterable=(x:unknown):unknown[]=>Array.isArray(x)?x:typeof x==='string'?Array.from(x):Object.keys(dict(x))
  switch(name){
    case 'bool': return args[0]===null||args[0]===undefined?false:typeof args[0]==='object'?iterable(args[0]).length!==0:Boolean(args[0])
    case 'str': return args[0]===null?'None':args[0]===true?'True':args[0]===false?'False':typeof args[0]==='object'?JSON.stringify(args[0]):String(args[0])
    case 'int': {
      const value=args[0]
      if(typeof value==='boolean')return Number(value)
      if(typeof value==='string'&&!/^[+-]?\d+$/.test(value.trim()))return fail('requires a decimal integer')
      if(typeof value!=='number'&&typeof value!=='string')return fail('requires a number or integer string')
      return integer(Math.trunc(Number(value)))
    }
    case 'enumerate': {
      const start=args.length===2?integer(args[1]):0
      return iterable(args[0]).map((value,index)=>[integer(start+index),value])
    }
    case 'unpack': {
      const values=iterable(args[0])
      if(values.length!==args[1])return fail('loop target count does not match item count')
      return values
    }
    case 'iter': return iterable(args[0])
    case 'contains': {
      const [key,value]=args
      if(Array.isArray(value))return value.includes(key)
      if(typeof value==='string')return value.includes(string(key))
      return typeof key==='string'&&own(dict(value),key)
    }
    case 'len': return iterable(args[0]).length
    case 'list': return iterable(args[0]).slice()
    case 'range': {
      const start=args.length===1?0:integer(args[0]),stop=integer(args[args.length===1?0:1]),step=args.length===3?integer(args[2]):1
      if(!step)return fail('step cannot be zero')
      const count=Math.max(0,Math.ceil((stop-start)/step))
      if(count>100000)return fail('range exceeds 100000 items')
      return Array.from({length:count},(_,i)=>start+i*step)
    }
    case 'sorted': {
      const values=iterable(args[0]).slice()
      if(!values.length)return values
      const type=typeof values[0]
      if((type!=='number'&&type!=='string')||!values.every(v=>typeof v===type))return fail('requires comparable numbers or strings')
      return values.sort((a,b)=>a===b?0:(a as number)<(b as number)?-1:1)
    }
    case 'sum': return iterable(args[0]).reduce<number>((total,value)=>typeof value==='number'?total+value:fail('requires numbers'),0)
    case 'get': {
      const value=dict(receiver),key=string(args[0])
      return own(value,key)?value[key]:args.length===2?args[1]:null
    }
    case 'keys': return Object.keys(dict(receiver))
    case 'values': return Object.values(dict(receiver))
    case 'items': return Object.entries(dict(receiver))
    case 'append': array(receiver).push(args[0]);return null
    case 'extend': for(const value of iterable(args[0]).slice())array(receiver).push(value);return null
    case 'lower': return string(receiver).toLowerCase()
    case 'upper': return string(receiver).toUpperCase()
    case 'strip': return string(receiver).trim()
    case 'startswith': return string(receiver).startsWith(string(args[0]))
    case 'endswith': return string(receiver).endsWith(string(args[0]))
    case 'split': {
      const value=string(receiver)
      if(!args.length||args[0]===null)return value.trim()?value.trim().split(/\s+/):[]
      const separator=string(args[0])
      if(!separator)return fail('empty separator')
      return value.split(separator)
    }
    case 'join': return iterable(args[0]).map(string).join(string(receiver))
    case 'replace': {
      const value=string(receiver),old=string(args[0]),replacement=string(args[1])
      const limit=args.length===3?integer(args[2]):-1
      if(!limit)return value
      let count=0
      return value.replaceAll(old,match=>limit<0||count++<limit?replacement:match)
    }
    default:return fail('unsupported local operation')
  }
}
export const dataHelperSource=()=> 'const $pyData = '+localData.toString()+';\n'
