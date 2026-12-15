/**
 * DSH web-authentication helpers for scripts that call the local HTTP routes.
 *
 * The desktop host authenticates every HTTP request with its browser-session
 * cookie (authority-bound HMAC); a cookie is derived from the 32-byte secret
 * stored in `$DSH_HOME/.credentials.yaml`. Plugin routes still check their own
 * credentials on top of that (the dispatch route wants the Bearer token).
 *
 * A cookie is minted per call for the current host authority, so a port change
 * after a restart needs no stale cookie file.
 *
 * @module dsh-plugin-im-remote-control/web-auth
 */
import { createHash, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const AUTH_RECORD = 'client-connection/browser-session'
const SECRET_BYTES = 32
const DAY_MILLISECONDS = 24 * 60 * 60 * 1_000

/** Lifetime of a locally minted cookie. Cookies are minted per request, so one
 * day covers the immediate call while staying under any legal Host setting
 * (`cookieMaxAgeDays` defaults to 30 and accepts values down to 1). */
export const WEB_COOKIE_MAX_AGE_DAYS = 1

/** @returns the credential store path for the current DSH home. */
export function credentialsPath(): string {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), '.credentials.yaml')
}

function encodeBase64Url(value: Uint8Array): string {
  return Buffer.from(value).toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

function decodeBase64Url(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]*$/u.test(value) || value.length % 4 === 1) return undefined
  const padding = '='.repeat((4 - (value.length % 4)) % 4)
  const decoded = Buffer.from(value.replaceAll('-', '+').replaceAll('_', '/') + padding, 'base64')
  return encodeBase64Url(decoded) === value ? decoded : undefined
}

/**
 * Read the browser-session signing secret from the credential store.
 * @param path - YAML credential store; defaults to `$DSH_HOME/.credentials.yaml`.
 * @returns the 32-byte secret.
 * @throws when the file, record or secret is missing or malformed.
 */
export function readBrowserSessionSecret(path = credentialsPath()): Buffer {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error(`cannot read ${path}: ${String(error)}`)
  }
  const lines = text.split(/\r?\n/u)
  const keyIndex = lines.findIndex((line) => /^\s*client-connection\/browser-session:\s*$/u.test(line))
  const keyLine = keyIndex === -1 ? undefined : lines[keyIndex]
  if (keyLine === undefined) throw new Error(`${AUTH_RECORD} record not found in ${path}`)
  const keyIndent = (keyLine.match(/^\s*/u)?.[0] ?? '').length
  for (let index = keyIndex + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    const indent = (line.match(/^\s*/u)?.[0] ?? '').length
    if (indent <= keyIndent) break
    const match = /^\s*secret:\s*(\S+)\s*$/u.exec(line)
    if (match === null) continue
    const secret = decodeBase64Url(match[1] ?? '')
    if (secret === undefined || secret.byteLength !== SECRET_BYTES) {
      throw new Error(`${AUTH_RECORD} secret in ${path} is invalid (expected 32 base64url bytes)`)
    }
    return secret
  }
  throw new Error(`${AUTH_RECORD} secret not found in ${path}`)
}

/**
 * The Host's cookie name for one authority.
 * @param authority - `host:port` of the request's Host header.
 */
export function webCookieName(authority: string): string {
  return `dsh-auth-${encodeBase64Url(createHash('sha256').update(authority).digest())}`
}

/**
 * Mint the v1 browser-session cookie for one authority.
 * @param authority - `host:port` the Host request will carry.
 * @param secret - the browser-session signing secret.
 * @param now - clock override for tests.
 * @returns a `name=value` pair suitable for a `Cookie` request header.
 */
export function mintWebCookie(authority: string, secret: Buffer, now = Date.now()): string {
  if (secret.byteLength !== SECRET_BYTES) throw new Error('browser-session secret must be 32 bytes')
  const payload = {
    version: 1,
    authority,
    issuedAt: now,
    expiresAt: now + WEB_COOKIE_MAX_AGE_DAYS * DAY_MILLISECONDS,
  }
  const body = encodeBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const signature = encodeBase64Url(createHmac('sha256', secret).update(body).digest())
  return `${webCookieName(authority)}=v1.${body}.${signature}`
}
