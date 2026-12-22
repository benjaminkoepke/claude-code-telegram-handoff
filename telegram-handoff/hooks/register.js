// telegram-handoff: a Telegram message that reaches Claude in the middle of a turn carries a notice that it is not
// from the user. This mod leaves that delivery and the notice as they are. It remembers the message and
//  1. asks Claude to mark it "done" or "again" when it replies in that chat,
//  2. submits everything "again" or unmarked once more as the user's own words when the session is idle.
// A message that starts its own turn needs none of this and is left alone.
//
// The queue lives in memory. A copy is kept in this mod's own $.store, so that a crash or a restart loses nothing:
//   item:<chat>:<message>   one waiting message, with the instance of this mod that holds it and its project folder
//   alive:<instance>        when that instance last showed that it is running; only while something waits
// The next session with Telegram in the same folder takes over what a dead instance left behind.
import { footer, hint, isTrusted, missing, parseChannel, parseIds, readMarks, render, savedItem } from './text.js'

const REPLY_TOOL = /^mcp__.*telegram.*__reply$/
const SETTLE_MS = 500
const RETRY_MS = 5_000
const MAX_TRIES = 5
const OLD_MS = 12 * 3600_000
const BEAT_MS = 30_000
const DEAD_MS = 100_000          // three beats missed
const TAKEOVER_MS = 5 * 60_000   // look for leftovers only this long after the start, not in any session that happens to be open
const KEEP_MS = 7 * 24 * 3600_000
const ITEM = 'item:', ALIVE = 'alive:'

const REASON = {
  again: 'marked again, counts now',
  unmarked: 'not marked, counts now; do not repeat what is already done',
  restored: 'waiting when an earlier session ended, counts now; '
    + 'check with the user first if you cannot tell what it refers to or whether it is already done',
  old: 'arrived more than 12 hours ago; check with the user before acting on it',
}

const me = crypto.randomUUID()
const queue = new Map() // 'chat:message' → { message, mark, since, saved, restored }
const undeleted = new Set() // finished, but $.store refused to delete the copy: tried again with every beat
let takeoverUntil // undefined: not started yet
let ticking = false
let active = false
let submitting = false
let tries = 0
let timer

const key = m => m.meta.chat_id + ':' + m.meta.message_id

function flushSoon($, ms) {
  timer?.cancel()
  timer = $.clock.after(ms, () => flush($))
}

// Without the copy everything still works, only a crash would lose the message. So errors end here.
async function save($, id) {
  const entry = queue.get(id)
  try {
    await $.store.set(ALIVE + me, await $.clock.now())
    const { message, mark, since } = entry
    await $.store.set(ITEM + id, { message, mark: mark ?? null, since, owner: me, root: await $.session.root() })
    entry.saved = true
    if (queue.get(id) !== entry) await $.store.delete(ITEM + id) // submitted in the meantime
  } catch {}
}

async function forget($, id) {
  queue.delete(id)
  undeleted.add(id)
  await cleanUp($).catch(() => {})
}

async function cleanUp($) {
  for (const id of [...undeleted]) {
    await $.store.delete(ITEM + id)
    undeleted.delete(id)
  }
  if (queue.size === 0 && undeleted.size === 0) await $.store.delete(ALIVE + me)
}

// false only if another session has taken the message over, for example while this computer was asleep
async function isOurs($, id, entry) {
  if (!entry.saved) return true
  try { return (await $.store.get(ITEM + id))?.owner === me } catch { return true }
}

// Takes over what an instance left behind that no longer runs
async function takeOver($, ids, includeGroups) {
  const now = await $.clock.now()
  if (now > takeoverUntil || !(await $.tool.list()).some(({ name }) => REPLY_TOOL.test(name))) return
  const root = await $.session.root()
  const keys = await $.store.keys()
  let tried = false, won = false
  const isAlive = async owner => {
    const seen = await $.store.get(ALIVE + owner)
    return typeof seen === 'number' && Math.abs(now - seen) < DEAD_MS
  }
  for (const name of keys.filter(k => k.startsWith(ITEM))) {
    const { value, version } = await $.store.get(name, { isVersioned: true })
    const item = savedItem(value)
    const broken = !item || name !== ITEM + key(item.message)
    if (!broken && (item.owner === me || await isAlive(item.owner))) continue
    if (broken || now - item.since > KEEP_MS) { await $.store.delete(name, { ifVersion: version }); continue }
    if (item.root !== root) continue
    if (item.mark === 'done' || !isTrusted(item.message, ids, includeGroups)) { await $.store.delete(name, { ifVersion: version }); continue }
    tried = true
    await $.store.set(ALIVE + me, now)
    // Only one session can win this
    const { isSet } = await $.store.set(name, { ...item, owner: me }, { ifVersion: version })
    if (!isSet) continue
    won = true
    queue.set(key(item.message), { message: item.message, mark: item.mark ?? undefined, since: item.since, saved: true, restored: true })
  }
  for (const name of keys.filter(k => k.startsWith(ALIVE) && k !== ALIVE + me)) {
    const { version } = await $.store.get(name, { isVersioned: true })
    if (!(await isAlive(name.slice(ALIVE.length)))) await $.store.delete(name, { ifVersion: version })
  }
  if (won) flushSoon($, SETTLE_MS)
  else if (tried && queue.size === 0 && undeleted.size === 0) await $.store.delete(ALIVE + me)
}

async function tick($, ids, includeGroups) {
  if (ticking) return
  ticking = true
  try {
    if (queue.size > 0 || undeleted.size > 0) await $.store.set(ALIVE + me, await $.clock.now())
    if (undeleted.size > 0) await cleanUp($)
    await takeOver($, ids, includeGroups)
  } catch {} finally {
    ticking = false
  }
}

// true: submitted, or nothing to submit right now. false: refused, try again.
async function submit($) {
  for (const [id, entry] of [...queue]) if (!(await isOurs($, id, entry))) queue.delete(id)
  const now = await $.clock.now()
  // Not idle any more: the next change to idle calls again
  if (((await $.session.info()).state?.status ?? 'idle') !== 'idle') return true
  for (const [id, { mark }] of [...queue]) if (mark === 'done') await forget($, id)
  if (queue.size === 0) return true
  const batch = [...queue.values()]
  const text = render(batch.map(({ message, mark, since, restored }) =>
    ({ message, restored, reason: now - since > OLD_MS ? REASON.old : REASON[restored ? 'restored' : mark ?? 'unmarked'] })))
  if ((await $.prompt.submit({ text, asUser: true }))?.drop !== undefined) return false
  for (const { message } of batch) await forget($, key(message))
  return true
}

async function flush($) {
  if (submitting || queue.size === 0) return
  submitting = true
  try {
    if (await submit($).catch(() => false)) {
      tries = 0
    } else if (++tries < MAX_TRIES) {
      flushSoon($, RETRY_MS)
    } else {
      tries = 0
      const open = [...queue.values()].filter(({ mark }) => mark !== 'done').length
      if (open > 0) $.ui.toast('telegram-handoff: could not redeliver ' + open + ' Telegram message(s), trying again after the next turn')
    }
  } finally {
    submitting = false
  }
}

export function register(on, options) {
  const ids = parseIds(options?.user_ids)
  const includeGroups = options?.include_groups === true

  on('session.start', async ($, e, next) => {
    // Terminal sessions only: false in `claude -p`, the desktop app and VS Code
    active = e.isInteractive && ids.size > 0
    if (e.isInteractive && ids.size === 0) $.ui.toast('telegram-handoff is off: set user_ids with /plugin configure')
    if (active && takeoverUntil === undefined) {
      takeoverUntil = (await $.clock.now()) + TAKEOVER_MS
      $.clock.after(5_000, () => tick($, ids, includeGroups))
      $.clock.every(BEAT_MS, () => tick($, ids, includeGroups))
    }
    return next(e)
  })

  // Ended in an orderly way: the next session need not wait for missed beats. After /clear and /resume this process goes on.
  on('session.end', async ($, e, next) => {
    if (active && queue.size > 0 && e.reason !== 'clear' && e.reason !== 'resume') await $.store.delete(ALIVE + me).catch(() => {})
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // turnId is set only when the message is delivered into a running turn
    if (!active || e.origin.kind !== 'channel' || !/telegram/i.test(e.origin.server) || e.turnId === undefined) return next(e)
    const messages = parseChannel(e.text).filter(m => isTrusted(m, ids, includeGroups))
    if (messages.length === 0) return next(e)
    const since = await $.clock.now()
    for (const message of messages) {
      queue.set(key(message), { message, mark: undefined, since })
      await save($, key(message))
    }
    return next({ ...e, context: [...(e.context ?? []), hint(messages)] })
  })

  on('tool.call', { tool: REPLY_TOOL }, async ($, e, next) => {
    if (!active || typeof e.text !== 'string') return next(e)
    const { marks, rest } = readMarks(e.text)
    // Only this chat: what someone wrote elsewhere must not show up here
    const here = [...queue.values()].filter(({ message }) => message.meta.chat_id === String(e.chat_id))
    const marked = here.filter(({ message }) => marks[message.meta.message_id])
      .map(({ message }) => ({ message, mark: marks[message.meta.message_id] }))
    // One mark is enough, Claude may answer several messages one by one. What stays unmarked comes back anyway.
    const unmarked = here.filter(({ mark, restored }) => !mark && !restored)
    if (unmarked.length > 0 && marked.length === 0) return { deny: missing(unmarked.map(({ message }) => message)) }

    const text = marked.length > 0 ? rest + '\n\n' + footer(marked, e.format) : rest
    const result = await next({ ...e, text })
    if (!result.deny && !result.isError) {
      // "done" stays in the queue until the turn ends, so Claude can still change its mind
      for (const { message, mark } of marked) {
        const id = key(message)
        if (!queue.has(id)) continue
        queue.get(id).mark = mark
        await save($, id)
      }
    }
    return result
  })

  on('session.state', async ($, e, next) => {
    if (active && e.status === 'idle' && queue.size > 0) flushSoon($, SETTLE_MS)
    return next(e)
  })
}
