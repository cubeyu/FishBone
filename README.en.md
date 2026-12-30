<p align="center">
  <a href="README.md">简体中文</a> · <b>English</b> ·
  <a href="https://github.com/taokoplay/fishbone-rust" title="FishBone Rust edition"><b>Rust edition</b></a>
</p>

> [!IMPORTANT]
> **This is the final Electron release of FishBone.** Future updates will be available in the [Rust edition](https://github.com/taokoplay/fishbone-rust).

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/banner-dark-en.png">
      <img alt="FishBone: Project management for independent developers" src="docs/screenshots/banner-light-en.png" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/taokoplay/FishBone?label=&amp;sort=semver&amp;color=2563eb"></a>
  <a href="#install"><img alt="macOS, Windows and Linux" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-475569"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-16836b"></a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest"><b>Download</b></a> ·
  <a href="#install">Install</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#optional-agent-access">MCP</a> ·
  <a href="#development">Build</a> ·
  <a href="#contact-us">Contact</a>
</p>

**FishBone is a free, open-source project manager for independent developers.** See tasks and Git activity across projects, turn ideas into requirements, track bugs and generate release notes from the work you shipped.

Project data stays on your computer. FishBone edits notes directly in your Obsidian vault. Manage tasks offline or connect an AI assistant over [MCP](#optional-agent-access). The [MIT License](LICENSE) allows commercial use.

> Building and maintaining FishBone takes time. If you find it useful, please give it a **Star** on [GitHub](https://github.com/taokoplay/FishBone). Thanks for your support!

<p align="center">
  <a href="docs/screenshots/dashboard-en.png">
    <img alt="FishBone dashboard showing today's tasks, release blockers and project progress" src="docs/screenshots/dashboard-en.png" width="100%">
  </a>
</p>

## Install

Choose your package under **Assets** on the [latest GitHub release](https://github.com/taokoplay/FishBone/releases/latest). Electron and SQLite are included. You don't need Node.js or a database server.

| System | Which file to download |
| --- | --- |
| **macOS** | Choose `-arm64.dmg` for Apple silicon or the `.dmg` without `arm64` for Intel. Open it and drag FishBone into Applications. |
| **Windows** | Run the x64 `-setup.exe` installer. For a portable copy, run `-portable.exe` or extract `-win.zip`. |
| **Linux** | Download the `.AppImage`, make it executable in file properties and open it. |

FishBone follows your system language on first launch. Switch between English and Simplified Chinese under **Settings → General → App language** (设置 → 常规 → 应用语言). No restart is needed, and your notes and file names stay as they are.

## Your first project

Suppose you're adding an export button to an expense tracker.

1. **Create a project.** Choose **New project**, enter a name, select a target device and choose a folder. Connect a local Git repository under **Overview → Code**.
2. **Capture an idea.** Save “Export this month's expenses” under **Ideas**. Turn it into a requirement when you're ready, keeping a link to the original idea.
3. **Plan a release.** In **Tasks**, set the priority, attach a design and assign the requirement and related bugs to a version.
4. **Write release notes.** Under **Releases**, review completed tasks and generate the notes. Group internal and beta builds under the same release.

## Features

- **Planning.** Group projects by category, review today's tasks on the dashboard and check schedules on a Gantt chart.
- **Discovery and collections.** Browse App Store charts and RedNote posts, save reference apps and organize design assets in folders.
- **Notes and search.** Edit Markdown in your existing [Obsidian vault](docs/knowledge-base.md), follow wiki links and preview files. Search across notes, requirements, bugs and releases.
- **[Git and call records](#git-and-call-records).** Compare commit trends, find uncommitted changes and see which actions came from an agent or the desktop app.
- **[AI assistants](#optional-agent-access).** Start with read-only access. Choose which files and folders an agent can read or change.

## Screenshots

Select any image to see it at full size. FishBone supports light and dark themes and a resizable project sidebar.

| Tasks | Releases |
|---|---|
| [![Requirements, priorities and filters](docs/screenshots/tasks-en.png)](docs/screenshots/tasks-en.png) | [![A release and its internal test build](docs/screenshots/releases-en.png)](docs/screenshots/releases-en.png) |

<details>
<summary>More views in Simplified Chinese: ideas, notes, search, planning and themes</summary>

| Ideas | Knowledge base |
|---|---|
| [![Ideas by date and tag](docs/screenshots/inspiration.png)](docs/screenshots/inspiration.png) | [![Obsidian vault and document preview](docs/screenshots/knowledge.png)](docs/screenshots/knowledge.png) |

| Global search | Gantt chart |
|---|---|
| [![Search results grouped by type](docs/screenshots/search.png)](docs/screenshots/search.png) | [![Project timeline](docs/screenshots/gantt.png)](docs/screenshots/gantt.png) |

| Project overview | Dark mode |
|---|---|
| [![Project metrics and trends](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![Ideas in dark mode](docs/screenshots/dark.png)](docs/screenshots/dark.png) |

</details>

### Git and call records

Use **Home → Code** to spot repositories with uncommitted changes. Under **Home → Calls**, see what the desktop app and MCP clients did.

<details>
<summary>Compare repositories, inspect a commit heatmap and review call details (Chinese UI)</summary>

| Home → Code | Project overview → Code |
|---|---|
| Compare commits and lines added or deleted across projects. See which repositories have uncommitted changes. | Manage one project's repositories, check its code trends and switch between a 90-day and a one-year commit heatmap. |
| [![Git activity across projects, with a heatmap and repository table](docs/screenshots/code-overview.png)](docs/screenshots/code-overview.png) | [![Code trends and commit heatmap for the FishBone project](docs/screenshots/project-code.png)](docs/screenshots/project-code.png) |

**Home → Calls** shows call volume, success rate and average duration by date range and credential. Open **Details** to filter individual actions by project or action type. Clearing details leaves the totals intact.

[![Call records for the desktop app and MCP agents, grouped by domain, action and project](docs/screenshots/call-records.png)](docs/screenshots/call-records.png)

</details>

## Optional agent access

Try asking: “Which high-priority bugs are still open for the next release? Group them by project and leave the tasks unchanged.”

1. Under **Settings → Integrations → MCP & skills**, start the local HTTP server. Create a credential for each client, starting with the **Core** profile and read-only access.
2. Enter the server URL and token from Settings in Claude Code, Codex, Cursor or DSH. Keep the token out of screenshots, issues and version control.
3. To allow writes, enable them both globally and on the credential. Use **Vault permissions** to limit MCP access to individual files and folders.

<details>
<summary>Connection example, permissions and confirmations</summary>

Use the address shown in Settings. The server listens only on `127.0.0.1`. Keep the bearer token out of screenshots, issues and version control.

```json
{
  "mcpServers": {
    "fishbone": {
      "type": "http",
      "url": "http://127.0.0.1:47821/mcp",
      "headers": { "Authorization": "Bearer <your-token>" }
    }
  }
}
```

- `get_project_context` returns a project summary. Identify a project by ID or unique name, and use relative paths for vault files.
- `propose_capture` can be approved automatically according to your settings. `propose_close` requires manual confirmation. Check `get_proposal_status` with the original credential and `proposalId`. Only `approved` means the change was saved.
- With the **Full** profile, `batch_update_tasks` previews up to 20 tasks in one project. Show the changes and wait for confirmation before sending the same items and credential with `mode: "commit"` and the one-time `previewToken`. A conflict cancels the whole batch.

</details>

<details>
<summary>Upgrades and skill compatibility</summary>

Restart FishBone after upgrading to load the new MCP server. A read-only check looks for matching skill copies when the app version or bundled entry changes. Use **Overview → Check compatibility** to check again. **Update all** skips customized or unverified copies. Reconnect MCP and start a new session in the clients listed after the update. You can keep the same address and credentials unless they changed.

**Repair receipt** is available only when the entry matches the bundled content and an existing receipt for the same skill is out of sync. Confirming updates only `.fishbone-skill.json`, not `SKILL.md`. Changes to either file invalidate confirmation. A manual installation with no receipt remains unmanaged.

For local diagnostics, run `pnpm doctor:agent` with Python 3.11 or later. This checks local files, not live client connections. To compare a running server, supply sanitized snapshots with `pnpm doctor:agent --tools-list tools.json --manifest manifest.json --profile full` (or `core`). Never include credentials or request headers.

</details>

<details>
<summary>Field values for MCP clients</summary>

The interface language does not change an agent's language, tool names, fields or stored values. Use the schema values rather than the translated labels:

| Field | English interface | MCP value |
| --- | --- | --- |
| Requirement `status` | Pending verification | `verifying` |
| Bug `status` | Pending verification | `pending_verify` |
| Requirement `priority` | P1 This release | `P1` |
| Bug `severity` | Critical | `critical` |
| Device in `projectTypes` | Android app / macOS app / Windows app | `安卓 APP` / `Mac 桌面端` / `Windows 桌面端` |

</details>

## Development

Use Node.js 22 and pnpm 12.8.1 to match the [desktop build workflow](.github/workflows/build-desktop.yml). Before installing, place the matching `@taokoplay/sdk-node` distribution at `../TaokoPlay-SDK/TaokoPlay-Node-SDK` relative to the repository root. The workflow lists the SDK repository and tag.

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Development uses a separate profile by default. Set `FISHBONE_DEV_PROFILE` to choose a different development directory. Run `pnpm typecheck`, `pnpm build` and `pnpm verify:i18n` to check a build. The native window test, `pnpm verify:i18n-native`, needs a graphical desktop.

<details>
<summary>Packaging and updates</summary>

Use `pnpm pack:mac`, `pnpm pack:win` or `pnpm pack:linux` for the target platform. Packages go to `release/`. Use `pnpm pack:dir` for an unpacked build. The `better-sqlite3` native module must match Electron's ABI.

Direct downloads use GitHub Releases for updates. Unsigned macOS builds link to the release page for manual installation. Store builds leave updates to the store.

</details>

[Architecture](docs/architecture.md) · [Task fields and attachments](docs/task-fields.md) · [Knowledge base](docs/knowledge-base.md) · [Build workflow](.github/workflows/build-desktop.yml)

<details>
<summary>Architecture and repository layout</summary>

Electron 39 runs the main process and exposes an allowlisted IPC API through `contextBridge`. The renderer uses React 19, TypeScript and Vite 6. The main process manages SQLite, vault access and the local MCP server.

| Directory | Responsibility |
|---|---|
| `src/main/` | Windows, storage, vaults, confirmations and MCP tools |
| `src/preload/` | The bridge between Electron and the renderer |
| `src/shared/` | Shared models, language preferences and API types |
| `src/renderer/` | React views, components, interface text and styles |

</details>

## Data and backups

Find the active database under **Settings → Storage**. Quit FishBone before backing up. Keep the application data folder (including `fishbone.sqlite`, attachments and preferences), your project folders and any separate Obsidian vaults. Copying only your project folder will not restore your tasks.

## FAQ

<details>
<summary>Project folders, Obsidian and attachments</summary>

**Why is there a hidden `.fishbone` folder in my project?** It holds the project identifier and icon. Keep it with the project when moving the folder.

**Do I have to move my vault?** No. Connect the existing folder. Install Obsidian to use **Open in Obsidian**. After creating a vault, you may need to restart Obsidian to refresh its list.

**Where do dropped images and videos go?** FishBone stores them in the current vault's `assets/` folder and adds a number if a filename is already taken.

</details>

## Contributing

Open an [issue](https://github.com/taokoplay/FishBone/issues) to discuss a change before submitting code. For bugs, include your operating system, FishBone version, steps to reproduce and expected result. Remove private data and tokens before sharing.

<details>
<summary>Roadmap</summary>

- [x] Track requirements and bugs, link them to releases and trace requirements back to ideas.
- [x] Review agent suggestions in a confirmation panel.
- [ ] Link vault documents and requirements in both directions.
- [ ] Filter by tags and frontmatter.
- [ ] Export project data as Markdown.
- [ ] Integrate Excalidraw canvases.

</details>

## License

The [MIT License](LICENSE) allows you to use, modify and distribute this software free of charge, including for commercial purposes. Include the copyright and permission notices in all copies or substantial portions of the software. The software is provided as is, without warranty.

Third-party dependencies and assets retain their own licenses. See the [models.dev notice](NOTICE-models-dev.md).

## Contact us

Get in touch about business partnerships, report a problem, or share a suggestion.

<table>
  <tr>
    <td align="center" valign="top" width="200">
      <a href="https://xhslink.com/o/2Ndj7ntL98l" title="Xiaohongshu (RedNote)">
        <img src="docs/contact/xiaohongshu.png" width="36" height="36" alt=""><br>
        RedNote
      </a>
    </td>
    <td align="center" valign="top" width="200">
      <a href="mailto:83125654@qq.com" title="83125654@qq.com">
        <img src="docs/contact/email.png" width="36" height="36" alt=""><br>
        Email
      </a>
    </td>
    <td align="center" valign="top" width="200">
      <a href="https://t.me/fishboneapp" title="Join the official FishBone group">
        <img src="docs/contact/telegram.png" width="36" height="36" alt=""><br>
        Telegram
      </a>
    </td>
  </tr>
</table>

**Follow updates to the Rust edition**: [taokoplay/fishbone-rust](https://github.com/taokoplay/fishbone-rust)
