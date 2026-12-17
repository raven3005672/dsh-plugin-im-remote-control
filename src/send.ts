/**
 * Send one reply to Feishu as ordered text-message chunks.
 *
 * The plugin used to shorten replies at 3500 characters because a Feishu text
 * body is capped (150 KB). Here the whole reply is split by `chunkText` and
 * every chunk is sent in order through the same API. All returned message ids
 * are kept so a quoted reply to any chunk can still be routed to the session
 * that produced it.
 *
 * @module dsh-plugin-im-remote-control/send
 */
import { chunkText } from './chunks.ts'

/** Per-chunk notification for logging and tests. */
export interface TextSendEvent {
  /** Zero-based chunk index. */
  readonly index: number
  /** Number of chunks in this reply. */
  readonly count: number
  /** UTF-16 code units in this chunk. */
  readonly chars: number
  /** Message id Feishu returned, when it returned one. */
  readonly messageId: string | undefined
}

/** Options for one chunked send. */
export interface SendTextOptions {
  /** Reply inside this message's thread; omitted means a top-level chat post. */
  readonly replyToMessageId?: string
  /** Called after each chunk is accepted by Feishu. */
  readonly onSent?: (event: TextSendEvent) => void
}

/** Minimal structural Feishu client surface used by the sender. */
export interface FeishuTextClient {
  readonly im: {
    readonly message: {
      create(request: {
        params: { receive_id_type: 'chat_id' }
        data: { receive_id: string; msg_type: 'text'; content: string }
      }): Promise<unknown>
      reply(request: {
        path: { message_id: string }
        data: { msg_type: 'text'; content: string }
      }): Promise<unknown>
    }
  }
}

function messageIdOf(response: unknown): string | undefined {
  return (response as { data?: { message_id?: string } } | null | undefined)?.data?.message_id
}

/**
 * Send text to a chat as one or more ordered text messages.
 * @param client - tenant-authenticated Feishu client.
 * @param chatId - target chat for top-level messages.
 * @param text - full reply; never shortened.
 * @param options - thread target and per-chunk callback.
 * @returns every message id Feishu returned, in send order.
 */
export async function sendFeishuText(
  client: FeishuTextClient,
  chatId: string,
  text: string,
  options: SendTextOptions = {},
): Promise<string[]> {
  const chunks = chunkText(text)
  const ids: string[] = []
  for (const [index, chunk] of chunks.entries()) {
    const content = JSON.stringify({ text: chunk })
    const response = options.replyToMessageId === undefined
      ? await client.im.message.create({
          params: { receive_id_type: 'chat_id' },
          data: { receive_id: chatId, msg_type: 'text', content },
        })
      : await client.im.message.reply({
          path: { message_id: options.replyToMessageId },
          data: { msg_type: 'text', content },
        })
    const messageId = messageIdOf(response)
    if (messageId !== undefined) ids.push(messageId)
    options.onSent?.({ index, count: chunks.length, chars: chunk.length, messageId })
  }
  return ids
}
