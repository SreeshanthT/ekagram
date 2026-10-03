import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

/** A business detail the owner fills in before launch (#129): shown highlighted so none is missed. */
export function Placeholder({ children }: { children: ReactNode }) {
  return <mark className="site-placeholder">[{children}]</mark>
}

/** The links to the public pages, wherever they're listed (site footer, account pages). */
export function LegalLinks({ withApp = false }: { withApp?: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      <Link to="/welcome">{t('web.site.about')}</Link>
      <Link to="/privacy">{t('web.site.privacy')}</Link>
      <Link to="/terms">{t('web.site.terms')}</Link>
      {withApp && <Link to="/">{t('web.site.openApp')}</Link>}
    </>
  )
}

/** Links every public page carries. */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <LegalLinks withApp />
    </footer>
  )
}

/** A readable page of text: the landing page and the legal documents. */
export function SitePage({ title, updated, children }: { title: string; updated?: ReactNode; children: ReactNode }) {
  return (
    <div className="site-page">
      <header className="site-header">
        <Link to="/welcome" className="site-brand">
          <img src="/favicon.png" alt="" width={28} height={28} />
          <span>Ekagram</span>
        </Link>
        <Link to="/" className="site-cta">
          Open the app
        </Link>
      </header>
      <main className="site-content">
        <h1>{title}</h1>
        {updated && <p className="site-updated">{updated}</p>}
        {children}
      </main>
      <SiteFooter />
    </div>
  )
}

/** The notice that this is a draft for the owner to complete and have reviewed. */
export function DraftNotice() {
  return (
    <p className="site-draft" role="note">
      Draft for review. The highlighted parts are details to fill in, and this text isn&rsquo;t legal advice: have it
      reviewed before launch.
    </p>
  )
}
