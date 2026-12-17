/**
 * Safe chunking for outbound Feishu text messages.
 *
 * Feishu accepts a text-message request body up to 150 KB. The plugin used to
 * cut a reply at 3500 characters with an explicit "已截断" suffix. Chunking
 * keeps the entire reply: each chunk stays under a conservative character
 * budget and serialized-content byte budget, and concatenating all chunks
 * reproduces the input exactly (no trimming, no inserted markers, no dropped
 * surrogate pairs). Splits prefer paragraph, line, sentence and whitespace
 * boundaries; when no boundary fits, a code-point-safe hard cut is used.
 *
 * @module dsh-plugin-im-remote-control/chunks
 */

/** Maximum UTF-16 code units per chunk. */
export const MAX_CHUNK_CHARS = 8000

/**
 * Maximum UTF-8 bytes of one `{"text": ...}` content JSON. Kept far below the
 * 150 KB request-body limit because the outer request JSON escapes this string
 * a second time; 8000 characters is also bounded by this budget even when every
 * character needs a JSON escape.
 */
export const MAX_CHUNK_CONTENT_BYTES = 64 * 1024

/** Per-call overrides, primarily for tests. */
export interface ChunkOptions {
  readonly maxChars?: number
  readonly maxContentBytes?: number
}

const BOUNDARY_TOKENS = ['\n\n', '\n', '。', '！', '？', '；', '，', '、', ' ', '\t'] as const

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff
}

function contentBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify({ text }), 'utf8')
}

/**
 * Last preferred split point strictly inside `text[start, end)`.
 * @returns absolute end offset of the chunk, or `start` when none exists.
 */
function findBoundary(text: string, start: number, end: number): number {
  const window = text.slice(start, end)
  let best = 0
  for (const token of BOUNDARY_TOKENS) {
    const at = window.lastIndexOf(token)
    if (at !== -1) best = Math.max(best, at + token.length)
  }
  // English sentence punctuation counts only when followed by whitespace or
  // the end of the source, so a decimal point like "3.14" is not a split.
  for (let offset = window.length - 1; offset >= 0; offset -= 1) {
    const character = window[offset]
    if (character !== '.' && character !== '!' && character !== '?' && character !== ';') continue
    const after = text[start + offset + 1]
    if (after === undefined || /\s/u.test(after)) {
      best = Math.max(best, offset + 1)
      break
    }
  }
  return best === 0 ? start : start + best
}

/**
 * Keep a proposed cut outside a surrogate pair and always advance by one code
 * point.
 * @param text - full source.
 * @param start - chunk start.
 * @param proposed - proposed exclusive end.
 * @returns a safe exclusive end greater than `start`.
 */
function safeEnd(text: string, start: number, proposed: number): number {
  let end = Math.min(Math.max(proposed, start), text.length)
  if (end < text.length && end > start
    && isHighSurrogate(text.charCodeAt(end - 1))
    && isLowSurrogate(text.charCodeAt(end))) {
    end -= 1
  }
  if (end <= start) {
    end = start + (isHighSurrogate(text.charCodeAt(start)) && isLowSurrogate(text.charCodeAt(start + 1)) ? 2 : 1)
  }
  return Math.min(end, text.length)
}

/**
 * Choose the end of one chunk, honoring both budgets.
 * @param text - full source.
 * @param start - chunk start.
 * @param maxChars - UTF-16 code-unit budget.
 * @param maxBytes - content-JSON byte budget.
 * @returns a safe exclusive end greater than `start`.
 */
function fitEnd(text: string, start: number, maxChars: number, maxBytes: number): number {
  let end = Math.min(start + maxChars, text.length)
  if (end < text.length) {
    const boundary = findBoundary(text, start, end)
    if (boundary > start) end = boundary
  }
  end = safeEnd(text, start, end)
  if (contentBytes(text.slice(start, end)) <= maxBytes) return end

  // A byte-tighter override (or unusually JSON-heavy text) may need more
  // chunks than the character budget alone implies.
  const minimum = safeEnd(text, start, start + 1)
  while (contentBytes(text.slice(start, end)) > maxBytes && end > minimum) {
    const proposed = end - 1
    const boundary = findBoundary(text, start, proposed)
    const next = safeEnd(text, start, boundary > start ? boundary : proposed)
    end = next < end ? next : minimum
  }
  return end
}

/**
 * Split text into ordered Feishu-safe chunks without losing any characters.
 * @param text - reply text; an empty string yields no chunks.
 * @param options - optional tighter budgets.
 * @returns chunks whose concatenation is exactly `text`.
 * @throws when a budget is not a positive integer of a usable size.
 */
export function chunkText(text: string, options: ChunkOptions = {}): string[] {
  const maxChars = options.maxChars ?? MAX_CHUNK_CHARS
  const maxBytes = options.maxContentBytes ?? MAX_CHUNK_CONTENT_BYTES
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) {
    throw new RangeError('maxChars must be a positive integer')
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 16) {
    throw new RangeError('maxContentBytes must be an integer of at least 16')
  }
  const chunks: string[] = []
  let start = 0
  while (start < text.length) {
    const end = fitEnd(text, start, maxChars, maxBytes)
    if (end <= start) throw new Error('chunkText failed to make progress')
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}
