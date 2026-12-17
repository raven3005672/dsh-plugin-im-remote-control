// Send one local audio file to an allowlisted Feishu chat through the running
// plugin's local send-audio route.
//
//   node scripts/send-audio.mjs <chat_id> <audio_path>
//
// Opus files are delivered as native voice messages; other audio files (wav,
// mp3, m4a, ...) are uploaded as file messages. The plugin must be reloaded so
// that /im-remote-control/send-audio is registered. The script reads the route
// token and mints the Host Web cookie like dispatch.mjs does.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { discoverHost } from '../lib/platform.mjs'
import { mintWebCookie, readBrowserSessionSecret } from '../lib/web-auth.js'

const TOKEN_PATH = process.env.IMRC_TOKEN_PATH
  ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'im-remote-control.token')

const [chatId, audioArg] = process.argv.slice(2)
if (!chatId || !audioArg) {
  console.error('usage: node scripts/send-audio.mjs <chat_id> <audio_path>')
  process.exit(2)
}
const audioPath = resolve(audioArg)
if (!existsSync(audioPath)) {
  console.error(`audio file not found: ${audioPath}`)
  process.exit(2)
}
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
let cookie
try {
  cookie = mintWebCookie(new URL(base).host, readBrowserSessionSecret())
} catch (error) {
  console.error(`cannot mint the DSH web cookie: ${String(error)}`)
  process.exit(1)
}
const response = await fetch(`${base}/im-remote-control/send-audio`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    cookie,
  },
  body: JSON.stringify({ chatId, path: audioPath }),
})
const responseText = await response.text()
if (response.status === 404) {
  console.error('send-audio route not found — restart DSH to load the updated plugin')
}
console.log(response.status, responseText)
process.exit(response.status === 200 ? 0 : 1)
