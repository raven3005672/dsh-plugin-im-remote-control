// Minimal Feishu SDK double used by scripts/smoke-steer.mjs. It records text
// sends and never touches the network or the live bot.

/** Every create/reply text send, in order. */
export const sent = []

let nextMessageId = 0

function parseText(payload) {
  const content = payload?.data?.content
  if (typeof content !== 'string') return ''
  try {
    const parsed = JSON.parse(content)
    return typeof parsed?.text === 'string' ? parsed.text : content
  } catch {
    return content
  }
}

function nextId() {
  nextMessageId += 1
  return `om_fake_${String(nextMessageId)}`
}

export const LoggerLevel = { debug: 0, info: 1, warn: 2, error: 3 }

export class EventDispatcher {
  constructor() {
    this.handlers = new Map()
  }

  register(handlers) {
    for (const [key, handler] of Object.entries(handlers)) this.handlers.set(key, handler)
    return this
  }
}

export class WSClient {
  constructor(options) {
    this.options = options
  }

  async start() {}

  close() {}

  stop() {}
}

export class Client {
  constructor(options) {
    this.options = options
    this.im = {
      message: {
        create: async (payload) => {
          sent.push({ method: 'create', chatId: payload?.data?.receive_id, text: parseText(payload) })
          return { data: { message_id: nextId() } }
        },
        reply: async (payload) => {
          sent.push({ method: 'reply', messageId: payload?.path?.message_id, text: parseText(payload) })
          return { data: { message_id: nextId() } }
        },
        patch: async () => ({}),
      },
      messageReaction: {
        create: async () => ({}),
      },
      messageResource: {
        get: async () => {
          throw new Error('messageResource.get is not used by the steer smoke')
        },
      },
    }
  }
}
