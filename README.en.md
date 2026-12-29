<p align="center">
  <a href="README.md">简体中文</a> · <b>English</b>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/banner-dark-en.png">
      <img alt="FishBone: Project management for independent developers" src="docs/screenshots/banner-light-en.png" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest"><b>Download</b></a> ·
  <a href="#contact-us">Contact us</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#git-and-call-records">Git and call records</a> ·
  <a href="#optional-agent-access">MCP</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#license">License</a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest">
    <img alt="Latest release" src="https://img.shields.io/github/v/release/taokoplay/FishBone?label=release&sort=semver"></a>
  <img alt="Supported platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-6e6e73">
  <a href="https://www.electronjs.org/">
    <img alt="Electron 39" src="https://img.shields.io/badge/Electron-39-47848F?logo=electron&logoColor=white"></a>
  <a href="https://react.dev/">
    <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black"></a>
  <a href="https://github.com/WiseLibs/better-sqlite3">
    <img alt="SQLite" src="https://img.shields.io/badge/SQLite-better--sqlite3-003B57?logo=sqlite&logoColor=white"></a>
  <a href="LICENSE">
    <img alt="Source-available, non-commercial license" src="https://img.shields.io/badge/license-source--available-orange"></a>
</p>

FishBone is a desktop workspace for **independent developers**. Turn an idea into a requirement, track bugs, check Git activity across projects and write release notes from the tasks you shipped. Project data stays in a local SQLite database, and your notes stay in your own Obsidian vault. You can work offline or connect an agent over MCP.

<p align="center">
  <a href="docs/screenshots/dashboard-en.png">
    <img alt="FishBone dashboard showing today's tasks, release blockers and project progress" src="docs/screenshots/dashboard-en.png" width="100%">
  </a>
</p>

## Features

- **Projects.** Group projects by category, choose their target platforms and see today's tasks and release blockers across projects.
- **Ideas.** Save a thought before it belongs to a project. Find it by date or tag, then turn it into a requirement without losing the original note.
- **Requirements and bugs.** Filter by status, version or tag. Open a task to review its source, attachments, priority or severity.
- **Releases.** Group internal and beta builds under a version. Link tasks to a build and generate release notes from its changes.
- **Knowledge base.** Edit Markdown in place, follow `[[wiki links]]` and preview images, videos, HTML, PDF and Office files in your existing vault.
- **[Git and call records](#git-and-call-records).** Compare Git activity across repositories and check which actions came from the desktop app or an MCP client.
- **[Agent access](#optional-agent-access).** Start with read-only access. Review suggestions in a confirmation panel and control which files agents can read or change.
- **Global search.** Press `⌘K` on macOS to jump to a document, requirement, bug or release.
- **Appearance and language.** Switch between light and dark mode, resize the project sidebar and change the interface language without restarting.

## Screenshots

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

These three screenshots show the Simplified Chinese interface. The captions use the English menu names.

| Home → Code | Project overview → Code |
|---|---|
| Compare commits and lines added or deleted across projects. See which repositories have uncommitted changes. | Manage one project's repositories, check its code trends and switch between a 90-day and a one-year commit heatmap. |
| [![Git activity across projects, with a heatmap and repository table](docs/screenshots/code-overview.png)](docs/screenshots/code-overview.png) | [![Code trends and commit heatmap for the FishBone project](docs/screenshots/project-code.png)](docs/screenshots/project-code.png) |

**Home → Calls** shows call volume, success rate and average duration by date range and credential. Open **Details** to filter individual actions by project or action type. Clearing details leaves the totals intact.

[![Call records for the desktop app and MCP agents, grouped by domain, action and project](docs/screenshots/call-records.png)](docs/screenshots/call-records.png)

## Install

Choose the package for your platform from the [latest release](https://github.com/taokoplay/FishBone/releases/latest). It includes Electron and SQLite. You don't need to install Node.js or run a database server.

| Platform | Package | Start |
| --- | --- | --- |
| macOS | `.dmg` for Apple silicon or Intel | Open the disk image and drag FishBone into Applications. |
| Windows | `-x64-setup.exe`, portable `.exe` or `.zip` | Run the installer, or extract and run the portable build. |
| Linux | `.AppImage` | Make the downloaded file executable in its properties, then run it. |

English and Simplified Chinese are included in the same package. Chinese system locales default to Simplified Chinese; other locales default to English. To switch from Chinese, choose **设置 → 常规 → 应用语言 → English** (**Settings → General → App language**). The change applies immediately to all projects on this computer. It does not rename folders or translate your notes, tags or existing records.

## Your first project

1. Choose **New project**, enter a name, select at least one device and choose where to save the project.
2. Open **Tasks** to record a requirement or bug. Track priority, status, attachments and the release it belongs to.
3. Open **Releases** to plan a version, add builds and see which tasks shipped.
4. Connect a local vault under **Knowledge base** to search and work with your existing files. Use **Ideas** to collect notes before assigning them to a project.
5. Open **Overview → Code → Connect repositories** to add a local Git repository. Switch to **Home → Code** to compare activity across projects.

## Optional agent access

Under **Settings → Integrations → MCP & skills**, enable the local HTTP server and create a credential for each client. Claude Code, Codex, Cursor and DSH can share the same endpoint. Start with the **Core** profile and read-only access. Writes require permission both globally and on the credential. **Vault permissions** lets you restrict MCP access to individual files and folders.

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

The interface language does not change an agent's language, tool names, fields or stored values. Use the schema values rather than the translated labels:

| Field | English interface | MCP value |
| --- | --- | --- |
| Requirement `status` | Pending verification | `verifying` |
| Bug `status` | Pending verification | `pending_verify` |
| Requirement `priority` | P1 This release | `P1` |
| Bug `severity` | Critical | `critical` |
| Device in `projectTypes` | Android app / macOS app / Windows app | `安卓 APP` / `Mac 桌面端` / `Windows 桌面端` |

## Data and backups

See **Settings → Storage** for the active database path. Before backing up, quit FishBone. Keep the application data folder (including `fishbone.sqlite`, attachments and preferences), your project folders and your vaults together. A project’s `.fishbone/project.json` identifies the folder; it is not a substitute for a database backup.

## Development

Use Node.js 22 and pnpm 12.8.1 to match the [desktop build workflow](.github/workflows/build-desktop.yml). Before installing, place the matching `@taokoplay/sdk-node` distribution at `../TaokoPlay-SDK/TaokoPlay-Node-SDK` relative to the repository root. The workflow lists the SDK repository and tag.

```bash
pnpm install
pnpm dev
```

Development uses a separate profile by default. Set `FISHBONE_DEV_PROFILE` to choose a different development directory. Run `pnpm typecheck`, `pnpm build` and `pnpm verify:i18n` to check a build. The native window test, `pnpm verify:i18n-native`, needs a graphical desktop.

<details>
<summary>Packaging and updates</summary>

Use `pnpm pack:mac`, `pnpm pack:win` or `pnpm pack:linux` for the target platform. Packages go to `release/`. Use `pnpm pack:dir` for an unpacked build. The `better-sqlite3` native module must match Electron's ABI.

Direct downloads use GitHub Releases for updates. Unsigned macOS builds link to the release page for manual installation. Store builds leave updates to the store.

</details>

## Architecture

Electron 39 runs the main process and exposes an allowlisted IPC API through `contextBridge`. The renderer uses React 19, TypeScript and Vite 6. The main process manages SQLite, vault access and the local MCP server.

| Directory | Responsibility |
|---|---|
| `src/main/` | Windows, storage, vaults, confirmations and MCP tools |
| `src/preload/` | The bridge between Electron and the renderer |
| `src/shared/` | Shared models, language preferences and API types |
| `src/renderer/` | React views, components, interface text and styles |

Further reading in Chinese: [Architecture](docs/architecture.md), [task fields and attachments](docs/task-fields.md) and [knowledge base](docs/knowledge-base.md).

## FAQ

**Why is there a hidden `.fishbone` folder in my project?** It holds the project identifier and icon. Keep it with the project when moving the folder.

**Do I have to move my vault?** No. Connect the existing folder. Install Obsidian to use **Open in Obsidian**. After creating a vault, you may need to restart Obsidian to refresh its list.

**Where do dropped images and videos go?** FishBone stores them in the current vault's `assets/` folder and adds a number if a filename is already taken.

## Roadmap

- [x] Track requirements and bugs, link them to releases and trace requirements back to ideas.
- [x] Review agent suggestions in a confirmation panel.
- [ ] Link vault documents and requirements in both directions.
- [ ] Filter by tags and frontmatter.
- [ ] Export project data as Markdown.
- [ ] Integrate Excalidraw canvases.

## Contributing

Open an [issue](https://github.com/taokoplay/FishBone/issues) to report a problem or discuss a change before submitting code. Contributions are distributed under the same non-commercial license.

## License

FishBone is **source-available**, not OSI-approved open source. The [FishBone Non-Commercial License v1.0](LICENSE) permits non-commercial use, modification and redistribution with the copyright notice and license intact. Commercial use requires prior written permission from the copyright holder.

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

**Native Rust version of FishBone (in development)**: [taokoplay/fishbone-rust](https://github.com/taokoplay/fishbone-rust)
