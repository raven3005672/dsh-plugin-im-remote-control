// Keyless smoke for outbound audio: Opus files must upload as `opus` and send
// an `audio` message; other audio is uploaded as `stream` and sent as a file;
// bad input and Feishu failures must surface as typed errors, never a partial
// message. The fake client mirrors the real Lark SDK shapes.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { AudioSendError, isAudioFileName, isOggOpus, MAX_AUDIO_BYTES, sendFeishuAudio } = await import('../lib/audio.js')

const dir = mkdtempSync(join(tmpdir(), 'imrc-audio-'))
const opusPath = join(dir, 'voice.opus')
const wavPath = join(dir, 'voice.wav')
const emptyPath = join(dir, 'empty.opus')
const hugePath = join(dir, 'huge.opus')
const opusBytes = Buffer.concat([Buffer.from('OggS'), Buffer.from('OpusHead'), Buffer.alloc(64, 1)])
writeFileSync(opusPath, opusBytes)
writeFileSync(wavPath, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(32, 2)]))
writeFileSync(emptyPath, '')
writeFileSync(hugePath, '')
truncateSync(hugePath, MAX_AUDIO_BYTES + 1)
writeFileSync(join(dir, 'notes.txt'), 'not audio')

assert.equal(isOggOpus(opusBytes), true)
assert.equal(isOggOpus(Buffer.from('not ogg')), false)
assert.equal(isAudioFileName('a.OPUS'), true)
assert.equal(isAudioFileName('a.wav'), true)
assert.equal(isAudioFileName('a.txt'), false)

function fakeClient({ keyShape = 'top', uploadError = false, sendError = false } = {}) {
  const uploads = []
  const messages = []
  return {
    uploads,
    messages,
    im: {
      file: {
        async create(request) {
          if (uploadError) throw new Error('upload refused')
          uploads.push(request)
          return keyShape === 'top' ? { file_key: 'fk_test' } : { data: { file_key: 'fk_test' } }
        },
      },
      message: {
        async create(request) {
          if (sendError) throw new Error('send refused')
          messages.push(request)
          return { data: { message_id: 'om_test' } }
        },
      },
    },
  }
}

// --- Opus → native audio message -------------------------------------------
{
  const client = fakeClient()
  const result = await sendFeishuAudio(client, 'oc_allowed', opusPath)
  assert.equal(result.kind, 'audio')
  assert.equal(result.messageId, 'om_test')
  assert.equal(result.fileKey, 'fk_test')
  assert.equal(result.fileName, 'voice.opus')
  assert.equal(result.bytes, opusBytes.length)
  assert.equal(client.uploads.length, 1)
  assert.equal(client.uploads[0].data.file_type, 'opus')
  assert.equal(client.uploads[0].data.file_name, 'voice.opus')
  assert.deepEqual(client.uploads[0].data.file, opusBytes)
  assert.equal(client.messages.length, 1)
  assert.equal(client.messages[0].params.receive_id_type, 'chat_id')
  assert.equal(client.messages[0].data.receive_id, 'oc_allowed')
  assert.equal(client.messages[0].data.msg_type, 'audio')
  assert.deepEqual(JSON.parse(client.messages[0].data.content), { file_key: 'fk_test' })
}

// --- the SDK-wrapped file_key shape also works ------------------------------
{
  const client = fakeClient({ keyShape: 'data' })
  const result = await sendFeishuAudio(client, 'oc_allowed', opusPath)
  assert.equal(result.fileKey, 'fk_test')
}

// --- non-Opus audio → file message, not native audio -----------------------
{
  const client = fakeClient()
  const result = await sendFeishuAudio(client, 'oc_allowed', wavPath)
  assert.equal(result.kind, 'file')
  assert.equal(client.uploads[0].data.file_type, 'stream')
  assert.equal(client.uploads[0].data.file_name, 'voice.wav')
  assert.equal(client.messages[0].data.msg_type, 'file')
}

// --- bad inputs: 400, no upload --------------------------------------------
for (const [path, pattern] of [
  [join(dir, 'missing.opus'), /cannot read audio file/u],
  [emptyPath, /empty/u],
  [hugePath, /at most/u],
]) {
  const client = fakeClient()
  await assert.rejects(
    sendFeishuAudio(client, 'oc_allowed', path),
    (error) => error instanceof AudioSendError && error.status === 400 && pattern.test(error.message),
  )
  assert.equal(client.uploads.length, 0)
}

// --- Feishu failures: 502, no message sent after upload failure -------------
{
  const client = fakeClient({ uploadError: true })
  await assert.rejects(
    sendFeishuAudio(client, 'oc_allowed', opusPath),
    (error) => error instanceof AudioSendError && error.status === 502 && /upload failed/u.test(error.message),
  )
  assert.equal(client.messages.length, 0)
}
{
  const client = fakeClient({ sendError: true })
  await assert.rejects(
    sendFeishuAudio(client, 'oc_allowed', opusPath),
    (error) => error instanceof AudioSendError && error.status === 502 && /message send failed/u.test(error.message),
  )
  assert.equal(client.uploads.length, 1)
  assert.equal(client.messages.length, 0)
}

rmSync(dir, { recursive: true, force: true })
console.log('smoke-audio ok')
