import { useTranslation } from 'react-i18next'

interface TaskBulkToolbarProps {
  count: number
  onComplete: () => void
  onDelete: () => void
  onCancel: () => void
}

export function TaskBulkToolbar({ count, onComplete, onDelete, onCancel }: TaskBulkToolbarProps) {
  const { t } = useTranslation()
  if (count === 0) return null

  return (
    <div className="task-bulk-toolbar">
      <span>{t('todo.bulkToolbar.selected', { count })}</span>
      <div className="task-bulk-actions">
        <button onClick={onComplete}>{t('todo.bulkToolbar.complete')}</button>
        <button onClick={onDelete}>{t('common.delete')}</button>
        <button className="task-bulk-cancel" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  )
}
