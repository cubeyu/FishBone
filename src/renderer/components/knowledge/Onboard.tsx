import { knowledgeMessages as t, knowledgeErrorText } from '../../messages/knowledge'
import type { Project } from '../../../shared/models'

interface Props {
  project: Project
  busy: boolean
  error: string
  /** 已绑定但磁盘上找不到的路径：文案改为「目录失联」，按钮改为重新选择 */
  missingPath?: string
  onPickVault: () => void
  onCreateVault: () => void
  onSetupFolder?: (project: Project) => void
}

/** 未绑定 Vault 时的引导页：选择已有库或在项目目录新建；目录丢失时同一页换文案 */
export function KnowledgeOnboard({ project, busy, error, missingPath, onPickVault, onCreateVault, onSetupFolder }: Props) {
  return (
<div className="kb-onboard">
  <div className="kb-onboard-inner">
    <h4 className="kb-onboard-title">{missingPath ? t('knowledgeFolderNotFound') : t('connectKnowledgeBase')}</h4>
    {missingPath ? (
      <p className="kb-onboard-sub">{t('theLinkedFolderIsUnavailableItMayHave')}<code className="kb-onboard-path">{missingPath}</code>{t('selectTheOriginalFolderToRestoreAccessTo')}</p>
    ) : (
      <p className="kb-onboard-sub">{t('fishBoneReadsMarkdownDirectlyFromDiskWithoutCopying')}</p>
    )}

    <div className="kb-choices">
      <section className="kb-choice">
        <span className="kb-choice-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" />
          </svg>
        </span>
        <h5>{missingPath ? t('chooseFolderAgain') : t('chooseAnExistingVaultFolder')}</h5>
        <p>{missingPath ? t('chooseTheOriginalFolderOrTheVaultS') : t('connectAnExistingObsidianVaultToBrowseSearch')}</p>
        <button className="btn-primary kb-choice-btn" onClick={onPickVault} disabled={busy}>
          {busy ? t('processing') : missingPath ? t('chooseAgain') : t('chooseFolder')}
        </button>
      </section>

      <section className="kb-choice">
        <span className="kb-choice-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" />
            <path d="M12 11.5v5M9.5 14h5" />
          </svg>
        </span>
        <h5>{t('newVault')}</h5>
        <p>{t('createAKnowledgeFolderAndStarterDocumentsInside')}</p>
        <button
          className="kb-choice-btn outline"
          onClick={onCreateVault}
          disabled={busy || !project.directory}
          title={project.directory ? t('createVaultAt', { path: project.directory }) : t('setAProjectFolderFirst')}
        >
          {busy ? t('creating') : t('newVault')}
        </button>
      </section>
    </div>

    {project.directory ? (
      <p className="kb-onboard-note">{t('createIn2')}<code>{project.directory}/知识库</code>{t('includesAWelcomeDocumentProjectOverviewAndObsidian')}</p>
    ) : (
      <p className="kb-onboard-note warn">{t('setAFolderForThisProjectBeforeCreating')}{onSetupFolder && (
          <button className="kb-inline-link" onClick={() => onSetupFolder(project)}>{t('setProjectFolder')}</button>
        )}
      </p>
    )}

    {error && <p className="form-error">{knowledgeErrorText(error)}</p>}
  </div>
</div>
  )
}
