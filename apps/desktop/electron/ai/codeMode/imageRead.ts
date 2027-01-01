import { WorkspaceAccessError } from '../../projects/projectFilesystem.ts'
import { matchesImageType } from '../../projects/projectImage.ts'
import { rasterMediaType } from '../../../src/shared/projectPreview.ts'
import type { ReadImageMetadata } from '../../../src/shared/ai.ts'
import { imageMetadata,isSourceImageMetadata,type ImageMetadata } from './imageMetadata.ts'
import { normalizeImage } from './normalizeImage.ts'
export {maxImageSourceBytes} from './imageMetadata.ts'

export const maxImageBytes = 8 * 1024 * 1024
const allowedMedia = new Set(['image/png','image/jpeg','image/gif','image/webp'])
export function visionMediaType(path:string) {
  const mediaType = rasterMediaType(path)
  return mediaType && allowedMedia.has(mediaType) ? mediaType : undefined
}

/** Only metadata is enumerable/serializable; encoded image bytes never enter JS. */
export class ImageRead {
  readonly metadata: ReadImageMetadata
  readonly #bytes: Buffer
  constructor(path:string, bytes:Buffer, mediaType:string, original?:ImageMetadata) {
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maxImageBytes)throw new WorkspaceAccessError('Image exceeds the 8 MiB returned-image limit or is empty.')
    if(original!==undefined&&!isSourceImageMetadata(original))throw new WorkspaceAccessError('Invalid original image metadata.')
    if(visionMediaType(path)!==(original?.mediaType??mediaType)||!matchesImageType(bytes,mediaType))throw new WorkspaceAccessError('The file does not match a supported PNG, JPEG, WebP or GIF image.')
    try{
      this.metadata={kind:'image',path,...imageMetadata(bytes,mediaType),...(original?{original}:{})}
    }catch(error){throw new WorkspaceAccessError(error instanceof Error?error.message:'Invalid image metadata.')}
    this.#bytes=bytes
  }
  get bytes(){return this.#bytes}
  toJSON(){return this.metadata}
}

/** Guarded local files can be larger than immutable vision snapshots. */
export async function readLocalImage(path:string,bytes:Buffer,mediaType:string,signal:AbortSignal){
  try{
    const snapshot=await normalizeImage(bytes,mediaType,maxImageBytes,signal)
    return new ImageRead(path,snapshot.bytes,snapshot.metadata.mediaType,snapshot.original)
  }catch(error){
    signal.throwIfAborted()
    throw new WorkspaceAccessError(error instanceof Error?error.message:'Image normalization failed.')
  }
}
