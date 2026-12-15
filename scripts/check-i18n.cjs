/** 只分析仓库源码。检查译文成对、插值一致，以及未经分类的界面中文。 */
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const base = path.resolve(__dirname, '../src/renderer')
const han = /\p{Script=Han}/u
const failures = []
let pairs = 0
let retained = 0

/** 只豁免已核对的存储兼容值、路径和内部诊断，不豁免整个组件。 */
const retainedValues = {
  'i18n.ts': /^暂不可用$/,
  // 旧版 BUG 的分栏内容在编辑时按原模板合并，不能随界面切换改写。
  'components/tasks/TaskEditor.tsx': /^(## 复现步骤|复现概率：|修复版本：|关闭原因：|其他)$/,
  'components/HomeTrendChart.tsx': /^(需求|灵感|提交|新增|删除|次|行)$/,
  'components/ProjectCategorySettings.tsx': /^(全部项目|未分类)$/,
  'components/ProjectMetaCard.tsx': /^(官网|包名|仓库)$/,
  'components/ReleaseTimeline.tsx': /^(正式|公测|内测)$/,
  'components/common/deviceTypeIcons.ts': /^(安卓 APP|鸿蒙 APP|微信小程序|Mac 桌面端|Windows 桌面端|安卓桌面端)$/,
  'components/common/git-stats.ts': /^[日一二三四五六]$/,
  'components/knowledge/Onboard.tsx': /^\/知识库$/,
  'components/versions/VersionPanel.tsx': /^(内测|公测|全部|进行中|已发布|已废弃)$/,
  'pet/ambient.ts': /^桌宠(星星轨迹|动作素材)加载失败/,
  'pet/greeting.ts': /^(H3 动作|无法绘制 H3 动作)/,
  'pet/knowledge-writing.ts': /^翻页图集与时序不符$/,
  'pet/scene.ts': /^(H3 动作|版本庆祝|翻页|闲置动作|桌宠|桌宠摸头表情)(素材)?加载失败$/,
  'pet/version-celebration.ts': /^(版本庆祝图集与时序不符|无法绘制版本庆祝)$/,
}

/** 提取命名参数集合，允许两种语言调整语序或重复同一参数。 */
function variables(text) {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort().join(',')
}

/** 从原始节点读取位置，报错时保留源码路径与行号。 */
function check(file) {
  const source = fs.readFileSync(path.join(base, file), 'utf8')
  const catalog = file.startsWith('messages/') || file === '../main/native-messages.ts'
  if (/\.(css|html)$/.test(file)) {
    const content = source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '')
    if (file.endsWith('.css') ? /content\s*:\s*['"][^'"\n]*\p{Script=Han}/u.test(content) : han.test(content)) failures.push(`${file}: 检查静态文本`)
    return
  }
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const report = (node, note) => failures.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${note}`)
  function visit(node) {
    if (catalog && ts.isPropertyAssignment(node) && ts.isArrayLiteralExpression(node.initializer)) {
      const entries = node.initializer.elements
      if (entries.length !== 2 || !entries.every(item => ts.isStringLiteralLike(item) && item.text.trim())) report(node, '词条需要中英文')
      else {
        const [zh, en] = entries.map(item => item.text)
        if (variables(zh) !== variables(en)) report(node, `参数不一致：${variables(zh)} / ${variables(en)}`)
        // 真实文件夹名称及中文语言选项必须按原文显示。
        const display = en.replace(/素材库\/|\/知识库/g, '')
        if (han.test(display) && en !== '简体中文') report(node, `英文包含中文：${en.slice(0, 60)}`)
        pairs++
      }
    }
    if (!catalog && (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) && han.test(node.text)) {
      // 枚举、来源及建议分类是数据模型的一部分，不能用本地化文字替换。
      const text = node.text.trim()
      const compatibility = (file === 'components/tasks/taskMeta.ts' || file === 'components/tasks/TaskEditor.tsx')
        && (ts.isArrayLiteralExpression(node.parent) || ts.isPropertyAssignment(node.parent) || ts.isCaseClause(node.parent))
      if (compatibility || retainedValues[file]?.test(text) || (file === 'i18n.ts' && ts.isArrayLiteralExpression(node.parent))) retained++
      else report(node, `未分类文字：${text.slice(0, 60)}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
}
for (const file of fs.readdirSync(base, { recursive: true })) {
  const relative = file.split(path.sep).join('/')
  if (/\.(tsx?|css|html)$/.test(relative) && !relative.startsWith('public/')) check(relative)
}
check('../main/native-messages.ts')
if (!pairs) failures.push('没有发现词条')
console.log(`i18n: ${pairs} bilingual messages; ${retained} compatibility values and internal diagnostics`)
if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1 }
