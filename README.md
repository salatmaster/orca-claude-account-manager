# Claude accounts for Orca

An [Orca](https://github.com/stablyai/orca) plugin for people with more than one Claude Code account.

- Pick the Claude account for a project. Every worktree of that project uses it, including worktrees you create later.
- Give one workspace its own account when it needs a different one from its project.
- Workspaces created from another one (such as Orca orchestration workers) use their parent's account.
- Open a one-off Claude tab on any account in the focused workspace. This does not change any binding.

macOS only. Needs Orca 1.4.274 or newer.

## Install

```sh
orca plugin install salatmaster/orca-claude-account-manager
```

The plugin runs code, so Orca asks you to approve it first. Orca prints what the plugin may do and a fingerprint. To approve, run the command again with `--approve <fingerprint>`.

## Use

**Panel.** Open the panel from the right sidebar or from the layers icon in the status bar. The panel has four sections:

- **New session here:** one card per account. A click opens a Claude tab on that account.
- **Defaults:**
  - the account for the project and the account for the workspace;
  - the workspace can follow its project ("as project");
  - a line shows which account the `+` button and ⌘⌥T open here.
- **All projects:** the account of every project, and the workspaces that have their own.
- **Claude tabs here:** the Claude tabs in this workspace, with the account each one runs on.

**Status bar.** Shows "New Claude" and then one item per account, up to six. The default account of the focused workspace is highlighted. A click opens a one-off tab on that account. The same actions are in the command palette as "New Claude: account N".

**Accounts.** The list comes from Orca: the accounts you added in Orca's Claude account settings, plus System default (`~/.claude`). Each one is named by the label you gave it in Orca. A signed-out account is greyed out and cannot be picked. Sign in to it in Orca first.

**Language.** The interface follows Orca's language. It supports English and Russian; any other language shows English. The panel title and command names come from the manifest, so they stay in English.

**Child workspaces.** A workspace with no account of its own uses the one its parent workspace has (the workspace it is nested under in Orca), and only then its project's. A one-off tab is not inherited. Orca's launch hook covers agents in terminals, so a worker that runs as a chat is not covered.

**Without bindings.** If nothing is bound, the plugin leaves launches alone and Orca's own account switcher decides.

## How it works

The plugin handles Orca's `agent.launch.before` hook, and only for Claude.

**Account with a binding.** The plugin prefixes the launch command:

```sh
env CLAUDE_CONFIG_DIR='<account folder>' ORCA_CLAUDE_INJECTED_CONFIG_DIR='<account folder>' claude …
```

**System default.** The plugin removes both variables instead.

**Unusable account.** If the account's folder is gone or the account is signed out, the plugin stops the launch with a message that says why.

**Errors.** If the plugin itself fails, Orca launches as usual (`onError: "pass"`).

**Storage.** Bindings are kept in the plugin's own storage. A project binding is keyed by the project's main checkout, which is why new worktrees inherit it.

## What it reads

The plugin uses no network and has no dependencies. It reads:

- `~/Library/Application Support/orca/claude-profiles/*/home/.claude.json` and `~/.claude.json`, to see whether an account is signed in. Only the part of the email before `@` is used, and only as a fallback name. Emails never reach the panel or the logs.
- `claude-profiles/selected-host`, to show which account Orca would pick by itself.
- From Orca's profile database, read-only: the account labels, their order and the interface language.
- Which workspace each one was created from, by running Orca's own CLI (`orca worktree list --json`) when a launch needs it. If that fails, the plugin reads the same from the profile database, where newer Orca versions may save it late.

It writes nothing outside its own storage.

## Development

```sh
orca plugin types .        # writes .orca/types (git-ignored)
orca plugin dev load .     # loads it into the running Orca, reloads on save
orca plugin validate .
orca plugin test .
orca plugin dev unload .
```

`src/worker.ts` is the worker. `src/launch.ts` holds the pure launch logic and `src/accounts.ts` reads the accounts. The panel is a single file, `src/panel.html`. The tests in `src/worker.test.ts` use a fake home folder and Orca's mock host.

## License

MIT
