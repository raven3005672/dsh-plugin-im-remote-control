// Keyless web-auth smoke: the cookie the scripts mint must match the Host's
// v1 browser-session format (name by authority, HMAC over the payload, 29-day
// bounded lifetime), and a missing or malformed credential store must fail
// with a readable error instead of sending a request that will be 401.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { credentialsPath, mintWebCookie, readBrowserSessionSecret, webCookieName, WEB_COOKIE_MAX_AGE_DAYS } =
  await import('../lib/web-auth.js')

const dir = mkdtempSync(join(tmpdir(), 'imrc-webauth-'))
const file = join(dir, '.credentials.yaml')
const secretBytes = Buffer.alloc(32, 7)
const secretBase64Url = secretBytes.toString('base64url')

const yaml = (secret, extra = '') => `version: 1
refs:
  DEEPSEEK_API_KEY: sk-test
records:
  client-connection/browser-session:
    kind: grant
    payload:
      version: 1
      secret: ${secret}
${extra}  other-record:
    kind: grant
    payload:
      version: 1
      secret: ${Buffer.alloc(32, 9).toString('base64url')}
`

// --- reads the secret from the record, not the first secret in the file -----
writeFileSync(file, yaml(secretBase64Url))
assert.deepEqual(readBrowserSessionSecret(file), secretBytes)

// --- malformed or missing stores fail with a clear message -------------------
assert.throws(() => readBrowserSessionSecret(join(dir, 'missing.yaml')), /cannot read/u)
writeFileSync(file, 'version: 1\nrecords:\n  other-record:\n    secret: ' + secretBase64Url + '\n')
assert.throws(() => readBrowserSessionSecret(file), /browser-session record not found/u)
writeFileSync(file, yaml(Buffer.alloc(8, 1).toString('base64url')))
assert.throws(() => readBrowserSessionSecret(file), /secret .* is invalid/u)
writeFileSync(file, yaml('not-base64url!'))
assert.throws(() => readBrowserSessionSecret(file), /secret .* is invalid/u)

// --- the default path follows DSH_HOME --------------------------------------
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = dir
assert.equal(credentialsPath(), join(dir, '.credentials.yaml'))
if (previousHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = previousHome

// --- cookie format: authority-bound name, v1 payload, HMAC signature --------
const authority = '127.0.0.1:59433'
const now = 1_700_000_000_000
const cookie = mintWebCookie(authority, secretBytes, now)
const equal = cookie.indexOf('=')
const name = cookie.slice(0, equal)
const value = cookie.slice(equal + 1)
assert.equal(name, webCookieName(authority))
assert.match(name, /^dsh-auth-[A-Za-z0-9_-]+$/u)
const [version, body, signature] = value.split('.')
assert.equal(version, 'v1')
assert.equal(signature, createHmac('sha256', secretBytes).update(body).digest('base64url'))
const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
assert.deepEqual(payload, {
  version: 1,
  authority,
  issuedAt: now,
  expiresAt: now + WEB_COOKIE_MAX_AGE_DAYS * 24 * 60 * 60 * 1_000,
})
assert.notEqual(mintWebCookie('127.0.0.1:59434', secretBytes, now), cookie, 'the cookie is bound to one authority')

rmSync(dir, { recursive: true, force: true })
console.log('smoke-web-auth ok')
