import { imageMetadata, sourceImageMetadata, maxImageSourcePixels, maxImageOutputSide, maxImageOutputPixels, type ImageMetadata } from './imageMetadata.ts'

export type ImageSnapshot={bytes:Buffer;metadata:ImageMetadata;original?:ImageMetadata}
const previewSide=2400
// At most one expensive native decoder/encoder at a time, even if several
// exec calls are outstanding. Original small images do not enter this queue.
let normalizationTail:Promise<unknown>=Promise.resolve()

/** Preserve small image bytes exactly. For larger guarded sources, make a
 * bounded, still WebP snapshot with original metadata; never rewrite the file.
 * Native decoding is lazy and only receives in-memory supported raster data. */
export async function normalizeImage(bytes:Buffer,mediaType:string,maxBytes:number,signal:AbortSignal):Promise<ImageSnapshot>{
  signal.throwIfAborted()
  if(!Number.isSafeInteger(maxBytes)||maxBytes<64||maxBytes>8*1024*1024)throw new Error('Invalid returned image size limit.')
  const original=sourceImageMetadata(bytes,mediaType)
  if(bytes.length<=maxBytes&&original.width<=maxImageOutputSide&&original.height<=maxImageOutputSide&&original.width*original.height<=maxImageOutputPixels)
    return {bytes,metadata:original}
  const process=async()=>{
    signal.throwIfAborted()
    // Do not load libvips for text reads or images already within output limits.
    const {default:sharp}=await import('sharp').catch(()=>{throw new Error('Local image normalization is unavailable. Install the supported sharp runtime.')})
    signal.throwIfAborted()
    const format=mediaType.slice('image/'.length)
    const input={limitInputPixels:maxImageSourcePixels,failOn:'error' as const,sequentialRead:true,pages:1}
    const deadline=Date.now()+30_000
    try {
      const probe=await sharp(bytes,input).metadata()
      if(probe.format!==format)throw new Error('Image format mismatch.')
      signal.throwIfAborted()
      let side=Math.min(previewSide,Math.max(original.width,original.height))
      const encode=async(lossless:boolean,quality:number)=>{
        signal.throwIfAborted()
        const remaining=deadline-Date.now()
        if(remaining<=0)throw new Error('Image normalization timed out.')
        const rendered=await sharp(bytes,input).autoOrient()
          .resize({width:side,height:side,fit:'inside',withoutEnlargement:true})
          .webp({lossless,quality,alphaQuality:100,effort:3})
          .timeout({seconds:Math.max(1,Math.min(10,Math.ceil(remaining/1000)))})
          .toBuffer()
        signal.throwIfAborted()
        if(rendered.length>maxBytes)return undefined
        return {bytes:rendered,metadata:imageMetadata(rendered,'image/webp'),original}
      }
      // Lossless scaled pixels are valuable for screenshots; never make a
      // lossy attempt when the original fits in the existing snapshot budget.
      if(mediaType!=='image/jpeg'){
        const lossless=await encode(true,100)
        if(lossless)return lossless
      }
      for(let pass=0;pass<7;pass++){
        const rendered=await encode(false,Math.max(76,90-pass*3))
        if(rendered)return rendered
        if(side===1)break
        side=Math.max(1,Math.floor(side*.74))
      }
    }catch{
      signal.throwIfAborted()
      throw new Error('Could not decode or normalize the supported image within the source and processing limits.')
    }
    throw new Error('Image could not fit the returned image size limit after normalization.')
  }
  const job=normalizationTail.then(process)
  normalizationTail=job.then(()=>undefined,()=>undefined)
  return job
}
