import { projectsT as t } from '../messages/projects'
import { useId } from 'react'
import { Select } from './common/Select'
import './ProjectCategoryField.css'

interface ProjectCategoryFieldProps {
  value?: string
  categories: readonly (string | undefined)[]
  onChange: (value: string) => void
}

export function ProjectCategoryField({ value = '', categories, onChange }: ProjectCategoryFieldProps) {
  const id = useId()
  const options = [...new Set([...categories, value].filter((item): item is string => !!item))]

  return (
    <div className="field project-category-field">
      <label htmlFor={id}>{t('projectCategories')}</label>
      <Select
        id={id}
        value={value}
        options={[{ value: '', label: t('uncategorized') }, ...options.map(name => ({ value: name, label: name }))]}
        onChange={onChange}
        align="left"
        menuClassName="project-category-menu"
      />
    </div>
  )
}
