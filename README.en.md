# FishBone

English · [简体中文](README.md) · [Download FishBone](https://github.com/taokoplay/FishBone/releases/latest)

FishBone is a desktop workspace for independent developers. Keep requirements, bugs, ideas, releases and an Obsidian vault together, with project data in a local SQLite database. You can use the workspace offline without setting up a server.

![FishBone dashboard in English](docs/screenshots/dashboard-en.png)

## Install

Choose the asset for your platform on the [releases page](https://github.com/taokoplay/FishBone/releases). Only download builds you trust. Packaged builds include the desktop runtime and database.

| Platform | Package | Start |
| --- | --- | --- |
| macOS | `.dmg` for Apple silicon or Intel | Open the disk image and drag FishBone into Applications. |
| Windows | `-x64-setup.exe`, portable `.exe` or `.zip` | Run the installer, or extract and run the portable build. |
| Linux | `.AppImage` | Make the downloaded file executable in its properties, then run it. |

The current source supports English and Simplified Chinese. Earlier release builds may not include the language menu. By default, Chinese system locales use Simplified Chinese and other locales use English. Switch under **Settings → General → App language** (设置 → 常规 → 应用语言). This preference applies to all projects on this computer. It does not rename folders, modify your notes or translate existing records.

## Your first project

1. Choose **New project**, enter a name, select at least one device and choose where to save the project.
2. Open **Tasks** to record a requirement or bug. Track priority, status, attachments and the release it belongs to.
3. Open **Releases** to plan a version, add builds and see which tasks shipped.
4. Connect a local vault under **Knowledge base** to search and work with your existing files. Use **Ideas** to collect notes before assigning them to a project.

## Optional agent access

Under **Settings → MCP & skills**, configure the local HTTP endpoint and a credential for each client. Start with read-only access and the Core tool profile. Only enable writes when needed. Connection instructions contain a bearer token. Treat them as a password and never include them in issues or screenshots. The interface language does not change tool names, request fields, storage values or an agent’s own language.

Restart FishBone after upgrading to load the new MCP server. A read-only check looks for matching skill copies when the app version or bundled entry changes. Use **Overview → Check compatibility** to check again. **Update all** skips customized or unverified copies. Reconnect MCP and start a new session in the clients listed after the update. You can keep the same address and credentials unless they changed.

**Repair receipt** is available only when the entry matches the bundled content and an existing receipt for the same skill is out of sync. Confirming updates only `.fishbone-skill.json`, not `SKILL.md`. Changes to either file invalidate confirmation. A manual installation with no receipt remains unmanaged.

When calling a tool, use the values from its schema, not the translated labels. For example, both requirements and bugs can be pending verification, but their `status` values differ:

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

Use Node.js and pnpm 12 with the local `@taokoplay/sdk-node` dependency available at the path specified by `package.json`. Run `pnpm install`, then `pnpm dev`. Development uses its own profile by default. Run `pnpm typecheck`, `pnpm build` and `pnpm verify:i18n` to check a build. The native window test, `pnpm verify:i18n-native`, needs a graphical desktop.

## License

FishBone is source-available under the [FishBone Non-Commercial License v1.0](LICENSE). Keep the copyright notice and license intact. Commercial use requires prior written permission from the copyright holder. Contact [83125654@qq.com](mailto:83125654@qq.com) for licensing.
