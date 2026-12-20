// Keyless steer smoke: the plugin must register a steer before prompting,
// preserve every requester when a steer is merged into an in-flight turn, and
// send one turn answer to each distinct chat it came from.
//
// The fake SDK is loaded through Node's module hook so no real Feishu request
// is made. We drive session/event directly instead of opening a WebSocket.
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'

process.env.IMRC_CONFIG_PATH = '/tmp/imrc-smoke-steer-config.json'
process.env.IMRC_TOKEN_PATH = '/tmp/imrc-smoke-steer.token'
process.env.IMRC_LOG_PATH = '/tmp/imrc-smoke-steer.log'
writeFileSync(process.env.IMRC_CONFIG_PATH, '{}')
writeFileSync(process.env.IMRC_LOG_PATH, '')
rmSync(process.env.IMRC_TOKEN_PATH, { force: true })

register('./smoke-steer-loader.mjs', import.meta.url)
const { apply, inject, name } = await import('../lib/index.js')
const fake = await import('./smoke-steer-fake-sdk.mjs')

assert.equal(name, 'im-remote-control')
assert.deepEqual(inject, ['sessionController', 'webServer'])

const routes = new Map()
const listeners = new Map()
const disposers = []
const prompts = []

const ctx = {
  effect: (fn) => {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
  },
  on: (event, listener) => {
    const list = listeners.get(event) ?? []
    list.push(listener)
    listeners.set(event, list)
    return () => {}
  },
  sessionController: {
    prompt: async (request) => {
      prompts.push(request)
      return { accepted: true }
    },
  },
  webServer: {
    register: (route) => {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  },
}

apply(ctx, {
  appId: 'cli_smoke',
  appSecret: 'smoke-secret',
  sessionId: 'session-controller',
  channels: ['feishu'],
  allowedChats: ['oc_a', 'oc_b'],
  allowedOpenIds: [],
  allowedUsers: [],
  ack: false,
  reply: true,
})

const dispatch = routes.get('/im-remote-control/dispatch')
assert.ok(dispatch, 'dispatch route registered')
assert.ok(listeners.has('session/event'), 'session event listener registered')
const token = readFileSync(process.env.IMRC_TOKEN_PATH, 'utf8').trim()

function request(body) {
  const chunks = [Buffer.from(JSON.stringify(body))]
  return {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

async function send(body) {
  const req = request(body)
  const res = {
    status: 0,
    body: '',
    writeHead(status) {
      this.status = status
      return this
    },
    end(body = '') {
      this.body = body
      return this
    },
  }
  await dispatch.handler(req, res)
  return { status: res.status, json: res.body === '' ? {} : JSON.parse(res.body) }
}

function emit(sessionId, event) {
  for (const listener of listeners.get('session/event') ?? []) listener({ id: sessionId }, event)
}

function startTurn(sessionId) {
  emit(sessionId, { type: 'turn/start' })
}

function claim(sessionId, requestId) {
  emit(sessionId, { type: 'user/message', data: { source: { rpcId: requestId } } })
}

function answer(sessionId, text) {
  emit(sessionId, {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text }] } },
  })
}

function endTurn(sessionId) {
  emit(sessionId, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const texts = () => fake.sent.map((entry) => entry.text)

// --- invalid modes and steer-with-image requests are refused before prompt ---
let result = await send({ chatId: 'oc_a', sessionId: 'session-bad-mode', text: 'x', mode: 'bogus' })
assert.equal(result.status, 400)
assert.match(result.json.error, /mode must be/u)
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')
result = await send({
  chatId: 'oc_a', sessionId: 'session-bad-image', text: 'x', mode: 'steer',
  images: [{ data: pngSignature }],
})
assert.equal(result.status, 400)
assert.match(result.json.error, /steer supports text only/u)
assert.equal(prompts.length, 0, 'rejected dispatch shapes must not prompt')

// --- a steer that starts its own turn gets a bound reply ---------------------
result = await send({
  chatId: 'oc_a', sessionId: 'session-idle', text: 'steer idle', mode: 'steer',
  label: 'LIdle', messageId: 'om_steer_idle',
})
assert.equal(result.status, 202)
const idle = prompts.at(-1)
assert.equal(idle.mode, 'steer')
startTurn('session-idle')
claim('session-idle', idle.requestId)
answer('session-idle', 'idle answer')
endTurn('session-idle')
await flush()
assert.deepEqual(fake.sent, [
  { method: 'reply', messageId: 'om_steer_idle', text: '【LIdle】\nidle answer' },
])

// --- an accepted steer can join a turn that had no plugin binding before -----
fake.sent.length = 0
startTurn('session-external-turn')
claim('session-external-turn', 'external-prompt-id')
answer('session-external-turn', 'earlier work')
const midTurn = await send({
  chatId: 'oc_a', sessionId: 'session-external-turn', text: 'steer into external turn', mode: 'steer',
  label: 'LMid', messageId: 'om_mid_turn',
})
assert.equal(midTurn.status, 202)
claim('session-external-turn', prompts.at(-1).requestId)
answer('session-external-turn', 'mid-turn answer')
endTurn('session-external-turn')
await flush()
assert.deepEqual(fake.sent, [
  { method: 'reply', messageId: 'om_mid_turn', text: '【LMid】\nmid-turn answer' },
])

// --- a steer merged into a turn keeps both chats; same-chat request dedupes ---
fake.sent.length = 0
const queued = await send({
  chatId: 'oc_a', sessionId: 'session-merge', text: 'queued task', mode: 'queue',
  label: 'QA', messageId: 'om_queued',
})
assert.equal(queued.status, 202)
assert.equal(prompts.at(-1).mode, 'queue')
startTurn('session-merge')
claim('session-merge', prompts.at(-1).requestId)
answer('session-merge', 'intermediate')

const steerB = await send({
  chatId: 'oc_b', sessionId: 'session-merge', text: 'steer B', mode: 'steer',
  label: 'QB', messageId: 'om_steer_b',
})
assert.equal(steerB.status, 202)
claim('session-merge', prompts.at(-1).requestId)

const steerC = await send({
  chatId: 'oc_a', sessionId: 'session-merge', text: 'steer C', mode: 'steer',
  label: 'QC', messageId: 'om_steer_c',
})
assert.equal(steerC.status, 202)
claim('session-merge', prompts.at(-1).requestId)

answer('session-merge', 'merged answer')
endTurn('session-merge')
await flush()
assert.equal(fake.sent.length, 2, 'one reply per distinct chat, not one per request')
assert.ok(texts().includes('【QA】\nmerged answer'), 'original chat keeps its label and target')
assert.ok(texts().includes('【QB】\nmerged answer'), 'the other chat receives its own answer')
assert.ok(fake.sent.some((entry) => entry.method === 'reply' && entry.messageId === 'om_queued'))
assert.ok(fake.sent.some((entry) => entry.method === 'reply' && entry.messageId === 'om_steer_b'))
assert.ok(!fake.sent.some((entry) => entry.messageId === 'om_steer_c'), 'same-chat steer does not produce a duplicate reply')

// --- a steer not claimed by the current turn runs and replies in its next turn ---
fake.sent.length = 0
const first = await send({
  chatId: 'oc_a', sessionId: 'session-fallback', text: 'first', mode: 'queue',
  label: 'QF', messageId: 'om_first',
})
assert.equal(first.status, 202)
startTurn('session-fallback')
claim('session-fallback', prompts.at(-1).requestId)
const late = await send({
  chatId: 'oc_b', sessionId: 'session-fallback', text: 'late steer', mode: 'steer',
  label: 'QL', messageId: 'om_late',
})
assert.equal(late.status, 202)
answer('session-fallback', 'first answer')
endTurn('session-fallback')
await flush()
assert.equal(fake.sent.length, 1)
assert.equal(fake.sent[0].messageId, 'om_first')

startTurn('session-fallback')
claim('session-fallback', prompts.at(-1).requestId)
answer('session-fallback', 'late answer')
endTurn('session-fallback')
await flush()
assert.equal(fake.sent.length, 2)
assert.equal(fake.sent[1].messageId, 'om_late')
assert.equal(fake.sent[1].text, '【QL】\nlate answer')

// --- an unregistered external prompt remains desktop-only -------------------
fake.sent.length = 0
startTurn('session-external')
claim('session-external', 'external-request-id')
answer('session-external', 'external answer')
endTurn('session-external')
await flush()
assert.equal(fake.sent.length, 0, 'only plugin-admitted requests may create a Feishu reply binding')

for (const dispose of disposers) {
  try {
    dispose()
  } catch {
    // Best-effort cleanup; the fake SDK has no open connection.
  }
}

console.log('smoke-steer ok')
