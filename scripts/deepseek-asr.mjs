// Minimal DeepSeek speech-to-text probe, not wired into the plugin.
//
//   DEEPSEEK_API_KEY=sk-... node scripts/deepseek-asr.mjs <audio.wav|audio.ogg>
//
// Endpoint: POST https://api.deepseek.com/v1/tools/asr
// Auth:     Authorization: Bearer <DEEPSEEK_API_KEY>
// Input:    multipart/form-data field `file`; 16-bit PCM WAV (8 kHz–48 kHz) or
//           Ogg Opus; max 120 s and 8 MiB. Language is detected automatically;
//           the API has no model or language parameter.
// Output:   the transcript on stdout; status and timing on stderr.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'

const ENDPOINT = 'https://api.deepseek.com/v1/tools/asr'
const MAX_BYTES = 8 * 1024 * 1024

const audioPath = process.argv[2]
if (!audioPath) {
  console.error('usage: DEEPSEEK_API_KEY=sk-... node scripts/deepseek-asr.mjs <audio.wav|audio.ogg>')
  process.exit(2)
}
const key = process.env.DEEPSEEK_API_KEY?.trim()
if (!key) {
  console.error('missing DEEPSEEK_API_KEY')
  process.exit(2)
}
if (!existsSync(audioPath)) {
  console.error(`audio file not found: ${audioPath}`)
  process.exit(2)
}
const stat = statSync(audioPath)
if (!stat.isFile()) {
  console.error(`not a file: ${audioPath}`)
  process.exit(2)
}
if (stat.size === 0) {
  console.error('audio file is empty')
  process.exit(2)
}
if (stat.size > MAX_BYTES) {
  console.error(`audio is ${String(stat.size)} bytes; the API limit is ${String(MAX_BYTES)} bytes`)
  process.exit(2)
}

const bytes = readFileSync(audioPath)
const format = detectFormat(bytes)
if (format === undefined) {
  console.error('unsupported audio: DeepSeek accepts 16-bit PCM WAV or Ogg Opus')
  process.exit(2)
}

const form = new FormData()
form.append('file', new Blob([bytes], { type: format.mime }), basename(audioPath))
const started = Date.now()
const response = await fetch(ENDPOINT, {
  method: 'POST',
  headers: { authorization: `Bearer ${key}` },
  body: form,
})
const raw = await response.text()
const elapsedMs = Date.now() - started
let body
try {
  body = JSON.parse(raw)
} catch {
  body = undefined
}
if (!response.ok || typeof body?.text !== 'string') {
  console.error(`DeepSeek ASR failed: HTTP ${String(response.status)} ${raw.slice(0, 500)}`)
  process.exit(1)
}
process.stdout.write(`${body.text}\n`)
console.error(
  `ok: ${String(elapsedMs)} ms round-trip; audio ${String(body.duration_ms ?? '?')} ms; `
  + `${format.label}; ${String(bytes.length)} bytes; request ${String(body.request_id ?? '?')}`,
)

/**
 * Identify the two containers the API accepts by their magic bytes.
 * @param data - audio file bytes.
 * @returns MIME type and label, or undefined for other formats.
 */
function detectFormat(data) {
  if (data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WAVE') {
    return { mime: 'audio/wav', label: 'WAV' }
  }
  if (data.length >= 4 && data.toString('ascii', 0, 4) === 'OggS') {
    // DeepSeek only takes Ogg Opus. The OpusHead packet identifies it; without
    // this check a Vorbis file would be uploaded only to be rejected by the API.
    if (data.subarray(0, 128).includes(Buffer.from('OpusHead'))) {
      return { mime: 'audio/ogg', label: 'Ogg Opus' }
    }
    return undefined
  }
  return undefined
}
