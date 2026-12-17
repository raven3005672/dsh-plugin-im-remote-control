/**
 * Parse the content of one inbound Feishu message.
 *
 * Feishu delivers text, image, rich-text (`post`) and audio messages in one
 * event. The plugin forwards text/images and recognizes voice/audio; anything
 * else falls through as an empty payload and is reported to the sender.
 *
 * @module dsh-plugin-im-remote-control/inbound
 */
import { isAudioFileName } from './audio.ts'

/** A voice note or audio file the plugin should transcribe. */
export interface InboundAudio {
  /** Feishu resource key. */
  readonly fileKey: string
  /** Duration from the event, when present. */
  readonly durationMs?: number
  /** Original file name for a `file` message. */
  readonly fileName?: string
  /** Source message type. */
  readonly source: 'audio' | 'file'
}

/** What one message carries that the plugin can forward. */
export interface InboundPayload {
  /** Plain text, or the text extracted from a rich-text message. */
  readonly text: string
  /** Image keys, in message order; download them with the message resource API. */
  readonly imageKeys: readonly string[]
  /** Voice/audio resource, when the message carries one. */
  readonly audio?: InboundAudio
}

/** One element of a rich-text row. */
interface PostElement {
  readonly tag?: string
  readonly text?: string
  readonly image_key?: string
}

/** One rich-text body, per locale. */
interface PostBody {
  readonly title?: string
  readonly content?: readonly (readonly PostElement[])[]
}

/**
 * Read text and image keys from a message's `msg_type` and `content`.
 * @param msgType - Feishu message type (`text`, `image`, `post`, …).
 * @param raw - the event's JSON-encoded `content` string.
 * @returns the parts this plugin forwards; empty when the payload is unreadable.
 */
export function parseInbound(msgType: string | undefined, raw: string | undefined): InboundPayload {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw ?? '{}')
  } catch {
    return { text: '', imageKeys: [] }
  }
  if (parsed === null || typeof parsed !== 'object') return { text: '', imageKeys: [] }

  if (msgType === 'image') {
    const key = (parsed as { image_key?: unknown }).image_key
    return { text: '', imageKeys: typeof key === 'string' && key !== '' ? [key] : [] }
  }

  if (msgType === 'audio') {
    const content = parsed as { file_key?: unknown; duration?: unknown }
    if (typeof content.file_key !== 'string' || content.file_key === '') {
      return { text: '', imageKeys: [] }
    }
    return {
      text: '',
      imageKeys: [],
      audio: {
        fileKey: content.file_key,
        ...(typeof content.duration === 'number' && Number.isFinite(content.duration)
          ? { durationMs: content.duration }
          : {}),
        source: 'audio',
      },
    }
  }

  if (msgType === 'file') {
    const content = parsed as { file_key?: unknown; file_name?: unknown }
    if (typeof content.file_key !== 'string' || content.file_key === '') {
      return { text: '', imageKeys: [] }
    }
    const fileName = typeof content.file_name === 'string' ? content.file_name : ''
    if (!isAudioFileName(fileName)) return { text: '', imageKeys: [] }
    return {
      text: '',
      imageKeys: [],
      audio: { fileKey: content.file_key, ...(fileName !== '' ? { fileName } : {}), source: 'file' },
    }
  }

  if (msgType === 'post') {
    // A received post is a bare body ({ title, content }); the send API (and
    // some normalized payloads) wrap it per locale. Accept both shapes.
    const post = parsed as PostBody & { zh_cn?: PostBody; en_us?: PostBody }
    const body = post.zh_cn ?? post.en_us ?? post
    if (body === undefined) return { text: '', imageKeys: [] }
    const lines: string[] = []
    if (typeof body.title === 'string' && body.title !== '') lines.push(body.title)
    const imageKeys: string[] = []
    for (const row of body.content ?? []) {
      let line = ''
      for (const element of row) {
        if (element.tag === 'img') {
          if (typeof element.image_key === 'string' && element.image_key !== '') imageKeys.push(element.image_key)
          continue
        }
        if (typeof element.text === 'string') line += element.text
      }
      if (line !== '') lines.push(line)
    }
    return { text: lines.join('\n'), imageKeys }
  }

  const text = (parsed as { text?: unknown }).text
  return { text: typeof text === 'string' ? text : '', imageKeys: [] }
}
