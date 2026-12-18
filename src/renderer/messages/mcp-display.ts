/** 设置页 MCP 清单的英文展示文案；只按稳定标识映射，不修改协议定义或存量数据。 */
import { getLocale } from '../i18n'

/** 分组 ID 对应的英文标签；未知分组由调用方原文兜底。 */
const groupLabels: Readonly<Record<string, string>> = {
  "basic": "General",
  "knowledge": "Knowledge base",
  "tasks": "Requirements / Bugs",
  "inspirations": "Ideas",
  "versions": "Versions & releases",
  "capture": "Capture confirmation"
}

/** 工具及顶层参数的静态英文说明；同名参数按工具区分，保留默认值和提交条件。 */
const toolDisplay: Readonly<Record<string, {
  readonly summary: string
  readonly params: Readonly<Record<string, string>>
}>> = {
  "list_inspirations": {
    "summary": "List saved ideas with project, status, tag, date, and keyword filters.",
    "params": {
      "project": "Project name or ID.",
      "unassigned": "When true, list only ideas that are not assigned to a project.",
      "status": "Idea status: storage (saved), adopted, or dropped.",
      "tag": "Filter by one exact tag; an optional # prefix is accepted.",
      "query": "Filter idea content by keyword, ignoring case.",
      "date": "Filter by desktop calendar date (YYYY-MM-DD, local time zone).",
      "requirementId": "Target requirement ID from list_tasks.",
      "limit": "Number of results; defaults to 30, maximum 100.",
      "offset": "Number of filtered results to skip; defaults to 0."
    }
  },
  "get_inspiration": {
    "summary": "Read an idea, including its project, status, linked requirement, and attachments.",
    "params": {
      "id": "Idea ID from list_inspirations.",
      "project": "Project name or ID."
    }
  },
  "create_inspiration": {
    "summary": "Save an idea for later, optionally under a project. Add any images as attachments after saving.",
    "params": {
      "content": "Idea content; may include inline #tags.",
      "source": "Idea source, such as user feedback.",
      "status": "Idea status: storage (saved), adopted, or dropped.",
      "tags": "Replacement tag list; if omitted, extract #tags from the new content.",
      "icon": "Tabler icon name.",
      "project": "Project name or ID.",
      "occurredAt": "Archive date and time in ISO format; defaults to now. A value without a time zone uses local time."
    }
  },
  "update_inspiration": {
    "summary": "Update an idea's content, tags, icon, status, or project. Ideas linked to requirements remain adopted.",
    "params": {
      "id": "Idea ID from list_inspirations.",
      "project": "Project name or ID.",
      "content": "Idea content; may include inline #tags.",
      "source": "Idea source, such as user feedback.",
      "status": "Idea status: storage (saved), adopted, or dropped.",
      "tags": "Replacement tag list; if omitted, extract #tags from the new content.",
      "icon": "Tabler icon name.",
      "targetProject": "New project name or ID; an empty string moves the idea to the global pool."
    }
  },
  "link_inspiration": {
    "summary": "Link an idea to a requirement and mark it adopted; global ideas move into the requirement's project.",
    "params": {
      "id": "Idea ID from list_inspirations.",
      "project": "Project name or ID.",
      "requirementId": "Target requirement ID from list_tasks."
    }
  },
  "unlink_inspiration": {
    "summary": "Unlink an idea from its requirement while retaining its current project and status.",
    "params": {
      "id": "Idea ID from list_inspirations.",
      "project": "Project name or ID."
    }
  },
  "adopt_inspiration": {
    "summary": "Mark an idea as adopted, optionally linking it to an existing requirement.",
    "params": {
      "id": "Idea ID from list_inspirations.",
      "project": "Project name or ID.",
      "requirementId": "Target requirement ID from list_tasks."
    }
  },
  "delete_inspiration": {
    "summary": "Permanently delete an idea.",
    "params": {
      "id": "Idea ID from list_inspirations.",
      "project": "Project name or ID."
    }
  },
  "list_versions": {
    "summary": "List project versions with release records, notes, and linked requirement and bug counts.",
    "params": {
      "project": "Project name or ID.",
      "tab": "Status tab: all, open (in progress), released, or deprecated.",
      "status": "Version status: planning, developing, testing (test build available), released, or deprecated. Use released only after the user confirms publication.",
      "query": "Search version numbers or release notes.",
      "requirementId": "Only versions linked to this requirement ID.",
      "bugId": "Only versions linked to this bug ID.",
      "sort": "Sort by version (default, descending version number), created_desc (newest first), or created_asc (oldest first)."
    }
  },
  "get_version": {
    "summary": "Read a version's details, release notes, and publication records.",
    "params": {
      "project": "Project name or ID.",
      "versionId": "Version container ID from list_versions."
    }
  },
  "create_version": {
    "summary": "Create a planned version only when opening a new version. Check list_versions first, reuse existing versions, and link the relevant tasks; use add_version_build for builds.",
    "params": {
      "project": "Project name or ID.",
      "version": "Three-part version number, such as 0.2.0; an optional v prefix is accepted.",
      "notes": "Human-readable Markdown release notes: one overview sentence plus additions, improvements, and fixes. Avoid raw document dumps, build tables, HTML, or review logs; an empty string clears the notes.",
      "plannedAt": "Planned release date in ISO 8601 format; keep it separate from the actual releaseAt date.",
      "downloadUrl": "Download URL or local file path; an empty string clears it.",
      "channelType": "Distribution channel, such as App Store, TestFlight, or direct download; an empty string clears it.",
      "deviceTypes": "Device types supported by the project; multiple values are allowed. An empty array clears the selection.",
      "deviceType": "Legacy single device type; prefer deviceTypes. An empty string clears it."
    }
  },
  "update_version": {
    "summary": "Update supplied version fields. Mark a version released only after publication, with its actual releaseAt date.",
    "params": {
      "project": "Project name or ID.",
      "versionId": "Version container ID from list_versions.",
      "version": "Three-part version number, such as 0.2.0; an optional v prefix is accepted.",
      "status": "Version status: planning, developing, testing (test build available), released, or deprecated. Use released only after the user confirms publication.",
      "plannedAt": "Planned release date in ISO 8601 format; keep it separate from the actual releaseAt date.",
      "releaseAt": "Actual release date in ISO 8601 format. Set it together with status=released after publication. If omitted, the current time is filled in when needed; an existing date is retained unless explicitly replaced.",
      "notes": "Human-readable Markdown release notes: one overview sentence plus additions, improvements, and fixes. Avoid raw document dumps, build tables, HTML, or review logs; an empty string clears the notes.",
      "downloadUrl": "Download URL or local file path; an empty string clears it.",
      "channelType": "Distribution channel, such as App Store, TestFlight, or direct download; an empty string clears it.",
      "deviceTypes": "Device types supported by the project; multiple values are allowed. An empty array clears the selection.",
      "deviceType": "Legacy single device type; prefer deviceTypes. An empty string clears it."
    }
  },
  "delete_version": {
    "summary": "Delete a version and its release records; return linked requirements and bugs to the unassigned pool.",
    "params": {
      "project": "Project name or ID.",
      "versionId": "Version container ID from list_versions."
    }
  },
  "add_version_build": {
    "summary": "Add an internal, beta, or production release record with notes, publication time, and download location; link the included tasks to the build.",
    "params": {
      "project": "Project name or ID.",
      "versionId": "Version container ID from list_versions.",
      "kind": "Release type: internal (internal testing), beta (public testing), or production.",
      "buildNumber": "Build number; must be unique within the version.",
      "releasedAt": "Actual build publication time in ISO 8601 format; defaults to now when omitted.",
      "status": "Version status: planning, developing, testing (test build available), released, or deprecated. Use released only after the user confirms publication.",
      "notes": "Human-readable Markdown release notes: one overview sentence plus additions, improvements, and fixes. Avoid raw document dumps, build tables, HTML, or review logs; an empty string clears the notes.",
      "downloadUrl": "Download URL or local file path; an empty string clears it.",
      "channelType": "Distribution channel, such as App Store, TestFlight, or direct download; an empty string clears it.",
      "deviceTypes": "Device types supported by the project; multiple values are allowed. An empty array clears the selection.",
      "deviceType": "Legacy single device type; prefer deviceTypes. An empty string clears it."
    }
  },
  "update_version_build": {
    "summary": "Update a release record's type, build number, status, publication time, notes, download location, or parent version.",
    "params": {
      "project": "Project name or ID.",
      "buildId": "Release record ID from list_versions or get_version.",
      "versionId": "Version container ID from list_versions.",
      "kind": "Release type: internal (internal testing), beta (public testing), or production.",
      "buildNumber": "Build number; must be unique within the version.",
      "releasedAt": "Actual release date in ISO 8601 format. Set it together with status=released after publication. If omitted, the current time is filled in when needed; an existing date is retained unless explicitly replaced.",
      "status": "Version status: planning, developing, testing (test build available), released, or deprecated. Use released only after the user confirms publication.",
      "notes": "Human-readable Markdown release notes: one overview sentence plus additions, improvements, and fixes. Avoid raw document dumps, build tables, HTML, or review logs; an empty string clears the notes.",
      "downloadUrl": "Download URL or local file path; an empty string clears it.",
      "channelType": "Distribution channel, such as App Store, TestFlight, or direct download; an empty string clears it.",
      "deviceTypes": "Device types supported by the project; multiple values are allowed. An empty array clears the selection.",
      "deviceType": "Legacy single device type; prefer deviceTypes. An empty string clears it."
    }
  },
  "delete_version_build": {
    "summary": "Delete a release record from a version.",
    "params": {
      "project": "Project name or ID.",
      "buildId": "Release record ID from list_versions or get_version."
    }
  },
  "list_version_scope": {
    "summary": "List the requirements and bugs assigned to a version, optionally limited to one release record.",
    "params": {
      "project": "Project name or ID.",
      "versionId": "Version container ID from list_versions.",
      "buildId": "Release record ID from list_versions or get_version."
    }
  },
  "link_build_items": {
    "summary": "Link requirements and bugs in the same project to a release record and its version; null removes both links.",
    "params": {
      "project": "Project name or ID.",
      "buildId": "Release record ID; null removes both the release-record and version links.",
      "requirementIds": "Requirement IDs to operate on, from list_tasks.",
      "bugIds": "Bug IDs to operate on, from list_tasks."
    }
  },
  "transfer_version_items": {
    "summary": "Move requirements and bugs to another version in the same project, or return them to the unassigned pool.",
    "params": {
      "project": "Project name or ID.",
      "targetVersionId": "Target version container ID; null returns the items to the unassigned pool.",
      "requirementIds": "Requirement IDs to operate on, from list_tasks.",
      "bugIds": "Bug IDs to operate on, from list_tasks."
    }
  },
  "generate_version_changelog": {
    "summary": "Draft additions, improvements, and fixes from the version scope; save with update_version if needed.",
    "params": {
      "project": "Project name or ID.",
      "versionId": "Version container ID from list_versions."
    }
  },
  "get_version_copy": {
    "summary": "Read a version's App Store copy: the Chinese source plus each supported target language's translation and state. Only versions with iOS. Read it before translating to get the sourceHash and target locale.",
    "params": {
      "project": "Project name or ID.",
      "versionId": "Version container ID from list_versions."
    }
  },
  "list_version_copy_tasks": {
    "summary": "List version-level App Store copy tasks that need translation, one per version and target language: iOS, Chinese notes present, and the project language missing or stale. auto=false means a human-edited translation that should not be auto-overwritten.",
    "params": {
      "project": "Project name or ID."
    }
  },
  "save_version_copy": {
    "summary": "Save a version-level App Store translation for one project-supported target language, using the locale and sourceHash from get_version_copy or list_version_copy_tasks.",
    "params": {
      "project": "Project name or ID.",
      "versionId": "Version container ID from list_versions.",
      "text": "Translation for the target locale: plain text that can be pasted into App Store Connect (no Markdown headings); at most 4000 characters.",
      "sourceHash": "Current Chinese source hash returned by get_version_copy or list_version_copy_tasks; pass it back unchanged.",
      "edited": "Set true only for a human-written edit; later source changes will not auto-overwrite it.",
      "locale": "Target language shortcode (required, e.g. en-US, ja, zh-Hant): must be in the project's supported languages and returned by get_version_copy/list_version_copy_tasks; not the Chinese source zh-Hans.",
      "field": "Copy field; only whatsNew is supported for now (optional)."
    }
  },
  "add_attachment": {
    "summary": "Attach a screenshot, recording, design, or log to a saved idea, requirement, or bug. Prefer an absolute local path; maximum 20 MiB.",
    "params": {
      "kind": "Record type: inspiration, requirement, or bug.",
      "id": "Saved record ID from list_inspirations or list_tasks.",
      "project": "Project name or ID of the record; an empty string is allowed only for a global idea without a project.",
      "fileName": "Display filename without a path; inferred from filePath if omitted. Supported formats: png, jpg, jpeg, gif, webp, heic, heif, avif, bmp, mp4, mov, m4v, webm, mkv, ogv, mp3, m4a, wav, aac, pdf.",
      "filePath": "Absolute local file path visible to the agent and read directly by FishBone. Supply either filePath or dataBase64.",
      "dataBase64": "Standard Base64 file content without a data URL prefix; maximum 20 MiB per file. Supply instead of filePath only when no local path is available."
    }
  },
  "remove_attachment": {
    "summary": "Remove an attachment reference while retaining the disk file and other records' references.",
    "params": {
      "kind": "Record type: inspiration, requirement, or bug.",
      "id": "Saved record ID from list_inspirations or list_tasks.",
      "project": "Project name or ID of the record; an empty string is allowed only for a global idea without a project.",
      "attachmentId": "Attachment ID on this record, from get_task or get_inspiration."
    }
  },
  "list_projects": {
    "summary": "List project IDs, names, categories, supported devices, and descriptions. Local paths are not returned.",
    "params": {}
  },
  "get_project_context": {
    "summary": "Read project background, task counts, version summaries, and knowledge base overview; use list_tasks or search_knowledge for content.",
    "params": {
      "project": "Project ID or unique name; no default project is selected automatically."
    }
  },
  "create_project": {
    "summary": "Create a project with optional description, category, and supported devices. Use default storage unless a folder is specified; link the knowledge base in the app.",
    "params": {
      "name": "Project name (required).",
      "description": "Project description.",
      "category": "Project category as free text; created automatically if it does not exist.",
      "directory": "Project folder, only when explicitly specified by the user. Otherwise, use a project folder under the current default storage directory.",
      "types": "Supported device types; at least one is recommended. Version device types must come from this selection.",
      "languages": "Supported App Store languages (Apple locale shortcodes such as zh-Hans, en-US, ja); drives the version content language dropdown and translation target languages."
    }
  },
  "update_project": {
    "summary": "Update supplied project fields, icon, or metadata. Folder and knowledge base bindings are managed in the app.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "name": "New project name; omitted fields remain unchanged.",
      "description": "New project description; omitted fields remain unchanged.",
      "category": "New project category; omit to keep it, or use an empty string to clear it.",
      "types": "New supported device types; omit to keep them, or use [] to clear them.",
      "languages": "New supported languages (Apple App Store locale shortcodes); omit to keep them or use [] to clear them. Determines the version content language dropdown and translation targets.",
      "icon": "Project icon as a data:image/...;base64,... URL; an empty string removes it.",
      "meta": "Replace all project metadata. A string value is a property such as website; an object of string values is a group such as Server information. One nesting level only. Use {} to clear it; empty keys and values are ignored.",
      "memory": "Project memory (Markdown): coding conventions, knowledge index, and so on; replaces the entire text. An empty string clears it."
    }
  },
  "get_skill_manifest": {
    "summary": "Read FishBone and bundled skill versions, content fingerprints, and installation metadata before installing or upgrading skills.",
    "params": {}
  },
  "get_organization_rules": {
    "summary": "Read document placement rules, folder creation policy, and visible knowledge base groups before organizing documents.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base."
    }
  },
  "get_document_guide": {
    "summary": "Read general writing rules or database/API documentation templates before writing knowledge base documents.",
    "params": {
      "type": "Document guide type: general (default), database, or api."
    }
  },
  "audit_documents": {
    "summary": "Scan documents for missing metadata, tables, empty content, staleness, duplicate headings, and broken wiki links without changing files.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "staleDays": "Days since the last verification before a document is considered stale; defaults to 180.",
      "limit": "Maximum number of documents to scan; defaults to 200."
    }
  },
  "list_documents": {
    "summary": "List the accessible knowledge base directory; writable=false means MCP cannot write the item.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base."
    }
  },
  "read_document": {
    "summary": "Read a document in full or by source-line range, optionally checking its revision. Read-locked files are treated as absent.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "path": "Document path relative to this project's knowledge base root.",
      "offset": "First source line to read, inclusive and starting at 1. If only limit is supplied, start at line 1.",
      "limit": "Maximum lines to read; if only offset is supplied, read at most 200 lines.",
      "expectedRevision": "Optional document revision; a changed revision returns revision_conflict and requires locating the content again."
    }
  },
  "search_documents": {
    "summary": "Find case-insensitive literal text in readable Markdown documents; returns at most 30 documents.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "query": "Search keyword."
    }
  },
  "search_knowledge": {
    "summary": "Search readable knowledge base passages by topic and return paths, heading chains, source-line ranges, snippets, and revisions.",
    "params": {
      "project": "Project name or ID; search only this project. Defaults to the first project with a linked knowledge base.",
      "query": "Topic, question, or keywords to search for; maximum 256 characters.",
      "limit": "Maximum matching passages; defaults to 8."
    }
  },
  "knowledge_index_status": {
    "summary": "Read indexing mode and readable document and passage counts; scan mode searches source text on demand.",
    "params": {
      "project": "Project name or ID; search only this project. Defaults to the first project with a linked knowledge base."
    }
  },
  "outline_document": {
    "summary": "Read a document's heading levels, text, anchors, source-line numbers, and revision.",
    "params": {
      "project": "Project name or ID; search only this project. Defaults to the first project with a linked knowledge base.",
      "path": "Document path relative to this project's knowledge base root."
    }
  },
  "create_folder": {
    "summary": "Create a knowledge base folder after checking organization rules; write-locked targets reject creation.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "path": "Folder path relative to the knowledge base root; nested folders are supported."
    }
  },
  "create_document": {
    "summary": "Create a knowledge base document after checking organization rules and the directory; use only when the user requests saving a document.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "path": "Path relative to the knowledge base root; follow the organization rules for group folders.",
      "content": "Document content."
    }
  },
  "write_document": {
    "summary": "Replace an entire document, optionally checking its revision. Write-locked documents reject writes; use append_to_document to retain existing text.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "path": "Path relative to the knowledge base root.",
      "content": "Document content.",
      "expectedRevision": "Optional revision from read_document; reject the write if the on-disk revision has changed to prevent overwriting concurrent edits."
    }
  },
  "append_to_document": {
    "summary": "Append content to a document with automatic blank-line separation; write-locked documents reject writes.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "path": "Path relative to the knowledge base root.",
      "content": "Document content."
    }
  },
  "move_document": {
    "summary": "Move a document or folder to an appropriate knowledge base group. Check locks and present a move plan before a batch move.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "from": "Source document or folder path.",
      "to": "Destination folder (keeps the original filename), or a complete destination path."
    }
  },
  "delete_document": {
    "summary": "Move a document or folder to the vault's .trash for recovery, only when deletion is requested. Locked content prevents deletion.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "path": "Document or folder path relative to the knowledge base root."
    }
  },
  "sync_database_design": {
    "summary": "Save database structure as DBML for table and relationship views. Read migrations, ORM models, or SQL first; preserve existing handwritten DBML notes.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "name": "Database name and filename without an extension; defaults to schema. Use one .dbml file per database and different names for multiple databases.",
      "path": "Optional .dbml path relative to the knowledge base root. Otherwise, use get_organization_rules for the folder and name for the filename.",
      "dbml": "Complete DBML text. For an existing .dbml file, read it first, edit Table/Ref declarations, and send the complete text back to preserve handwritten notes.",
      "tables": "Required when dbml is omitted. Table objects contain schema?, name, alias?, note?, columns, indexes?, and foreignKeys?. Columns: name, type, primaryKey?, notNull?, unique?, increment?, default?, note?. Indexes: name?, columns, unique?. Foreign keys: column or columns, refTable, refColumn or refColumns, onDelete?, onUpdate?. Schema defaults to public; preserve dialect-specific types. In notes, use → table.column for links and nested bullet lines (- key: type // description) or {a,b} for expandable JSON fields; describe every nested object key.",
      "dialect": "Optional database dialect, such as sqlite, mysql, or postgresql; displayed as Project.database_type.",
      "note": "Optional database-wide description, stored in Project.Note.",
      "tableGroups": "Optional table groups: [{ name, color?, tables: string[] }]. Group names containing Chinese characters are quoted automatically."
    }
  },
  "sync_api_design": {
    "summary": "Save an OpenAPI/Swagger document or endpoint definitions to the knowledge base for API browsing; the same path is replaced on repeat calls.",
    "params": {
      "project": "Project ID or unique name; required for writes with multiple projects. Reads default to the first project with a linked knowledge base.",
      "name": "Optional filename prefix; defaults to openapi and is saved as <name>.openapi.yaml.",
      "path": "Optional target path relative to the knowledge base root (.yaml, .yml, or .json); otherwise, use get_organization_rules.",
      "openapi": "Complete OpenAPI 3.x or Swagger 2.0 document in JSON or YAML; supply either openapi or endpoints. JSON is serialized and YAML is preserved as supplied.",
      "endpoints": "Alternative to openapi: [{ method, path, summary?, description?, tags?, params?, body?, responses? }], saved as OpenAPI 3.0. Each body.fields or responses[].fields entry supports name, type?, required?, description?, and recursive children? for object or array<object> fields.",
      "title": "Document title when using endpoints; defaults to the project name.",
      "version": "Document version when using endpoints; defaults to 1.0.0.",
      "baseUrl": "Server base URL (servers[0].url) when using endpoints."
    }
  },
  "get_task_field_guide": {
    "summary": "Read task field rules, relationships, and feedback templates before creating requirements or bugs.",
    "params": {}
  },
  "list_tasks": {
    "summary": "List requirements and bugs with keyword, status, version, tag, and other filters; read individual details with get_task.",
    "params": {
      "project": "Project name or ID from list_projects; task lists default to the first project when omitted.",
      "kind": "Task type: requirement or bug; plural forms and Chinese aliases are also accepted.",
      "query": "Search task titles, ignoring case.",
      "status": "Requirement status: inbox/evaluating/planned/doing/verifying/done/dropped. Bug status: open/in_progress/pending_verify/verified/cannot_repro/wontfix. Chinese aliases are accepted.",
      "category": "Project task category as free text.",
      "tag": "Filter by one exact tag.",
      "projectType": "Filter by device type.",
      "version": "Filter by assigned version or bug fix version; an optional v prefix is accepted.",
      "versionId": "Version container ID in the same project, from list_versions; null or an empty string means no version.",
      "buildId": "Release record ID in the same project, from list_versions; null or an empty string means no test build.",
      "priority": "Requirements only: priority P0/P1/P2/P3; Chinese priority aliases are accepted.",
      "severity": "Bugs only: severity blocker/critical/major/minor; Chinese severity aliases are accepted.",
      "hasInspiration": "Requirements only: filter by whether an idea is linked.",
      "sort": "Sort by update time; defaults to updated_desc.",
      "limit": "Maximum number of results on this page; returns all matching items if omitted.",
      "offset": "Number of sorted results to skip; defaults to 0."
    }
  },
  "get_task": {
    "summary": "Read all task fields, version and build links, linked ideas, and attachment metadata; use it to verify task writes.",
    "params": {
      "id": "Task ID from list_tasks."
    }
  },
  "create_task": {
    "summary": "Create a requirement or bug after reading get_task_field_guide and checking list_tasks for duplicates. Read it back with get_task and attach any supplied media.",
    "params": {
      "project": "Project name or ID from list_projects; task lists default to the first project when omitted.",
      "kind": "Task type: requirement or bug; plural forms and Chinese aliases are also accepted.",
      "title": "Task title (required when creating); preferably no more than 30 characters. Describe a capability for requirements, or the triggering condition and symptom for bugs.",
      "description": "Detailed Markdown description; see get_task_field_guide for field separation and formatting.",
      "status": "Requirement status: inbox/evaluating/planned/doing/verifying/done/dropped. Bug status: open/in_progress/pending_verify/verified/cannot_repro/wontfix. Chinese aliases are accepted.",
      "category": "Project task category as free text.",
      "tags": "Tag array; [] clears all tags.",
      "source": "Feedback source, such as an App Store review, interview, or self-test.",
      "contact": "Contact account or email address; a nickname may be included alongside the account.",
      "priority": "Requirements only: priority P0/P1/P2/P3; Chinese priority aliases are accepted.",
      "severity": "Bugs only: severity blocker/critical/major/minor; Chinese severity aliases are accepted.",
      "projectTypes": "Device types from the project's supported-device selection; [] clears the selection.",
      "version": "Version number in the same project, such as v0.2.0; an empty string clears it. Do not combine with versionId.",
      "versionId": "Version container ID in the same project, from list_versions; null or an empty string means no version.",
      "buildId": "Release record ID in the same project, from list_versions; null or an empty string means no test build. An ID alone also assigns its version; null alone preserves the version.",
      "inspirationIds": "Requirements only: complete list of idea IDs from list_inspirations. Linking marks ideas as adopted; [] removes all links; omit to preserve them.",
      "acceptance": "Independently verifiable acceptance criteria.",
      "fixVersion": "Bugs only: fix-version text, independent of version-container and release-record links.",
      "reproRate": "Bugs only: reproduction frequency always/high/low/once; Chinese aliases are accepted. An empty string clears it.",
      "environment": "Bugs only: runtime environment or reproduction context; list device, OS, version, and network on separate lines.",
      "reproSteps": "Bugs only: numbered reproduction steps, one step per line.",
      "expected": "Bugs only: expected result.",
      "actual": "Bugs only: actual result.",
      "closeReason": "Bugs only: reason for closing.",
      "raw": "Create only: if description is omitted, save the complete original feedback unchanged as description. A title is still required."
    }
  },
  "update_task": {
    "summary": "Update only supplied task fields. Advance status only with evidence such as user acceptance, a published build, or test results.",
    "params": {
      "id": "Task ID from list_tasks.",
      "title": "Task title (required when creating); preferably no more than 30 characters. Describe a capability for requirements, or the triggering condition and symptom for bugs.",
      "description": "Detailed Markdown description; see get_task_field_guide for field separation and formatting.",
      "status": "Requirement status: inbox/evaluating/planned/doing/verifying/done/dropped. Bug status: open/in_progress/pending_verify/verified/cannot_repro/wontfix. Chinese aliases are accepted.",
      "category": "Project task category as free text.",
      "tags": "Tag array; [] clears all tags.",
      "source": "Feedback source, such as an App Store review, interview, or self-test.",
      "contact": "Contact account or email address; a nickname may be included alongside the account.",
      "priority": "Requirements only: priority P0/P1/P2/P3; Chinese priority aliases are accepted.",
      "severity": "Bugs only: severity blocker/critical/major/minor; Chinese severity aliases are accepted.",
      "projectTypes": "Device types from the project's supported-device selection; [] clears the selection.",
      "version": "Version number in the same project, such as v0.2.0; an empty string clears it. Do not combine with versionId.",
      "versionId": "Version container ID in the same project, from list_versions; null or an empty string means no version.",
      "buildId": "Release record ID in the same project, from list_versions; null or an empty string means no test build. An ID alone also assigns its version; null alone preserves the version.",
      "inspirationIds": "Requirements only: complete list of idea IDs from list_inspirations. Linking marks ideas as adopted; [] removes all links; omit to preserve them.",
      "acceptance": "Independently verifiable acceptance criteria.",
      "fixVersion": "Bugs only: fix-version text, independent of version-container and release-record links.",
      "reproRate": "Bugs only: reproduction frequency always/high/low/once; Chinese aliases are accepted. An empty string clears it.",
      "environment": "Bugs only: runtime environment or reproduction context; list device, OS, version, and network on separate lines.",
      "reproSteps": "Bugs only: numbered reproduction steps, one step per line.",
      "expected": "Bugs only: expected result.",
      "actual": "Bugs only: actual result.",
      "closeReason": "Bugs only: reason for closing.",
      "expectedStatus": "Optional current status from get_task; reject the update if it no longer matches to protect concurrent status changes."
    }
  },
  "batch_update_tasks": {
    "summary": "Preview batch changes to task status, category, requirement priority, or bug severity. After user confirmation, commit with the same credential, original arguments, and preview token; conflicts cancel the whole batch.",
    "params": {
      "project": "Project ID returned by list_projects; project names are not accepted.",
      "mode": "Defaults to preview (also available with read-only access). Write only with explicit commit after user confirmation.",
      "previewToken": "Commit only: single-use token returned by preview; valid for 10 minutes.",
      "items": "1–20 items with unique task IDs. Each item must specify at least one changed field; include expectedStatus when known."
    }
  },
  "delete_task": {
    "summary": "Delete a requirement or bug only when requested; deleting a requirement removes its idea links.",
    "params": {
      "id": "Task ID from list_tasks."
    }
  },
  "propose_capture": {
    "summary": "Submit a requirement, bug, idea, or document to the confirmation popup. Auto-confirmation follows settings (default 5 seconds); check get_proposal_status and do not submit duplicates.",
    "params": {
      "kind": "Capture type: requirement, bug, inspiration, or document.",
      "title": "Title, preferably no more than 30 characters: a verb and capability for requirements, or a condition and symptom for bugs.",
      "summary": "2–5 sentences covering context, conclusion, and acceptance criteria; for bugs, include the symptom, reproduction, and expected behavior.",
      "project": "Target project ID or unique name; may be omitted when there is only one project.",
      "docGroup": "Documents only: knowledge base group name; defaults to the requirements-description group.",
      "priority": "Requirements only: priority.",
      "severity": "Bugs only: severity.",
      "repro": "Bugs only: numbered reproduction steps, one step per line.",
      "environment": "Bugs only: runtime environment; list device, OS, version, and network on separate lines.",
      "acceptance": "Requirements only: independently verifiable acceptance criteria.",
      "source": "Submitter name; the MCP credential name takes precedence. Used only when no credential name is available.",
      "sessionKey": "Submitter session identifier."
    }
  },
  "propose_close": {
    "summary": "Propose closing a completed or dropped task. Status changes only after manual confirmation; prefer taskId or a unique query, then check get_proposal_status.",
    "params": {
      "taskId": "ID of the saved task; preferred over a keyword query.",
      "taskQuery": "Task title keywords when taskId is unavailable; must identify a unique task.",
      "project": "FishBone project name or ID to narrow the search.",
      "status": "auto marks requirements as done and bugs as verified; an explicit status may also be supplied.",
      "title": "Legacy client field; the confirmation card always displays the actual task title.",
      "summary": "Optional reason for closing or completion notes.",
      "source": "Submitter name, such as DSH or Claude Code.",
      "sessionKey": "Submitter session identifier."
    }
  },
  "get_proposal_status": {
    "summary": "Check pending, approved, dismissed, or failed using the original credential and proposalId. Only approved confirms a saved record; the latest 200 processed receipts are retained.",
    "params": {
      "proposalId": "proposalId returned when proposing capture or closure."
    }
  }
}

/** 根据分组 ID 和原文返回展示标签；中文及未知 ID 原样返回 original。 */
export function mcpGroupLabel(id: string, original: string): string {
  return getLocale() === 'en' && Object.hasOwn(groupLabels, id) ? groupLabels[id] : original
}

/** 根据工具名和原文返回英文摘要；中文及未知工具原样返回 original。 */
export function mcpToolSummary(name: string, original: string): string {
  return getLocale() === 'en' && Object.hasOwn(toolDisplay, name) ? toolDisplay[name].summary : original
}

/** 根据工具名、参数名和原文返回英文解释；中文及未收录组合原样返回 original。 */
export function mcpParamHelp(tool: string, param: string, original: string): string {
  if (getLocale() !== 'en' || !Object.hasOwn(toolDisplay, tool)) return original
  // 只查当前工具自有参数，避免未知字段命中对象原型或其他工具的同名字段。
  const params = toolDisplay[tool].params
  return Object.hasOwn(params, param) ? params[param] : original
}
