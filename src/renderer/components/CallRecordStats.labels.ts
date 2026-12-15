import { settingsT as t } from '../messages/settings'
/** 调用记录页与统计块共用的显示标签，读取时跟随当前语言。 */

export const ACTION_LABELS: Record<string, string> = {
  get read() { return t('read') }, get create() { return t('create') }, get bind() { return t('link') }, get update() { return t('update') }, get append() { return t('append') }, get move() { return t('move') }, get delete() { return t('delete') },
}

export const DOMAIN_LABELS: Record<string, string> = {
  get knowledge() { return t('knowledgeBase') }, get version() { return t('version') }, get task() { return t('tasks') }, get inspiration() { return t('ideas') }, get project() { return t('project') }, get other() { return t('other') },
}
