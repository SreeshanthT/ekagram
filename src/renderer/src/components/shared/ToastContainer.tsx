import { useTranslation } from 'react-i18next'
import { useToastStore } from '../../state/toastStore'
import './toastContainer.css'

export function ToastContainer() {
  const { t } = useTranslation()
  const toasts = useToastStore((s) => s.toasts)
  const dismiss = useToastStore((s) => s.dismiss)

  if (toasts.length === 0) return null

  return (
    <div className="toast-container">
      {toasts.map((toast) => (
        <div key={toast.id} className="toast toast-error">
          <span>{toast.message}</span>
          <button className="toast-dismiss" onClick={() => dismiss(toast.id)} aria-label={t('shared.toast.dismiss')}>
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
