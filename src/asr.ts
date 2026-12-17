/**
 * DeepSeek ASR for inbound Feishu voice/audio messages.
 *
 * The plugin sends the audio to DeepSeek's standalone Tools ASR endpoint
 * (`POST /v1/tools/asr`), which accepts 16-bit PCM WAV or Ogg Opus, ≤120 s / ≤8 MiB
 * per request, and detects the language itself. A voice note longer than 120 s
 * (or any other audio format) is converted/split to 16 kHz WAV with ffmpeg
 * first. The DeepSeek API key is read from `DEEPSEEK_API_KEY` or the DSH
 * credential store (`refs.DEEPSEEK_API_KEY`); it is never logged.
 *
 * Audio leaves this machine for DeepSeek when this path runs.
 *
 * @module dsh-plugin-im-remote-control/asr
 */
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { isOggOpus } from './audio.ts'

const execFileAsync = promisify(execFile)

/** DeepSeek's standalone ASR endpoint. */
const ENDPOINT = 'https://api.deepseek.com/v1/tools/asr'

/** Per-request limit documented for the ASR endpoint. */
const MAX_REQUEST_BYTES = 8 * 1024 * 1024

/** Longest audio accepted by one DeepSeek ASR request. */
const MAX_DIRECT_MS = 120_000

/** Segment length used when a voice note exceeds the single-request limit. */
const SEGMENT_SECONDS = 110

/** Result of one transcription. */
export interface AsrResult {
  /** Recognized text (may be empty for silence). */
  readonly text: string
  /** Audio duration reported by DeepSeek, in milliseconds. */
  readonly durationMs: number
}

/** Options for {@link transcribeAudioFile}. */
export interface TranscribeOptions {
  /** Duration from the Feishu event; lets short Ogg/WAV skip ffmpeg. */
  readonly durationMs?: number
}

/** One ASR failure with a message safe to show in chat. */
export class AsrError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AsrError'
  }
}

function isWav(bytes: Buffer): boolean {
  return bytes.length >= 12
    && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WAVE'
}

/**
 * Find the DeepSeek API key without logging it.
 * @returns the key, or undefined when neither env nor DSH credentials provide one.
 */
export function readDeepSeekApiKey(): string | undefined {
  const fromEnv = process.env.DEEPSEEK_API_KEY?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  const credentialsPath = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), '.credentials.yaml')
  try {
    const text = readFileSync(credentialsPath, 'utf8')
    const match = /^\s*DEEPSEEK_API_KEY:\s*['"]?([^'"\s]+)['"]?\s*$/mu.exec(text)
    return match?.[1]
  } catch {
    return undefined
  }
}

/**
 * Send one already-prepared audio file to DeepSeek and return its transcript.
 * @param key - DeepSeek API key.
 * @param bytes - audio bytes, Ogg Opus or 16-bit PCM WAV, ≤8 MiB.
 * @param fileName - multipart filename.
 * @param mime - multipart MIME type.
 */
async function requestAsr(key: string, bytes: Buffer, fileName: string, mime: string): Promise<AsrResult> {
  if (bytes.length === 0) throw new AsrError('音频分片为空')
  if (bytes.length > MAX_REQUEST_BYTES) throw new AsrError('音频分片超过 8 MB')
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), fileName)
  let response: Response
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(180_000),
    })
  } catch (error) {
    throw new AsrError(`DeepSeek ASR 请求失败：${String(error)}`)
  }
  const raw = await response.text()
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    body = undefined
  }
  if (!response.ok || typeof (body as { text?: unknown } | undefined)?.text !== 'string') {
    const detail = typeof (body as { error?: { message?: unknown } } | undefined)?.error?.message === 'string'
      ? String((body as { error: { message: string } }).error.message)
      : raw.slice(0, 200)
    throw new AsrError(`DeepSeek ASR 失败（HTTP ${String(response.status)}）：${detail}`)
  }
  const result = body as { text: string; duration_ms?: unknown }
  return {
    text: result.text,
    durationMs: typeof result.duration_ms === 'number' ? result.duration_ms : 0,
  }
}

/**
 * Transcribe one local audio file using DeepSeek ASR.
 * @param filePath - local audio file.
 * @param options - duration hint from the Feishu message.
 * @returns transcript and duration.
 * @throws {@link AsrError} with a user-safe message when unconfigured or failed.
 */
export async function transcribeAudioFile(filePath: string, options: TranscribeOptions = {}): Promise<AsrResult> {
  const key = readDeepSeekApiKey()
  if (key === undefined) {
    throw new AsrError('未配置 DeepSeek ASR：请在环境变量或 $DSH_HOME/.credentials.yaml 中设置 DEEPSEEK_API_KEY')
  }
  let bytes: Buffer
  try {
    bytes = readFileSync(filePath)
  } catch (error) {
    throw new AsrError(`读取音频失败：${String(error)}`)
  }
  if (bytes.length === 0) throw new AsrError('音频为空')

  const direct = bytes.length <= MAX_REQUEST_BYTES
    && options.durationMs !== undefined
    && options.durationMs <= MAX_DIRECT_MS
    && (isOggOpus(bytes) || isWav(bytes))
  if (direct) {
    return await requestAsr(
      key,
      bytes,
      basename(filePath),
      isOggOpus(bytes) ? 'audio/ogg' : 'audio/wav',
    )
  }

  // Keep one conversion path for long voice notes, non-WAV/Ogg uploads and
  // oversized files: 16 kHz mono WAV, split below the 120 s API limit.
  const dir = mkdtempSync(join(tmpdir(), 'imrc-asr-'))
  try {
    try {
      await execFileAsync('ffmpeg', [
        '-y', '-loglevel', 'error', '-i', filePath,
        '-ar', '16000', '-ac', '1',
        '-f', 'segment', '-segment_time', String(SEGMENT_SECONDS),
        '-c:a', 'pcm_s16le', join(dir, 'segment-%03d.wav'),
      ], { timeout: 180_000, maxBuffer: 1024 * 1024 })
    } catch (error) {
      throw new AsrError(`音频转码/切分失败（需要 ffmpeg）：${String(error).slice(0, 200)}`)
    }
    const segments = readdirSync(dir).filter((name) => name.endsWith('.wav')).sort()
    if (segments.length === 0) throw new AsrError('ffmpeg 没有生成音频分片')
    let text = ''
    let durationMs = 0
    for (const name of segments) {
      const segment = readFileSync(join(dir, name))
      const result = await requestAsr(key, segment, name, 'audio/wav')
      text = text === '' ? result.text : `${text}\n${result.text}`
      durationMs += result.durationMs
    }
    return { text, durationMs }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
