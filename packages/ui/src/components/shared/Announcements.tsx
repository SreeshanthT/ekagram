import { useTranslation } from 'react-i18next'
import type { ShownAnnouncement } from '@ekagram/contract/constants'
import { useModalDialog } from '../../hooks/useModalDialog'
import { useAnnouncements } from '../../state/announcementStore'
import { useOnboardingStore } from '../../state/onboardingStore'
import { useRemoteConfig } from '../../state/remoteConfigStore'
import './confirmDialog.css'

/**
 * The team's announcements (#160): the newest modal one opens first; banners sit at the top of the
 * app. Each closes for good on this device.
 */
export function Announcements() {
  const shown = useAnnouncements((s) => s.shown)
  const dismiss = useAnnouncements((s) => s.dismiss)
  // A pop-up waits for the first-run walkthrough to close: one dialog at a time.
  const walkthrough = useOnboardingStore((s) => !s.loaded || !s.completed)
  const modal = walkthrough ? undefined : shown.find((a) => a.kind === 'modal')
  // The update notice has the top of the screen while it shows.
  const updateRequired = useRemoteConfig((s) => s.updateRequired)
  const banner = updateRequired ? undefined : shown.find((a) => a.kind === 'banner')
  return (
    <>
      {banner && <AnnouncementBanner announcement={banner} onDismiss={() => dismiss(banner.id)} />}
      {modal && <AnnouncementModal key={modal.id} announcement={modal} onDismiss={() => dismiss(modal.id)} />}
    </>
  )
}

function AnnouncementBanner({ announcement, onDismiss }: { announcement: ShownAnnouncement; onDismiss: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="announcement-banner" role="status">
      <div className="announcement-banner-text">
        <strong>{announcement.title}</strong>
        <span>{announcement.body}</span>
      </div>
      <button type="button" className="icon-btn" aria-label={t('announcements.dismiss')} onClick={onDismiss}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  )
}

function AnnouncementModal({ announcement, onDismiss }: { announcement: ShownAnnouncement; onDismiss: () => void }) {
  const { t } = useTranslation()
  const panelRef = useModalDialog<HTMLDivElement>(onDismiss)
  return (
    <div className="confirm-dialog-overlay" onClick={onDismiss}>
      <div
        ref={panelRef}
        className="confirm-dialog announcement-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="announcement-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="announcement-title">{announcement.title}</h2>
        <p>{announcement.body}</p>
        <div className="confirm-dialog-actions">
          <button className="confirm-dialog-confirm" onClick={onDismiss}>
            {t('announcements.ok')}
          </button>
        </div>
      </div>
    </div>
  )
}
