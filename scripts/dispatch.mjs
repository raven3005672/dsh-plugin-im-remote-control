// Hand one task to another Session and return immediately.
//
//   node scripts/dispatch.mjs <chat_id> <session_id> "<text>" [label] [message_id] [--steer] [--image <path> ...]
//
// The plugin owns the reply binding, so the executor's turn result is sent to
// that chat automatically. Callers must NOT wait for it. Each `--image` is read,
// sniffed, and sent as an image part; the target model must accept images.
// `--steer` injects the text into the current step when possible; it is
// text-only and still goes through the plugin so the turn result has a reply
// binding. Without it, the message is queued as its own next turn.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { discoverHost } from '../lib/platform.mjs'
import { MAX_IMAGE_BYTES, sniffImageMediaType } from '../lib/images.js'
import { mintWebCookie, readBrowserSessionSecret } from '../lib/web-auth.js'

const TOKEN_PATH = process.env.IMRC_TOKEN_PATH
  ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'im-remote-control.token')

const argv = process.argv.slice(2)
const imagePaths = []
const positional = []
let steer = false
for (let index = 0; index < argv.length; index += 1) {
  if (argv[index] === '--image') {
    const path = argv[index + 1]
    if (!path) {
      console.error('--image needs a file path')
      process.exit(1)
    }
    index += 1
    imagePaths.push(path)
  } else if (argv[index] === '--steer') {
    steer = true
  } else {
    positional.push(argv[index])
  }
}
const [chatId, sessionId, text, label, messageId] = positional
if (!chatId || !sessionId || !text) {
  console.error('usage: node scripts/dispatch.mjs <chat_id> <session_id> "<text>" [label] [message_id] [--steer] [--image <path> ...]')
  process.exit(1)
}
if (steer && imagePaths.length > 0) {
  console.error('--steer supports text only (remove --image)')
  process.exit(1)
}
const images = imagePaths.map((path) => {
  let bytes
  try {
    bytes = readFileSync(path)
  } catch (error) {
    console.error(`cannot read image ${path}: ${String(error)}`)
    process.exit(1)
  }
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
    console.error(`image ${path} is empty or exceeds ${MAX_IMAGE_BYTES} bytes`)
    process.exit(1)
  }
  const mediaType = sniffImageMediaType(bytes)
  if (mediaType === undefined) {
    console.error(`image ${path} is not PNG/JPEG/GIF/WebP`)
    process.exit(1)
  }
  return { mediaType, data: bytes.toString('base64'), name: basename(path) }
})
if (!existsSync(TOKEN_PATH)) {
  console.error(`missing ${TOKEN_PATH} — restart DSH so the plugin writes its route token`)
  process.exit(1)
}
const token = readFileSync(TOKEN_PATH, 'utf8').trim()
if (token === '') {
  console.error(`empty ${TOKEN_PATH} — restart DSH so the plugin rotates its route token`)
  process.exit(1)
}
const base = discoverHost()
if (base === undefined) {
  console.error('DSH host is not running')
  process.exit(1)
}
// The Host authenticates every HTTP route with its browser-session cookie; the
// plugin route then checks the Bearer token. Mint the cookie for the authority
// discovered now, so a new port after a restart needs no stale cookie file.
let cookie
try {
  cookie = mintWebCookie(new URL(base).host, readBrowserSessionSecret())
} catch (error) {
  console.error(`cannot mint the DSH web cookie: ${String(error)}`)
  process.exit(1)
}
const response = await fetch(`${base}/im-remote-control/dispatch`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    cookie,
  },
  body: JSON.stringify({
    chatId, sessionId, text, mode: steer ? 'steer' : 'queue',
    ...(label ? { label } : {}), ...(messageId ? { messageId } : {}), ...(images.length > 0 ? { images } : {}),
  }),
})
const responseText = await response.text()
if (response.status === 401) {
  console.error('still 401: the browser cookie or bearer token was rejected; is this the current DSH host and token?')
}
console.log(response.status, responseText)
process.exit(response.status === 202 ? 0 : 1)
