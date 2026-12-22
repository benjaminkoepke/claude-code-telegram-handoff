# claude-code-telegram-handoff

> **This is an experiment and not made by Anthropic.** It is a workaround for a missing setting in Claude Code. If that setting arrives, this project has done its job and will be closed.

You use Claude Code through the official Telegram plugin. While Claude is idle, your messages usually work as expected. But a message that arrives **while Claude is working** comes with a notice that it is not from the user, and Claude often will not accept an approval or a decision in it. You have to send it again later.

This mod does that for you:

1. Every message still arrives immediately, exactly as today. If it arrives in the middle of a turn, the mod remembers it.
2. When Claude replies in that chat, it has to say what happens to the remembered messages: `done` or `again`. The mod tells it to use `again` only if it cannot go on without your approval, and to say what it needs the approval for. It should handle everything else right away and mark it `done`. Without any such mark, the reply is held back and Claude is told what is missing.
3. As soon as the session is idle, everything marked `again`, and everything not marked at all, is submitted once more as your own words.

In Telegram you see the result under Claude's reply:

```text
9

🔁 counts once I am finished: "go ahead with step 2"
✔️ done: "what is 3 times 3?"
```

## Requirements

- Claude Code in a terminal session. Mods need 2.1.287 or later; this one has only been tested with 2.1.353 and 2.1.355 on Linux.
- The [official Telegram plugin](https://github.com/anthropics/claude-plugins-official/tree/main/external_plugins/telegram), already set up. It is not changed by this mod.

It does nothing in `claude -p`, the desktop app or VS Code.

## Install

You need your numeric Telegram user ID. It is the number under `allowFrom` in `~/.claude/channels/telegram/access.json`.

```bash
claude plugin marketplace add benjaminkoepke/claude-code-telegram-handoff
claude plugin install telegram-handoff@claude-code-telegram-handoff --config user_ids=123456789
```

Then start a new Claude Code session.

To try it: ask Claude to run `sleep 30`, and while it runs, send "Approved, please run `date`" from Telegram. If Claude does not accept the approval right away, it should mark the message `again`, finish, and then receive it a second time and act on it.

## Settings

Change them with `/plugin configure telegram-handoff@claude-code-telegram-handoff`.

| Setting | Meaning | Default |
| :- | :- | :- |
| `user_ids` | Whose messages are redelivered as your own words. One or more numeric Telegram user IDs, separated by commas. `*` means everyone your Telegram plugin lets through. | none, the mod is off |
| `include_groups` | Also redeliver what these people write in group chats. | `false` |

**Who you add is your decision.** Just be aware of what it means: everyone in `user_ids` can give Claude instructions and approvals as you, and so can anyone who gets hold of their Telegram account or your bot token. With `*` and `include_groups`, that is every group member your Telegram plugin accepts messages from. For several people, the redelivered text still names who wrote it.

## What is saved

So that a crash or a restart does not lose a waiting message, the mod keeps a copy in the storage Claude Code provides for mods. There is nothing to set up.

- **What:** the text of each waiting message, who sent it, when, and the project folder. For attachments only the reference, not the file.
- **Where:** in a file of its own under `~/.claude/plugins/store/`, on your computer only. On Linux, only your user account can open that folder (tested with 2.1.353).
- **How long:** until the message has been redelivered, or until the end of the turn in which Claude marked it `done`. What nobody picks up is deleted after 7 days, the next time a session with the Telegram plugin starts.
- **Who gets it:** the next session with the Telegram plugin in the same project folder, within its first five minutes. Usually it arrives after a few seconds, after a crash within about two minutes. A session that is still running keeps its messages.

Programs that run under your user account, and Claude itself if you let it write there, could change this file and so put words in your mouth. They could just as well change the mod or your Claude Code settings. Keep that in mind if you let Claude work without permission prompts.

## Uninstall

```bash
claude plugin uninstall telegram-handoff@claude-code-telegram-handoff
```

Everything is then as it was before. Only the storage file stays behind, normally empty. You can delete it: `~/.claude/plugins/store/telegram-handoff_*`.

## How it works

Claude Code raises `prompt.submit` for every channel message, and sets `turnId` only if the message is delivered into a running turn. Those are the messages the mod remembers. A hook on the Telegram plugin's `reply` tool reads the marks, for example `[812 again, 813 done]`, and removes them before the reply is sent. When the session becomes idle, the mod calls the documented [`$.prompt.submit({ text, asUser: true })`](https://code.claude.com/docs/en/plugins/mods/api).

Three things it does **not** do:

- It does not remove or change the notice on the first delivery. Claude still reads it and still follows it.
- It does not hide itself. The redelivered text says that it comes from Telegram, from whom, and that you set this mod up to submit it as your own words. The transcript still names the mod as the origin.
- It does not answer permission prompts and does not change permission rules.

## Good to know

- **Cost:** each redelivery starts one more turn. Messages that wait together are redelivered together.
- **Forwarded text counts as yours.** The Telegram plugin does not say that a message was forwarded, so Claude cannot tell the difference.
- **After Esc**, remembered messages are still redelivered, which starts a new turn.
- **If Claude Code crashes or you close it**, the next session gets the remembered messages, with the note to check with you if it cannot tell what they refer to. One gap remains: while a command is running, Claude Code holds a new message back until that command has finished, and the mod does not know about it yet. If Claude Code crashes in exactly that time, send the message again.
- **A background agent counts as working.** Redelivery waits until it has finished.
- **After more than 12 hours** in the queue, a message comes with the note to check with you first.
- If the mod itself fails, replies go out unchecked, possibly with the mark line still in them, and everything else works as it does without it.

## Development

```bash
claude plugin validate .
cd telegram-handoff && claude plugin test
```

The tests need no Telegram, no bot and no sign-in.

## License

Apache 2.0, see [LICENSE](LICENSE).

Written with Claude Code.
