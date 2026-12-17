// Keyless smoke for outbound chunking: chunkText must reproduce every
// character (including surrogate pairs and JSON-heavy text) while honoring
// Feishu-safe budgets, and sendFeishuText must post every chunk in order
// through either the create or reply API.
import assert from 'node:assert/strict'

const { chunkText, MAX_CHUNK_CONTENT_BYTES, MAX_CHUNK_CHARS } = await import('../lib/chunks.js')
const { sendFeishuText } = await import('../lib/send.js')

const bytesOf = (text) => Buffer.byteLength(JSON.stringify({ text }), 'utf8')

function assertLossless(text, chunks, maxChars = MAX_CHUNK_CHARS, maxBytes = MAX_CHUNK_CONTENT_BYTES) {
  assert.equal(chunks.join(''), text, 'concatenating chunks must reproduce the input')
  for (const chunk of chunks) {
    assert.ok(chunk.length > 0, 'no empty chunk')
    assert.ok(chunk.length <= maxChars, `chunk exceeds ${String(maxChars)} chars`)
    assert.ok(bytesOf(chunk) <= maxBytes, `chunk exceeds ${String(maxBytes)} JSON bytes`)
  }
  // No split between a high and a low surrogate: every chunk must be a
  // well-formed slice at its boundaries.
  for (let index = 0; index < chunks.length - 1; index += 1) {
    const left = chunks[index]
    const right = chunks[index + 1]
    assert.ok(!/[\uD800-\uDBFF]$/u.test(left), 'chunk ends with a lone high surrogate')
    assert.ok(!/^[\uDC00-\uDFFF]/u.test(right), 'chunk starts with a lone low surrogate')
  }
}

// --- empty, short, and exact-fit inputs -------------------------------------
assert.deepEqual(chunkText(''), [])
assert.deepEqual(chunkText('hello'), ['hello'])
const exact = 'a'.repeat(MAX_CHUNK_CHARS)
assert.deepEqual(chunkText(exact), [exact])

// --- long ASCII text is chunked by the character budget ---------------------
{
  const text = 'a'.repeat(MAX_CHUNK_CHARS + 1234)
  const chunks = chunkText(text)
  assert.deepEqual(chunks.map((chunk) => chunk.length), [MAX_CHUNK_CHARS, 1234])
  assertLossless(text, chunks)
}

// --- natural boundaries: paragraph, line, sentence, whitespace --------------
{
  const paragraph = `${'x'.repeat(7990)}\n\n${'y'.repeat(100)}`
  const chunks = chunkText(paragraph)
  assert.equal(chunks[0], `${'x'.repeat(7990)}\n\n`)
  assert.equal(chunks.length, 2)
  assertLossless(paragraph, chunks)

  const sentence = `${'甲'.repeat(7990)}。${'乙'.repeat(100)}`
  const sentenceChunks = chunkText(sentence)
  assert.equal(sentenceChunks[0], `${'甲'.repeat(7990)}。`)
  assertLossless(sentence, sentenceChunks)

  const space = `${'word '.repeat(1600)}${'z'.repeat(100)}`
  const spaceChunks = chunkText(space)
  assert.ok(spaceChunks[0].endsWith(' '), 'prefers a whitespace boundary')
  assertLossless(space, spaceChunks)
}

// --- no boundary: hard cuts, never losing or corrupting characters ----------
{
  const text = 'q'.repeat(MAX_CHUNK_CHARS * 2 + 7)
  const chunks = chunkText(text)
  assert.deepEqual(chunks.map((chunk) => chunk.length), [MAX_CHUNK_CHARS, MAX_CHUNK_CHARS, 7])
  assertLossless(text, chunks)

  const emoji = `${'a'.repeat(7999)}😀${'b'.repeat(100)}`
  const emojiChunks = chunkText(emoji)
  assert.equal(emojiChunks[0].length, 7999, 'moves back to avoid splitting the surrogate pair')
  assert.ok(emojiChunks[1].startsWith('😀'))
  assertLossless(emoji, emojiChunks)

  const noBoundary = `😀`.repeat(5000)
  assertLossless(noBoundary, chunkText(noBoundary))
}

// --- JSON-heavy content stays inside the byte budget ------------------------
{
  const text = '\u0000'.repeat(1000)
  const chunks = chunkText(text, { maxChars: 10_000, maxContentBytes: 100 })
  assertLossless(text, chunks, 10_000, 100)

  const quoted = '"\\\n'.repeat(2000)
  assertLossless(quoted, chunkText(quoted))

  assertLossless('abc'.repeat(100), chunkText('abc'.repeat(100), { maxChars: 7 }))
  assert.throws(() => chunkText('x', { maxChars: 0 }), /maxChars/u)
  assert.throws(() => chunkText('x', { maxContentBytes: 5 }), /maxContentBytes/u)
}

// --- sendFeishuText: ordered creates, exact content, every message id -------
function makeClient() {
  const calls = []
  return {
    calls,
    im: {
      message: {
        async create(request) {
          calls.push({ kind: 'create', request })
          return { data: { message_id: `m${String(calls.length)}` } }
        },
        async reply(request) {
          calls.push({ kind: 'reply', request })
          return { data: { message_id: `m${String(calls.length)}` } }
        },
      },
    },
  }
}

const longReply = Array.from({ length: 6 }, (_, index) => `${String(index)} 段落 ${'内容'.repeat(1500)}`).join('\n\n')
assert.ok(longReply.length > MAX_CHUNK_CHARS * 2)

{
  const client = makeClient()
  const events = []
  const ids = await sendFeishuText(client, 'oc_test', longReply, { onSent: (event) => events.push(event) })
  const textCalls = client.calls.filter((call) => call.kind === 'create')
  assert.ok(textCalls.length >= 3, 'long replies use several messages')
  assert.equal(client.calls.length, textCalls.length)
  assert.equal(ids.length, textCalls.length)
  assert.deepEqual(ids, textCalls.map((_, index) => `m${String(index + 1)}`))
  const delivered = textCalls.map(({ request }) => JSON.parse(request.data.content).text).join('')
  assert.equal(delivered, longReply, 'Feishu receives the complete reply in order')
  assert.deepEqual(events.map((event) => event.index), textCalls.map((_, index) => index))
  assert.ok(events.every((event) => event.count === textCalls.length))
  assert.ok(events.every((event) => event.chars <= MAX_CHUNK_CHARS))
}

{
  const client = makeClient()
  const ids = await sendFeishuText(client, 'oc_test', longReply, { replyToMessageId: 'om_user' })
  assert.ok(client.calls.length >= 3)
  assert.ok(client.calls.every((call) => call.kind === 'reply'))
  assert.ok(client.calls.every((call) => call.request.path.message_id === 'om_user'))
  assert.equal(ids.length, client.calls.length)
  const delivered = client.calls.map(({ request }) => JSON.parse(request.data.content).text).join('')
  assert.equal(delivered, longReply)
}

{
  const client = makeClient()
  const ids = await sendFeishuText(client, 'oc_test', 'short')
  assert.equal(ids.length, 1)
  assert.equal(client.calls.length, 1)
  assert.equal(client.calls[0].kind, 'create')
  assert.equal(JSON.parse(client.calls[0].request.data.content).text, 'short')
}

{
  const client = makeClient()
  assert.deepEqual(await sendFeishuText(client, 'oc_test', ''), [])
  assert.equal(client.calls.length, 0, 'an empty reply sends nothing')
}

console.log('smoke-chunks ok')
