import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DesktopApi } from '../shared/desktop-api'
import type { LanguageBridge, LanguageState } from '../shared/i18n/locale'

/** 只暴露快照，不把原始 IPC 事件传给渲染层。 */
contextBridge.exposeInMainWorld('fishboneLanguage', {
  read: () => ipcRenderer.sendSync('language:read'),
  onChange: callback => {
    const listener = (_event: Electron.IpcRendererEvent, state: LanguageState) => callback(state)
    ipcRenderer.on('language:changed', listener)
    return () => { ipcRenderer.removeListener('language:changed', listener) }
  },
} satisfies LanguageBridge)

/* 窗口材质在首屏同步取一次，渲染层可在 React 挂载前写入 data-material，避免样式闪帧 */
function readWindowMaterial(): DesktopApi['windowMaterial'] {
  try {
    const info = ipcRenderer.sendSync('app:window-material-info') as DesktopApi['windowMaterial'] | undefined
    return info ?? { value: 'none', available: false }
  } catch {
    return { value: 'none', available: false }
  }
}

/* 渲染性能信息：无硬件加速时降级毛玻璃 */
function readPerfInfo(): DesktopApi['perf'] {
  try {
    return (ipcRenderer.sendSync('app:renderer-perf-info') as DesktopApi['perf'] | undefined) ?? { hardwareAcceleration: true }
  } catch {
    return { hardwareAcceleration: true }
  }
}

// The host can open the panel as soon as navigation finishes, before React mounts.
const activityOpenListeners = new Set<() => void>()
let activityOpenPending = false
ipcRenderer.on('activity:open-panel', () => {
  if (!activityOpenListeners.size) activityOpenPending = true
  else for (const listener of activityOpenListeners) listener()
})

const api: DesktopApi = {
  setLanguage: preference => ipcRenderer.invoke('language:set', preference),
  platform: process.platform,
  windowMaterial: readWindowMaterial(),
  perf: readPerfInfo(),
  updater: {
    get: () => ipcRenderer.invoke('updater:get'),
    check: () => ipcRenderer.invoke('updater:check'),
    checkIfStale: () => ipcRenderer.invoke('updater:check-if-stale'),
    download: () => ipcRenderer.invoke('updater:download'),
    install: () => ipcRenderer.invoke('updater:install'),
    openRelease: () => ipcRenderer.invoke('updater:open-release'),
    changelog: () => ipcRenderer.invoke('updater:changelog'),
    onState: (callback) => {
      const listener = (_event: unknown, state: Parameters<typeof callback>[0]) => callback(state)
      ipcRenderer.on('updater:state', listener)
      return () => { ipcRenderer.removeListener('updater:state', listener) }
    },
  },
  taokoplay: {
    articles: (page) => ipcRenderer.invoke('taokoplay:articles', page),
    article: (slug) => ipcRenderer.invoke('taokoplay:article', slug),
    recommendations: () => ipcRenderer.invoke('taokoplay:recommendations'),
    feedback: (input) => ipcRenderer.invoke('taokoplay:feedback', input),
  },
  activity: {
    get: () => ipcRenderer.invoke('activity:get'),
    list: (query) => ipcRenderer.invoke('activity:list', query),
    stats: (query) => ipcRenderer.invoke('activity:stats', query),
    clear: () => ipcRenderer.invoke('activity:clear'),
    onChanged: (callback) => {
      const listener = (_event: unknown, snapshot: Parameters<typeof callback>[0]) => callback(snapshot)
      ipcRenderer.on('activity:changed', listener)
      return () => { ipcRenderer.removeListener('activity:changed', listener) }
    },
    onOpenPanel: (callback) => {
      activityOpenListeners.add(callback)
      if (activityOpenPending) { activityOpenPending = false; callback() }
      return () => { activityOpenListeners.delete(callback) }
    },
  },
  pet: {
    get: () => ipcRenderer.invoke('pet:get'),
    set: (enabled) => ipcRenderer.invoke('pet:set', enabled),
  },
  dataChange: {
    onChanged: (callback) => {
      /* 频道名与 shared/data-change.ts 的 DATA_CHANGED_CHANNEL 保持一致；
       * preload 在沙箱里跑，不能 require 相对模块，所以这里写字面量（同本文件其他频道） */
      const listener = (_event: unknown, payload: Parameters<typeof callback>[0]) => callback(payload)
      ipcRenderer.on('data:changed', listener)
      return () => { ipcRenderer.removeListener('data:changed', listener) }
    },
  },
  projectCategories: {
    list: () => ipcRenderer.invoke('projectCategories:list'),
    create: (name) => ipcRenderer.invoke('projectCategories:create', name),
    rename: (oldName, newName) => ipcRenderer.invoke('projectCategories:rename', oldName, newName),
    remove: (name) => ipcRenderer.invoke('projectCategories:remove', name),
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    iconData: (id) => ipcRenderer.invoke('projects:icon-data', id),
    folderSize: (id) => ipcRenderer.invoke('projects:folder-size', id),
    create: (input) => ipcRenderer.invoke('projects:create', input),
    update: (id, input) => ipcRenderer.invoke('projects:update', id, input),
    moveFolder: (id, targetBase) => ipcRenderer.invoke('projects:move-folder', id, targetBase),
    remove: (id) => ipcRenderer.invoke('projects:delete', id),
    checkDirectory: (directory, excludeId) => ipcRenderer.invoke('projects:check-directory', directory, excludeId),
    /** 拖入文件夹识别：读目录特征与 .fishbone/project.json，不写盘 */
    inspectFolder: (directory) => ipcRenderer.invoke('projects:inspect-folder', directory),
    importFolder: (input) => ipcRenderer.invoke('projects:import-folder', input),
  },
  /* 拖放到窗口的 File 对象拿系统路径：Electron 32+ File.path 已移除，只能走 webUtils */
  file: {
    pathFor: (file: File) => { try { return webUtils.getPathForFile(file) || null } catch { return null } },
  },
  tasks: {
    page: (projectId, query) => ipcRenderer.invoke('tasks:page', projectId, query),
    filters: (projectId, kind) => ipcRenderer.invoke('tasks:filters', projectId, kind),
    addAttachment: (payload) => ipcRenderer.invoke('tasks:add-attachment', payload),
  },
  requirements: {
    list: (projectId) => ipcRenderer.invoke('requirements:list', projectId),
    create: (projectId, input) => ipcRenderer.invoke('requirements:create', projectId, input),
    update: (id, input) => ipcRenderer.invoke('requirements:update', id, input),
    remove: (id) => ipcRenderer.invoke('requirements:remove', id),
  },
  bugs: {
    list: (projectId) => ipcRenderer.invoke('bugs:list', projectId),
    create: (projectId, input) => ipcRenderer.invoke('bugs:create', projectId, input),
    update: (id, input) => ipcRenderer.invoke('bugs:update', id, input),
    remove: (id) => ipcRenderer.invoke('bugs:remove', id),
  },
  inspirations: {
    list: (projectId?: string, paging?: { limit?: number; offset?: number }) => ipcRenderer.invoke('inspirations:list', projectId, paging),
    create: (input) => ipcRenderer.invoke('inspirations:create', input),
    update: (id, input) => ipcRenderer.invoke('inspirations:update', id, input),
    remove: (id) => ipcRenderer.invoke('inspirations:remove', id),
    addAttachment: (payload) => ipcRenderer.invoke('inspirations:add-attachment', payload),
    pickFiles: () => ipcRenderer.invoke('inspirations:pick-files'),
  },
  materials: {
    folders: (projectId) => ipcRenderer.invoke('materials:folders', projectId),
    foldersCreate: (projectId, name, parentId) => ipcRenderer.invoke('materials:folders:create', projectId, name, parentId),
    foldersRename: (id, name) => ipcRenderer.invoke('materials:folders:rename', id, name),
    foldersDelete: (id) => ipcRenderer.invoke('materials:folders:delete', id),
    list: (projectId, query) => ipcRenderer.invoke('materials:list', projectId, query),
    tags: (projectId) => ipcRenderer.invoke('materials:tags', projectId),
    update: (id, input) => ipcRenderer.invoke('materials:update', id, input),
    remove: (id) => ipcRenderer.invoke('materials:remove', id),
    libraryRoot: (projectId) => ipcRenderer.invoke('materials:library-root', projectId),
    revealRoot: (projectId) => ipcRenderer.invoke('materials:reveal-root', projectId),
    pickImport: (projectId, tags, folderId) => ipcRenderer.invoke('materials:pick-import', projectId, tags, folderId),
    pickImportInto: (projectId, pickFolder, folderId) => ipcRenderer.invoke('materials:pick-import-into', projectId, pickFolder, folderId),
    importPaths: (projectId, paths, tags, folderId) => ipcRenderer.invoke('materials:import-paths', projectId, paths, tags, folderId),
    reveal: (id) => ipcRenderer.invoke('materials:reveal', id),
    mediaUrl: (id) => ipcRenderer.invoke('materials:media-url', id),
    details: (id) => ipcRenderer.invoke('materials:details', id),
  },
  versions: {
    list: (projectId) => ipcRenderer.invoke('versions:list', projectId),
    page: (projectId, query) => ipcRenderer.invoke('versions:page', projectId, query),
    options: (projectId) => ipcRenderer.invoke('versions:options', projectId),
    get: (id) => ipcRenderer.invoke('versions:get', id),
    createContainer: (projectId, input) => ipcRenderer.invoke('versions:create-container', projectId, input),
    updateContainer: (id, input) => ipcRenderer.invoke('versions:update-container', id, input),
    removeContainer: (id) => ipcRenderer.invoke('versions:remove-container', id),
    addBuild: (input) => ipcRenderer.invoke('versions:add-build', input),
    updateBuild: (id, input) => ipcRenderer.invoke('versions:update-build', id, input),
    removeBuild: (id) => ipcRenderer.invoke('versions:remove-build', id),
    transferItems: (payload) => ipcRenderer.invoke('versions:transfer-items', payload),
    linkBuildItems: (payload) => ipcRenderer.invoke('versions:link-build-items', payload),
    generateChangelog: (versionId) => ipcRenderer.invoke('versions:generate-changelog', versionId),
    appStoreCopy: (projectId) => ipcRenderer.invoke('versions:appstore-copy', projectId),
    saveAppStoreCopy: (input) => ipcRenderer.invoke('versions:save-appstore-copy', input),
  },
  vault: {
    bind: (projectId, rootPath) => ipcRenderer.invoke('vault:bind', projectId, rootPath),
    ensureAccess: (rootPath) => ipcRenderer.invoke('vault:ensure-access', rootPath),
    unbind: (projectId) => ipcRenderer.invoke('vault:unbind', projectId),
    listKnown: (projectId) => ipcRenderer.invoke('vault:list-known', projectId),
    obsidianStatus: () => ipcRenderer.invoke('vault:obsidian-status'),
    inspect: (rootPath) => ipcRenderer.invoke('vault:inspect', rootPath),
    initConfig: (rootPath) => ipcRenderer.invoke('vault:init-config', rootPath),
    createInProject: (projectId) => ipcRenderer.invoke('vault:create-in-project', projectId),
    listDocs: (projectId) => ipcRenderer.invoke('vault:list-docs', projectId),
    searchContent: (projectId, query) => ipcRenderer.invoke('vault:search-content', projectId, query),
    listFolders: (projectId) => ipcRenderer.invoke('vault:list-folders', projectId),
    stats: (projectId) => ipcRenderer.invoke('vault:stats', projectId),
    read: (projectId, relativePath) => ipcRenderer.invoke('vault:read', projectId, relativePath),
    previewUrl: (projectId, relativePath) => ipcRenderer.invoke('vault:preview-url', projectId, relativePath),
    createDoc: (projectId, relativePath, content) => ipcRenderer.invoke('vault:create-doc', projectId, relativePath, content),
    createFolder: (projectId, relativePath) => ipcRenderer.invoke('vault:create-folder', projectId, relativePath),
    importDesignFile: (projectId) => ipcRenderer.invoke('vault:import-design-file', projectId),
    trash: (projectId, relativePath) => ipcRenderer.invoke('vault:trash', projectId, relativePath),
    writeDoc: (projectId, relativePath, content) => ipcRenderer.invoke('vault:write-doc', projectId, relativePath, content),
    permissions: (projectId) => ipcRenderer.invoke('vault:permissions', projectId),
    setPermission: (projectId, relativePath, kind, patch) => ipcRenderer.invoke('vault:set-permission', projectId, relativePath, kind, patch),
    clearPermission: (projectId, relativePath) => ipcRenderer.invoke('vault:clear-permission', projectId, relativePath),
    importAsset: (projectId, input) => ipcRenderer.invoke('vault:import-asset', projectId, input),
    reveal: (projectId, relativePath) => ipcRenderer.invoke('vault:reveal', projectId, relativePath),
    absolutePath: (projectId, relativePath) => ipcRenderer.invoke('vault:absolute-path', projectId, relativePath),
    openInObsidian: (projectId, relativePath) => ipcRenderer.invoke('vault:open-obsidian', projectId, relativePath),
  },
  mcp: {
    preview: (change) => ipcRenderer.invoke('mcp:preview', change),
    approve: (changeId) => ipcRenderer.invoke('mcp:approve', changeId),
    status: () => ipcRenderer.invoke('mcp:status'),
    addKey: (name, profile, allowWrite) => ipcRenderer.invoke('mcp:add-key', name, profile, allowWrite),
    setKeyWrite: (id, allowWrite) => ipcRenderer.invoke('mcp:set-key-write', id, allowWrite),
    renameKey: (id, name) => ipcRenderer.invoke('mcp:rename-key', id, name),
    rotateKey: (id) => ipcRenderer.invoke('mcp:rotate-key', id),
    deleteKey: (id) => ipcRenderer.invoke('mcp:delete-key', id),
    setKeyProfile: (id, profile) => ipcRenderer.invoke('mcp:set-key-profile', id, profile),
    copyKey: (id) => ipcRenderer.invoke('mcp:copy-key', id),
    setConfig: (patch) => ipcRenderer.invoke('mcp:set-config', patch),
    installedSkills: (bundledOnly) => ipcRenderer.invoke('mcp:installed-skills', bundledOnly),
    updateInstalledSkill: (rootId, name, force, expectedSha256) => ipcRenderer.invoke('mcp:update-installed-skill', { rootId, name, force, expectedSha256 }),
    // 独立通道只传宿主标识与用户确认时的双指纹，不允许传入磁盘路径。
    repairSkillReceipt: (rootId, name, expectedSha256, expectedReceiptSha256) => ipcRenderer.invoke('mcp:repair-skill-receipt', { rootId, name, expectedSha256, expectedReceiptSha256 }),
  },
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  storageMode: () => ipcRenderer.invoke('app:storage'),
  localUser: () => ipcRenderer.invoke('app:local-user'),
  fs: {
    defaultDir: () => ipcRenderer.invoke('fs:default-dir'),
    setDefaultDir: (dir) => ipcRenderer.invoke('fs:set-default-dir', dir),
    ensureProjectFolder: (baseDir, projectName, mode) => ipcRenderer.invoke('fs:ensure-folder', baseDir, projectName, mode),
    saveProjectIcon: (directory, dataUrl) => ipcRenderer.invoke('fs:save-project-icon', directory, dataUrl),
    removeProjectIcon: (directory) => ipcRenderer.invoke('fs:remove-project-icon', directory),
    pathExists: (target) => ipcRenderer.invoke('fs:path-exists', target),
    statFile: (target) => ipcRenderer.invoke('fs:stat-file', target),
    openPath: (target) => ipcRenderer.invoke('fs:open-path', target),
    writeProjectManifest: (directory, manifest) => ipcRenderer.invoke('fs:write-project-manifest', directory, manifest),
    inspectProjectFolder: (directory) => ipcRenderer.invoke('fs:inspect-project-folder', directory),
  },
  dialog: {
    pickDirectory: (defaultPath) => ipcRenderer.invoke('dialog:pick-directory', defaultPath),
    pickDesignFile: (kind: 'dbml' | 'openapi') => ipcRenderer.invoke('dialog:pick-design-file', kind),
    pickImage: () => ipcRenderer.invoke('dialog:pick-image'),
  },
  git: {
    probeRepo: (directory) => ipcRenderer.invoke('git:probe-repo', directory),
    discover: (directory) => ipcRenderer.invoke('git:discover', directory),
    stats: (repoPaths) => ipcRenderer.invoke('git:stats', repoPaths),
    heatmap: (repoPaths, days) => ipcRenderer.invoke('git:heatmap', repoPaths, days),
    history: (repoPaths, days) => ipcRenderer.invoke('git:history', repoPaths, days),
    snapshotNow: (repoPaths?: string[]) => ipcRenderer.invoke('git:snapshot-now', repoPaths),
    summary: (repoPaths) => ipcRenderer.invoke('git:summary', repoPaths),
    onSnapshotProgress: (callback) => {
      const listener = (_event: unknown, progress: Parameters<typeof callback>[0]) => callback(progress)
      ipcRenderer.on('git:snapshot-progress', listener)
      return () => { ipcRenderer.removeListener('git:snapshot-progress', listener) }
    },
  },
  capture: {
    getSettings: () => ipcRenderer.invoke('capture:settings:get'),
    setSettings: (patch) => ipcRenderer.invoke('capture:settings:set', patch),
  },
  app: {
    setWindowMaterial: (value) => ipcRenderer.invoke('app:set-window-material', value),
    info: () => ipcRenderer.invoke('app:info'),
    openDataFolder: () => ipcRenderer.invoke('app:open-data-folder'),
    revealDataFile: () => ipcRenderer.invoke('app:reveal-data-file'),
    openUrl: (url) => ipcRenderer.invoke('app:open-url', url),
    resetData: () => ipcRenderer.invoke('app:reset-data'),
    setAppearance: (mode) => ipcRenderer.invoke('app:set-appearance', mode),
  },
}

contextBridge.exposeInMainWorld('desktopApi', api)
