# Mail

Lets an agent in Pi Roam read a Gmail or Proton Mail mailbox, sort it with the labels you choose and write drafts. It wakes the agent when an email arrives, and runs no model until then.

![A mail account's settings](docs/settings.png)

## Install

```sh
pi-roam plugin install git:github.com/j10t-dev/roam-mail
```

Then make a **Mail account** in the workspace whose agents may use the mailbox: open the workspace's settings, press **New here**, then **Mail account**. Only agents in that workspace and below it can reach the account. Agents elsewhere aren't even offered the tools.

### Connect a private Gmail account

You need your own client at Google, because Google lets no shared one in without a costly review. It is free and asks for no card.

1. Signed in to Google as the mailbox's owner, open [Google's setup for personal agents](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true).
2. Make a **Desktop** client there and download its file, `client_secret….json`.
3. In the account's settings, press **Connect a mailbox**, then **Gmail, at Google**, and paste the text of that file.
4. Open Google's page and allow everything it asks. If Roam runs on another computer, your browser ends on a page that can't be opened. That is right: copy the page's address and paste it in Roam.
5. Tick the labels agents may use, up to 20. The list comes from the mailbox itself. If it can't be read, a text box takes their names instead.

### Connect Proton Mail

This goes through [Proton Mail Bridge](https://proton.me/mail/bridge), Proton's own program, on the computer Roam runs on. It needs a paid Proton plan. You type your Proton password into Bridge only, never into Roam.

1. Install Bridge there. For a 64-bit ARM computer such as a Raspberry Pi, Proton publishes no Linux build: `bridge/build.sh v3.27.3 out` builds it from Proton's source on a faster computer with Docker, and `bridge/install.sh out/bridge`, run as root on the other one, sets it up as a service with a user of its own.
2. Run `sudo proton-login` there and sign in. `info` shows a username and a password that Bridge makes for mail programs.
3. Make a second **Mail account** in Roam, press **Connect a mailbox**, then **Proton Mail, through Proton Mail Bridge**, and paste both.
4. Tick the labels agents may use. They have to exist in Proton Mail.

What is different from Gmail: a search knows only the common words (`from:`, `subject:`, `is:unread`, `label:`, `newer_than:` and a few more). Spam and Trash are never shown. An email's link opens a search for its subject, because Bridge doesn't say where it is. While Proton can't be reached, Bridge answers from what it has or not at all; new email is told once it is back. Words with letters like é or ü can't be searched, and a search by words in a large mailbox needs `in:inbox` or `label:` beside it.

### Try it before it changes anything

A new account is a trial: agents read the mailbox and say what they would do, and change nothing. Write how emails are to be sorted in the workspace's instructions, and ask the agent to watch the mailbox. When you like what it says, turn on **Agents may change emails**.

## What an agent can do

| | |
| --- | --- |
| Read and search | always |
| Add one of the labels you allow, to an email in the inbox that has none of them yet | once you allow changes |
| Move an email from one of those labels to another, such as from Waiting to Keep | once you allow changes and name the two labels |
| Mark as read | once you allow changes |
| Write a draft | once you allow changes |
| Send, delete, archive, mark as unread, take a label off in any other way, make a label, make a filter | never: the plugin has no way to do it |

**The move.** In the account's settings, **Move from** and **Move to** name the two labels. There is one such move for each account, and none until you choose it. The email keeps its read status and its other labels, and it may be outside the inbox: what waited is often archived by then. If either label is no longer allowed, or you sign out, the move ends.

After each change the plugin reads the email again, and the agent is told what is so, not what it asked for.

**New email.** Ask an agent to watch the mailbox, and its chat is told of new email. Email in Proton Mail is told within about forty seconds: the plugin listens to Bridge, which asks Proton every twenty to forty seconds. Gmail is checked every five minutes, because Google's server for agents has no alert for new email; Proton Mail is too, in case a connection was lost. Each email in the inbox is told once, to one chat, also after a restart or when Roam was off. What arrived before the watch began isn't told. If the mailbox can't be checked, the chat hears of it: at once when you have to sign in again, after an hour for anything else.

## Limits

- **An email is a stranger's text.** It can try to talk an agent into something. This plugin gives the agent no way to send mail, but other tools in the same workspace may: a shell, a web page reader or a widget can carry what was in an email out. Keep the account in a workspace without them.
- **Google hides some emails** it finds suspicious from every agent. Where it says how many, the chat is told that number; it may hide more without saying so.
- The sign-in allows reading, changing labels and new drafts. Google's permission for labels would also allow archiving; only this plugin's code rules that out.
- The sign-in and your client are kept in Roam's vault, and agents never get them. But an agent with a shell on Roam's own computer runs as the same user as Roam and could reach the vault.
- **Bridge keeps your whole Proton mailbox on that computer**, encrypted, with the key beside it. Whoever is root there can read it. Bridge can also send; this plugin never does, and no agent gets its password.
- No email is stored by the plugin itself. Ids of emails that were told stay for about a day. What an agent reads is in its chat, like everything it reads.
- Google allows 5,000 requests a day for free. Checking uses 2,880, more when over 50 conversations arrived in a day, and sorting an email about seven.
- The sign-in ends when you change your Google password, remove the access or leave it unused for six months.
- A Bridge you built yourself doesn't update itself: build the new version when Proton asks for it.
- Gmail and Proton Mail only, for now. Another mail service needs its own side of `mailbox.ts` and its own sign-in.

## For agents

The tools are `j10t__mail__account__<verb>`, called from scripts: `accounts`, `search`, `read`, `sort`, `move`, `draft`, `watch` and `unwatch`. `api("j10t__mail__account")` explains each.

To sort a mailbox:

1. `accounts` gives each account's id and the labels you may give.
2. Ids of emails come from the message that woke you, or from `search` with a search (`api` says what each mail service understands). Sort what was there before the watch only when asked to.
3. `read` the email. That doesn't mark it as read.
4. `sort` it with a label's name, `markRead`, or both. It acts on that one email, not its conversation. Call it in a trial too: it says what would happen.
5. Report what `sort` answers. After an error, `read` the email to see how it is, and `sort` it again if it is unchanged: you aren't told of it a second time. A wrong label is for the person to change.
6. `move` takes one email from the first label of `moveRule` to the second. `accounts` shows that rule; null means that no move is allowed. It answers as `sort` does.

`draft` takes plain addresses and plain text. With `answers`, it replies to that email.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test            # needs openssl and Chrome or Chromium, but no network and no account
git config core.hooksPath scripts/hooks   # once: a push then runs the check and the tests, and stops if one fails
```

`docs/testing-with-bridge.md` says how to run the Proton tests against the real Bridge with a made-up account.

MIT.
