'use strict'

// pnpm verify:materials：只在新建的临时根内使用真实文件、SQLite 和系统目录事件。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const Module = require('node:module')
const { ProjectDatabase } = require('../dist/main/db/project-database')
const { MaterialTree } = require('../dist/main/material-tree')
const { watchMaterialLibrary } = require('../dist/main/material-watch')
const { expandMaterialImportPaths, materialAbsPath, migrateMaterialsToGlobal } = require('../dist/main/materials')

function open(filename, kind) {
  const load = Module._load
  try {
    if (kind === 'memory') Module._load = function (id, ...params) {
      if (id === 'better-sqlite3') throw new Error('isolated memory fixture')
      return load.call(this, id, ...params)
    }
    const db = new ProjectDatabase(filename)
    assert.equal(db.kind, kind, 'run with Electron Node ABI')
    return db
  } finally { Module._load = load }
}

async function rejectCommit(db, run) {
  const original = db.applyMaterialDiskChanges
  db.applyMaterialDiskChanges = () => { throw new Error('injected index failure') }
  try { await assert.rejects(run, /injected index failure/) } finally { db.applyMaterialDiskChanges = original }
}

async function changeOnDisk(root, change) {
  let stop, timeout
  try {
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('no material watcher event')), 6000)
      stop = watchMaterialLibrary(root, resolve)
      change()
    })
  } finally {
    clearTimeout(timeout)
    stop?.()
  }
}

async function verify(kind) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-materials-'))
  const databasePath = path.join(tmp, 'index.sqlite')
  const root = path.join(tmp, 'FishBoneLib', 'Asset', 'Collect')
  const at = (...parts) => path.join(root, ...parts)
  const text = (rel) => fs.readFileSync(at(rel), 'utf8')
  let db
  try {
    db = open(databasePath, kind)
    let tree = new MaterialTree(db, root)
    const group = db.createMaterialFolder('插画')
    const child = db.createMaterialFolder('封面', group.id)
    db.createMaterialFolder('空目录', child.id)
    const original = db.createMaterial({ folderId: child.id, name: '测试.png', relPath: '测试.png',
      tags: ['参考'], note: '旧备注', rating: 5, status: '已选用', source: 'agent' })
    const check = (rel) => {
      const item = db.getMaterial(original.id)
      assert.equal(item?.relPath, rel)
      assert.equal(item.name, path.posix.basename(rel))
      assert.equal(item.rating, 5)
      assert.equal(item.note, '旧备注')
      assert.equal(item.status, '已选用')
      assert.equal(item.source, 'agent')
      assert.equal(item.createdAt, original.createdAt)
      assert.deepEqual(item.tags, ['参考'])
      assert.equal(materialAbsPath(db, tmp, item, root), at(rel))
      assert.equal(text(rel), 'original')
    }
    fs.mkdirSync(at('插画/封面'), { recursive: true })
    const projectFile = path.join(tmp, 'FishBoneLib', 'keep.txt')
    fs.writeFileSync(projectFile, 'project')
    fs.writeFileSync(at('测试.png'), 'original')
    fs.writeFileSync(at('插画/封面/测试.png'), 'existing')
    await migrateMaterialsToGlobal(db, tmp, root)
    await rejectCommit(db, () => tree.prepare())
    assert.equal(db.materialTreeMigrated(), false)
    assert.equal(fs.existsSync(at('插画/封面/空目录')), false)
    check('测试.png')
    await tree.sync()
    check('插画/封面/测试-2.png')
    assert.equal(text('插画/封面/测试.png'), 'existing')
    assert.ok(fs.statSync(at('插画/封面/空目录')).isDirectory())
    assert.equal(db.listMaterials().length, 2)
    assert.deepEqual(await tree.sync(), { added: [], folders: 0 })
    assert.equal(db.listMaterialFolders().length, 3, 'do not index the library ancestors')
    console.log(`PASS ${kind}: migration, conflict, rollback and repeat sync`)

    const target = await tree.createFolder('归档')
    assert.ok(fs.statSync(at('归档')).isDirectory())
    const sub = await tree.createFolder('二级', target.id)
    assert.ok(fs.statSync(at('归档/二级')).isDirectory())
    assert.equal(await tree.folderPath(sub.id), at('归档/二级'))
    await assert.rejects(() => tree.folderPath('../escape'), /ENOENT/)
    await assert.rejects(() => tree.createFolder('归档'), /EEXIST/)
    const replaced = await tree.createFolder('同名替换')
    fs.renameSync(at('同名替换'), path.join(tmp, '原目录'))
    fs.mkdirSync(at('同名替换'))
    fs.writeFileSync(at('同名替换/未经确认.txt'), 'keep')
    await assert.rejects(() => tree.deleteFolder(replaced.id), /ESTALE/)
    assert.equal(text('同名替换/未经确认.txt'), 'keep')
    await tree.sync()
    assert.ok(!db.listMaterialFolders().some((row) => row.id === replaced.id))
    for (const invalid of ['.', '..', '../escape', 'a/b', 'a\\b', '.trash', 'node_modules', ' ']) {
      await assert.rejects(() => tree.createFolder(invalid), /EINVAL/)
    }
    assert.equal(await tree.changeFolder(target.id, { parentId: sub.id }), false)
    await assert.rejects(() => tree.changeFolder(group.id, { name: '归档' }), /EEXIST/)
    await rejectCommit(db, () => tree.changeFolder(group.id, { name: '失败' }))
    check('插画/封面/测试-2.png')
    assert.equal(await tree.changeFolder(group.id, { name: '设计' }), true)
    assert.equal(await tree.changeFolder(group.id, { parentId: target.id }), true)
    check('归档/设计/封面/测试-2.png')
    await rejectCommit(db, () => tree.update(original.id, { folderId: sub.id }))
    check('归档/设计/封面/测试-2.png')
    await tree.update(original.id, { folderId: sub.id })
    check('归档/二级/测试-2.png')
    const external = path.join(tmp, '外部')
    fs.mkdirSync(path.join(external, '空'), { recursive: true })
    fs.mkdirSync(path.join(external, '子目录'))
    fs.writeFileSync(path.join(external, '子目录/导入.jpg'), 'source')
    const expanded = await expandMaterialImportPaths([external], root)
    const options = { folderId: sub.id, directories: expanded.directories, preserveTree: true, tags: ['test'] }
    await rejectCommit(db, () => tree.importFiles(expanded.files, options))
    assert.ok(!fs.existsSync(at('归档/二级/外部')))
    const imported = await tree.importFiles(expanded.files, options)
    assert.equal(imported.folders, 3)
    assert.deepEqual(imported.skipped, [])
    assert.equal(imported.added[0].relPath, '归档/二级/外部/子目录/导入.jpg')
    assert.ok(fs.statSync(at('归档/二级/外部/空')).isDirectory())
    assert.equal(text(imported.added[0].relPath), 'source')
    assert.equal(fs.readFileSync(path.join(external, '子目录/导入.jpg'), 'utf8'), 'source')
    assert.equal((await expandMaterialImportPaths([root], root)).skipped.length, 1)
    console.log(`PASS ${kind}: physical create, rename, reparent, move, import and empty folders`)

    const drop = { path: null, name: '聊天图片.jpg', dir: [], read: async function* () { yield Buffer.from('bytes') } }
    const droppedPath = at('归档/二级/聊天图片.jpg')
    const before = db.listMaterials().length
    await rejectCommit(db, () => tree.importFiles([drop], { folderId: sub.id }))
    assert.ok(!fs.existsSync(droppedPath))
    const aborted = await tree.importFiles([{ ...drop, read: async function* () {
      yield Buffer.from('partial')
      throw new Error('EDROPREAD')
    } }], { folderId: sub.id })
    assert.deepEqual(aborted.skipped, [{ name: drop.name, reason: 'EDROPREAD' }])
    assert.ok(!fs.existsSync(droppedPath))
    const escape = await tree.importFiles([{ ...drop, name: '../escape.jpg' }], { folderId: sub.id })
    assert.match(escape.skipped[0].reason, /EINVAL/)
    const originalOpen = fs.promises.open
    try {
      fs.promises.open = async (name, ...args) => {
        if (name === droppedPath) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
        return originalOpen(name, ...args)
      }
      const denied = await tree.importFiles([drop], { folderId: sub.id })
      assert.deepEqual(denied.skipped, [{ name: drop.name, reason: 'EDROPWRITE' }])
    } finally { fs.promises.open = originalOpen }
    assert.equal(db.listMaterials().length, before)
    assert.ok(!fs.existsSync(droppedPath))
    console.log(`PASS ${kind}: drop rollback, interrupted stream cleanup, name validation and write denial`)

    if (kind === 'sqlite') db.storage.db.close()
    // 关闭应用期间的重命名必须在重开后按磁盘身份识别，不能恢复旧目录。
    fs.renameSync(at('归档/二级'), at('改名'))
    if (kind === 'sqlite') {
      db = open(databasePath, kind)
      tree = new MaterialTree(db, root)
    }
    await tree.sync()
    assert.equal(fs.existsSync(at('归档/二级')), false)
    assert.equal(db.listMaterialFolders().find((f) => f.id === sub.id).name, '改名')
    assert.equal(await tree.folderPath(sub.id), at('改名'))
    check('改名/测试-2.png')
    await changeOnDisk(root, () => fs.renameSync(at('改名/测试-2.png'), at('改名/外部/换名.jpg')))
    await tree.sync()
    check('改名/外部/换名.jpg')
    const alt = path.join(tmp, '移出.jpg')
    fs.renameSync(at('改名/外部/换名.jpg'), alt)
    await tree.sync()
    assert.equal(db.getMaterial(original.id), null)
    assert.equal(db.listMaterials().some((m) => m.id === original.id), false)
    fs.renameSync(alt, at('找回.jpg'))
    await tree.sync()
    check('找回.jpg')
    const second = db.getMaterial(imported.added[0].id)
    const swapped = second.relPath
    fs.renameSync(at('找回.jpg'), alt)
    fs.renameSync(at(swapped), at('找回.jpg'))
    fs.renameSync(alt, at(swapped))
    await tree.sync()
    check(swapped)
    assert.deepEqual(db.getMaterial(second.id).tags, ['test'])
    assert.equal(db.getMaterial(second.id).relPath, '找回.jpg')
    fs.writeFileSync(at('找回.jpg'), 'new contents')
    await tree.sync()
    assert.equal(db.getMaterial(second.id).size, 12)
    fs.rmdirSync(at('改名/外部/空'))
    await tree.sync()
    assert.ok(!db.listMaterialFolders().some((row) => row.name === '空'))
    console.log(`PASS ${kind}: real watcher event, restart, external move, restore, swap and overwrite`)

    if (process.platform !== 'win32') {
      fs.symlinkSync(external, at('链接'), 'dir')
      await tree.sync()
      assert.ok(!db.listMaterialFolders().some((row) => row.name === '链接'))
      const result = await tree.importFiles([{ path: path.join(external, '子目录/导入.jpg'), dir: ['链接'] }], { preserveTree: true })
      assert.equal(result.added.length, 0)
      assert.equal(fs.existsSync(path.join(external, '导入.jpg')), false)
    }
    fs.writeFileSync(at('导入.jpg'), 'unrelated')
    fs.writeFileSync(at('改名/.hidden'), 'keep')
    await tree.sync()
    await rejectCommit(db, () => tree.deleteFolder(sub.id))
    check(swapped)
    assert.equal(text('改名/.hidden'), 'keep')
    await tree.deleteFolder(sub.id)
    await tree.sync()
    assert.equal(text('导入.jpg'), 'unrelated')
    check('导入-2.jpg')
    assert.equal(db.getMaterial(original.id).folderId, null)
    assert.ok(!fs.existsSync(at('改名')))
    assert.ok(fs.readdirSync(at('.trash')).some((name) => fs.existsSync(at('.trash', name, '.hidden'))))
    await tree.trash(second.id)
    assert.ok(!fs.existsSync(at('找回.jpg')))
    assert.equal(db.getMaterial(second.id), null)
    const moved = path.join(tmp, '新素材库')
    await assert.rejects(() => migrateMaterialsToGlobal(db, tmp, at('归档'), [root]), /嵌套/)
    await migrateMaterialsToGlobal(db, tmp, moved, [root])
    const next = new MaterialTree(db, moved)
    await next.sync()
    assert.equal(fs.readFileSync(path.join(moved, '归档/设计/封面/测试.png'), 'utf8'), 'existing')
    assert.ok(fs.statSync(path.join(moved, '归档/设计/封面/空目录')).isDirectory())
    assert.equal(db.getMaterial(original.id).note, '旧备注')
    assert.equal(fs.readFileSync(projectFile, 'utf8'), 'project')
    assert.equal(fs.existsSync(path.join(moved, 'Asset', 'Collect')), false)
    console.log(`PASS ${kind}: symlink exclusion, safe deletion, recovery and relocation`)
  } finally {
    if (db?.storage.db?.open) db.storage.db.close()
    assert.equal(path.dirname(tmp), path.resolve(os.tmpdir()))
    assert.match(path.basename(tmp), /^fishbone-materials-[a-zA-Z0-9]+$/)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

verify('sqlite').then(() => verify('memory')).catch((error) => { console.error(error); process.exitCode = 1 })
