/** Input and returned-image limits are separate. Always check headers before
 * invoking a pixel decoder; passing through a small image does not decode it. */
export const maxImageSourceBytes=32*1024*1024
export const maxImageSourceSide=12_000
export const maxImageSourcePixels=48_000_000
export const maxImageOutputSide=8192
export const maxImageOutputPixels=24_000_000
export const imageTypes=['image/png','image/jpeg','image/gif','image/webp'] as const
export type ImageMetadata={mediaType:string;width:number;height:number;byteLength:number}
export function isSourceImageMetadata(value:unknown):value is ImageMetadata {
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const item=value as Record<string,unknown>
  const {mediaType,width,height,byteLength}=item
  return imageTypes.some(type=>type===mediaType)&&typeof width==='number'&&Number.isSafeInteger(width)&&width>0&&width<=maxImageSourceSide
    &&typeof height==='number'&&Number.isSafeInteger(height)&&height>0&&height<=maxImageSourceSide&&width*height<=maxImageSourcePixels
    &&typeof byteLength==='number'&&Number.isSafeInteger(byteLength)&&byteLength>0&&byteLength<=maxImageSourceBytes
}
/** Inspect encoded metadata only; the host decides how to attach image bytes. */
function dimensions(bytes:Buffer,mediaType:string):{width:number;height:number}|undefined {
  if(mediaType==='image/png' && bytes.length>=33 && bytes.toString('ascii',12,16)==='IHDR' && bytes.readUInt32BE(8)===13)
    return {width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)}
  if(mediaType==='image/gif' && bytes.length>=13)
    return {width:bytes.readUInt16LE(6),height:bytes.readUInt16LE(8)}
  if(mediaType==='image/jpeg') {
    let p=2
    while(p<bytes.length) {
      if(bytes[p++]!==255)return
      while(bytes[p]===255)p++
      const marker=bytes[p++]
      if(marker===0xd9||marker===0xda)return
      if(marker===0||marker===0xd8||marker===1||(marker>=0xd0&&marker<=0xd7))continue
      if(p+2>bytes.length)return
      const length=bytes.readUInt16BE(p)
      if(length<2||p+length>bytes.length)return
      if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)&&length>=8)
        return {height:bytes.readUInt16BE(p+3),width:bytes.readUInt16BE(p+5)}
      p+=length
    }
  }
  if(mediaType==='image/webp'&&bytes.length>=20) {
    const chunk=bytes.toString('ascii',12,16), length=bytes.readUInt32LE(16)
    if(length>bytes.length-20)return
    if(chunk==='VP8X'&&length>=10)return {width:bytes.readUIntLE(24,3)+1,height:bytes.readUIntLE(27,3)+1}
    if(chunk==='VP8L'&&length>=5&&bytes[20]===0x2f) {
      const packed=bytes.readUInt32LE(21)
      return {width:(packed&0x3fff)+1,height:((packed>>>14)&0x3fff)+1}
    }
    if(chunk==='VP8 '&&length>=10&&bytes[23]===0x9d&&bytes[24]===1&&bytes[25]===0x2a)
      return {width:bytes.readUInt16LE(26)&0x3fff,height:bytes.readUInt16LE(28)&0x3fff}
  }
}
export function sourceImageMetadata(bytes:Buffer,mediaType:string):ImageMetadata {
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maxImageSourceBytes)throw new Error('Image exceeds the 32 MiB source limit or is empty.')
  const match = mediaType === 'image/png' ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) :
    mediaType === 'image/gif' ? ['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6)) :
    mediaType === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 :
    mediaType === 'image/webp' && bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP'
  const size = match ? dimensions(bytes, mediaType) : undefined
  const metadata={mediaType,...size,byteLength:bytes.length}
  if(!size||!isSourceImageMetadata(metadata))throw new Error('File does not match a supported image or exceeds the 12,000-pixel side / 48-megapixel source limit.')
  return metadata
}
export function imageMetadata(bytes:Buffer,mediaType:string):ImageMetadata {
  const metadata=sourceImageMetadata(bytes,mediaType)
  if(metadata.width>maxImageOutputSide||metadata.height>maxImageOutputSide||metadata.width*metadata.height>maxImageOutputPixels)
    throw new Error('Image exceeds the returned-image dimension limit (8192 pixels per side, 24 megapixels).')
  return metadata
}
