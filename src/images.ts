/**
 * Image helpers for inbound Feishu attachments.
 *
 * Feishu reports a media type per resource, but the value can be missing or
 * wrong (an encrypted CDN may say `application/octet-stream`). The bytes are the
 * authority: the Host only accepts PNG/JPEG/GIF/WebP, so this module sniffs the
 * signature and refuses anything else.
 *
 * @module dsh-plugin-im-remote-control/images
 */
import type { ImageMediaType, PromptImagePart } from './types.ts'

/** Largest image this plugin forwards; the Host may enforce a tighter bound. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

/** Most images attached from one message; extras are reported, never dropped silently. */
export const MAX_IMAGES_PER_MESSAGE = 4

/** Read the image signature; undefined for anything the Host cannot display. */
export function sniffImageMediaType(bytes: Uint8Array): ImageMediaType | undefined {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  // JPEG SOI followed by any marker.
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6) {
    const head = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0, bytes[4] ?? 0, bytes[5] ?? 0)
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0)
    const webp = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0)
    if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp'
  }
  return undefined
}

/** Total decoded bytes a dispatch body may carry in images. */
export const MAX_DISPATCH_IMAGE_BYTES = 16 * 1024 * 1024

/** One rejected dispatch image payload. */
export interface DispatchImageError {
  readonly error: string
  /** HTTP status the dispatch route should answer with. */
  readonly status: 400 | 413
}

/**
 * Decode and validate the optional `images` field of a dispatch body.
 *
 * Each entry is `{ mediaType?, data, name? }` with base64 `data`; the bytes are
 * the authority, so a declared type only has to agree with the sniffed one.
 * @param value - the request body's `images` member, if any.
 * @returns validated image parts, or the first violation as an HTTP error.
 */
export function decodeDispatchImages(value: unknown): { readonly images: PromptImagePart[] } | DispatchImageError {
  if (value === undefined) return { images: [] }
  if (!Array.isArray(value)) return { error: 'images must be an array', status: 400 }
  if (value.length > MAX_IMAGES_PER_MESSAGE) {
    return { error: `images may carry at most ${String(MAX_IMAGES_PER_MESSAGE)} entries`, status: 400 }
  }
  const images: PromptImagePart[] = []
  let total = 0
  for (const [index, item] of value.entries()) {
    if (item === null || typeof item !== 'object') {
      return { error: `images[${String(index)}] must be an object`, status: 400 }
    }
    const raw = item as { mediaType?: unknown; data?: unknown; name?: unknown }
    if (typeof raw.data !== 'string' || raw.data === '') {
      return { error: `images[${String(index)}].data must be a base64 string`, status: 400 }
    }
    const bytes = Buffer.from(raw.data, 'base64')
    if (bytes.length === 0) {
      return { error: `images[${String(index)}].data is empty or not base64`, status: 400 }
    }
    if (bytes.length > MAX_IMAGE_BYTES) {
      return { error: `images[${String(index)}] exceeds ${String(MAX_IMAGE_BYTES)} bytes`, status: 413 }
    }
    total += bytes.length
    if (total > MAX_DISPATCH_IMAGE_BYTES) {
      return { error: `images exceed ${String(MAX_DISPATCH_IMAGE_BYTES)} bytes in total`, status: 413 }
    }
    const mediaType = sniffImageMediaType(bytes)
    if (mediaType === undefined) {
      return { error: `images[${String(index)}] is not PNG/JPEG/GIF/WebP`, status: 400 }
    }
    if (typeof raw.mediaType === 'string' && raw.mediaType !== mediaType) {
      return { error: `images[${String(index)}].mediaType ${raw.mediaType} does not match ${mediaType}`, status: 400 }
    }
    images.push({
      type: 'image',
      mediaType,
      data: bytes.toString('base64'),
      ...(typeof raw.name === 'string' && raw.name !== '' ? { name: raw.name } : {}),
    })
  }
  return { images }
}
