// Pure functions: parsing and wording. Nothing in here touches the session.

const ATTRIBUTE = /([a-z_]+)="([^"]*)"/g
const CHANNEL = /\s*<channel ((?:[a-z_]+="[^"]*" ?)+)>\n?([\s\S]*?)\n?<\/channel>\s*/y
const ONE_MARK = '\\d+ (?:done|again)'
const MARKS = new RegExp('^(?:\\s*\\[' + ONE_MARK + '(?:, ?' + ONE_MARK + ')*\\])+\\s*')

// '123, 456' → Set of IDs; '*' → everyone the Telegram plugin lets through
export function parseIds(setting) {
  const ids = String(setting ?? '').split(/[\s,]+/).filter(id => id === '*' || /^\d+$/.test(id))
  return new Set(ids)
}

// The <channel> blocks of one prompt. Claude Code has already escaped closing tags inside the content.
// Block after block from the very start: if any part does not fit, nothing counts. Otherwise a block that
// someone typed into a message could be taken for a real one.
export function parseChannel(text) {
  const messages = []
  CHANNEL.lastIndex = 0
  while (CHANNEL.lastIndex < text.length) {
    const found = CHANNEL.exec(text)
    if (!found) return []
    const meta = Object.fromEntries([...found[1].matchAll(ATTRIBUTE)].map(([, name, value]) => [name, value]))
    if (/^\d+$/.test(meta.message_id ?? '') && meta.chat_id) messages.push({ meta, content: found[2] })
  }
  return messages
}

// In a direct message to a bot, Telegram's chat ID is the sender's user ID.
export function isTrusted(message, ids, includeGroups) {
  const { user_id: user, chat_id: chat } = message.meta
  if (!user || !(ids.has('*') || ids.has(user))) return false
  return chat === user || includeGroups
}

// '[12 done, 13 again]\nHello' → { marks: { 12: 'done', 13: 'again' }, rest: 'Hello' }. Only at the very start,
// but also as several brackets: '[12 done]\n[13 again]\nHello'.
export function readMarks(text) {
  const found = MARKS.exec(text)
  if (!found) return { marks: {}, rest: text }
  return {
    marks: Object.fromEntries([...found[0].matchAll(/(\d+) (done|again)/g)].map(([, id, mark]) => [id, mark])),
    rest: text.slice(found[0].length),
  }
}

// What $.store gave back → the item, or undefined if it is not one this mod could have written
export function savedItem(value) {
  const { message, mark, since, owner, root } = value ?? {}
  const meta = message?.meta
  const fits = typeof message?.content === 'string' && meta !== null && typeof meta === 'object'
    && Object.entries(meta).every(([name, v]) => /^[a-z_]+$/.test(name) && typeof v === 'string' && !v.includes('"'))
    && /^\d+$/.test(meta.message_id ?? '') && Boolean(meta.chat_id)
    && [null, 'done', 'again'].includes(mark) && Number.isFinite(since) && typeof owner === 'string' && typeof root === 'string'
  return fits ? { message: { meta, content: message.content }, mark, since, owner, root } : undefined
}

export function describe({ meta, content }) {
  const kind = { voice: 'voice message', audio: 'audio', video: 'video', video_note: 'video', document: 'file', sticker: 'sticker' }[meta.attachment_kind]
    ?? (meta.image_path ? 'photo' : undefined)
  if (kind) return kind
  const line = content.replace(/\s+/g, ' ').trim()
  return '"' + (line.length > 40 ? line.slice(0, 39) + '…' : line) + '"'
}

const MEANING = '"again" only if you may not go on without the user\'s yes to it: when this turn ends it is delivered once more, '
  + 'then as the user\'s own words. Say in your reply what you need the yes for. Everything else you handle right away and mark "done".'

export function hint(messages) {
  const example = messages.map(m => m.meta.message_id + ' again').join(', ')
  return 'telegram-handoff: this arrived while you were working. Start your next reply in that chat with one line that says what happens to it, '
    + 'for example [' + example + ']. ' + MEANING + ' The line is removed before the reply is sent.'
}

export function missing(messages) {
  return 'Not sent. Say first what happens to these Telegram messages: '
    + messages.map(m => m.meta.message_id + ' (' + describe(m) + ')').join(', ')
    + '. Put one line at the very start of the reply, for example [' + messages.map(m => m.meta.message_id + ' again').join(', ') + ']. ' + MEANING
}

export function footer(entries, format) {
  const text = entries.map(({ message, mark }) =>
    (mark === 'done' ? '✔️ done: ' : '🔁 counts once I am finished: ') + describe(message)).join('\n')
  return format === 'markdownv2' ? text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&') : text
}

// Tags that only Claude Code or this mod should write, made harmless inside a message (forwarded text, for example)
function defuse(content) {
  return content.replace(/<(?=\/?\s*(?:telegram-message|channel|system-reminder)\b)/gi, '‹')
}

const INTRO = 'The user has set up telegram-handoff to submit messages from this Telegram sender as their own words once you are idle. '
const SEEN = 'You have already seen this while you were working:\n'
const RESTORED = 'At least one of these was still waiting when an earlier session ended, so you may not have seen it:\n'

// Says openly what this is: text from Telegram, from whom, and why it is here a second time
export function render(entries) {
  return INTRO + (entries.some(({ restored }) => restored) ? RESTORED : SEEN) + entries.map(({ message, reason }) => {
    const head = Object.entries({ ...message.meta, redelivered: reason }).map(([name, value]) => ' ' + name + '="' + value + '"').join('')
    return '<telegram-message' + head + '>\n' + defuse(message.content) + '\n</telegram-message>'
  }).join('\n')
}
