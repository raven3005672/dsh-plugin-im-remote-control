/**
 * Outbound audio: upload one local audio file and deliver it to a Feishu chat.
 *
 * Feishu voice messages are a two-step flow: upload with `file_type: "opus"`
 * and send an `audio` message carrying the returned `file_key`. Any other
 * audio file is uploaded as `stream` and sent as a normal `file` message.
 * The app needs the `im:resource` scope for the upload and `im:message` for
 * the send; inbound audio is a separate feature and is not handled here.
 *
 * @module dsh-plugin-im-remote-control/audio
 */
import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'

/** Feishu's upload cap for an IM file. */
export const MAX_AUDIO_BYTES = 30 * 1024 * 1024

/** Extensions the outbound route accepts. */
const AUDIO_EXTENSIONS = new Set([
  '.opus', '.ogg', '.wav', '.mp3', '.m4a', '.aac', '.flac', '.amr', '.aiff', '.aif', '.caf', '.webm',
])

/** Per-chat audio result. */
export interface AudioSendResult {
  /** Feishu message type that was sent. */
  readonly kind: 'audio' | 'file'
  /** Message id returned by Feishu, when present. */
  readonly messageId: string | undefined
  /** Uploaded file key. */
  readonly fileKey: string
  /** Original file name. */
  readonly fileName: string
  /** Size of the uploaded file in bytes. */
  readonly bytes: number
}

/** Minimal structural Feishu surface used by the audio sender. */
export interface FeishuAudioClient {
  readonly im: {
    readonly file: {
      create(request: {
        data: { file_type: 'opus' | 'stream'; file_name: string; file: Buffer }
      }): Promise<unknown>
    }
    readonly message: {
      create(request: {
        params: { receive_id_type: 'chat_id' }
        data: { receive_id: string; msg_type: 'audio' | 'file'; content: string }
      }): Promise<unknown>
    }
  }
}

/** One rejected outbound audio request; `status` is the route's HTTP status. */
export class AudioSendError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'AudioSendError'
  }
}

function messageIdOf(response: unknown): string | undefined {
  const value = response as { data?: { message_id?: string }; message_id?: string } | null | undefined
  return value?.data?.message_id ?? value?.message_id
}

function fileKeyOf(response: unknown): string | undefined {
  const value = response as { data?: { file_key?: string }; file_key?: string } | null | undefined
  return value?.data?.file_key ?? value?.file_key
}

/** Whether an Ogg file carries an Opus stream (not Vorbis). */
export function isOggOpus(bytes: Buffer): boolean {
  return bytes.length >= 4
    && bytes.toString('ascii', 0, 4) === 'OggS'
    && bytes.subarray(0, 128).includes(Buffer.from('OpusHead'))
}

/** Whether a path has an extension the outbound route accepts. */
export function isAudioFileName(fileName: string): boolean {
  return AUDIO_EXTENSIONS.has(extname(fileName).toLowerCase())
}

/**
 * Upload one local audio file and send it to a chat.
 * @param client - tenant-authenticated Feishu client.
 * @param chatId - allowlisted target chat.
 * @param filePath - local audio file.
 * @returns message details; errors carry a 400 (bad input) or 502 (Feishu) status.
 */
export async function sendFeishuAudio(
  client: FeishuAudioClient,
  chatId: string,
  filePath: string,
): Promise<AudioSendResult> {
  if (chatId.trim() === '') throw new AudioSendError('chatId is required', 400)
  let size: number
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) throw new Error('not a regular file')
    size = stat.size
  } catch (error) {
    throw new AudioSendError(`cannot read audio file: ${String(error)}`, 400)
  }
  if (size === 0) throw new AudioSendError('audio file is empty', 400)
  if (size > MAX_AUDIO_BYTES) {
    throw new AudioSendError(`audio file is ${String(size)} bytes; Feishu allows at most ${String(MAX_AUDIO_BYTES)} bytes`, 400)
  }

  const bytes = readFileSync(filePath)
  const opus = isOggOpus(bytes)
  const fileName = basename(filePath)
  const fileType = opus ? 'opus' : 'stream'
  let upload: unknown
  try {
    upload = await client.im.file.create({
      data: { file_type: fileType, file_name: fileName, file: bytes },
    })
  } catch (error) {
    throw new AudioSendError(`Feishu upload failed: ${String(error)}`, 502)
  }
  const fileKey = fileKeyOf(upload)
  if (fileKey === undefined || fileKey === '') {
    throw new AudioSendError('Feishu upload returned no file_key', 502)
  }

  const kind: 'audio' | 'file' = opus ? 'audio' : 'file'
  let sent: unknown
  try {
    sent = await client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: chatId, msg_type: kind, content: JSON.stringify({ file_key: fileKey }) },
    })
  } catch (error) {
    throw new AudioSendError(`Feishu message send failed: ${String(error)}`, 502)
  }
  return { kind, messageId: messageIdOf(sent), fileKey, fileName, bytes: size }
}
