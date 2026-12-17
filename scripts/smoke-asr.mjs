// Keyless ASR smoke: verify the DeepSeek request shape, error mapping, API-key
// resolution and direct short-audio path without sending audio to the network.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { AsrError, readDeepSeekApiKey, transcribeAudioFile } = await import('../lib/asr.js')

const dir = mkdtempSync(join(tmpdir(), 'imrc-asr-smoke-'))
const wavPath = join(dir, 'sample.wav')
const dataSize = 16000
const wav = Buffer.alloc(44 + dataSize)
wav.write('RIFF', 0, 'ascii')
wav.writeUInt32LE(36 + dataSize, 4)
wav.write('WAVE', 8, 'ascii')
wav.write('fmt ', 12, 'ascii')
wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20)
wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(16000, 24)
wav.writeUInt32LE(32000, 28)
wav.writeUInt16LE(2, 32)
wav.writeUInt16LE(16, 34)
wav.write('data', 36, 'ascii')
wav.writeUInt32LE(dataSize, 40)
writeFileSync(wavPath, wav)

const originalFetch = globalThis.fetch
const originalKey = process.env.DEEPSEEK_API_KEY
const originalHome = process.env.DSH_HOME
let requests = 0
try {
  process.env.DEEPSEEK_API_KEY = 'sk-smoke-test'
  globalThis.fetch = async (url, init) => {
    requests += 1
    assert.equal(String(url), 'https://api.deepseek.com/v1/tools/asr')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.headers?.authorization, 'Bearer sk-smoke-test')
    assert.ok(init?.body instanceof FormData)
    const file = init.body.get('file')
    assert.ok(file instanceof Blob)
    assert.equal(file.name, 'sample.wav')
    return new Response(JSON.stringify({ text: '你好世界', duration_ms: 1000 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  const result = await transcribeAudioFile(wavPath, { durationMs: 1000 })
  assert.deepEqual(result, { text: '你好世界', durationMs: 1000 })
  assert.equal(requests, 1, 'short Ogg/WAV with known duration goes directly to DeepSeek')

  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), {
    status: 401, headers: { 'content-type': 'application/json' },
  })
  await assert.rejects(
    transcribeAudioFile(wavPath, { durationMs: 1000 }),
    (error) => error instanceof AsrError && /HTTP 401/u.test(error.message) && /bad key/u.test(error.message),
  )

  delete process.env.DEEPSEEK_API_KEY
  process.env.DSH_HOME = dir
  await assert.rejects(
    transcribeAudioFile(wavPath, { durationMs: 1000 }),
    (error) => error instanceof AsrError && /DEEPSEEK_API_KEY/u.test(error.message),
  )
  process.env.DEEPSEEK_API_KEY = 'sk-another'
  assert.equal(readDeepSeekApiKey(), 'sk-another')
} finally {
  globalThis.fetch = originalFetch
  if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY
  else process.env.DEEPSEEK_API_KEY = originalKey
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  rmSync(dir, { recursive: true, force: true })
}

console.log('smoke-asr ok')
