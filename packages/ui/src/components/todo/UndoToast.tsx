import { useTranslation } from 'react-i18next'

interface UndoToastProps {
  message: string
  onUndo: () => void
}

export function UndoToast({ message, onUndo }: UndoToastProps) {
  const { t } = useTranslation()

  return (
    <div className="undo-toast">
      <span>{message}</span>
      <button onClick={onUndo}>{t('todo.undoToast.undo')}</button>
    </div>
  )
}
