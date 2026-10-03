import { Link } from 'react-router'
import { LIMIT_CATALOG } from '@ekagram/contract/limits'
import { SitePage } from '../components/SitePage'

const free = (key: keyof typeof LIMIT_CATALOG) => LIMIT_CATALOG[key].defaults.free

const FEATURES: { title: string; text: string }[] = [
  {
    title: 'A timer that keeps you on one thing',
    text: 'Pomodoro focus sessions and breaks, counting down or up, with ambient sound and a full-screen focus view.'
  },
  {
    title: 'Tasks that fit your day',
    text: 'Today, tomorrow, this week and later, with projects, tags, saved filters, subtasks and repeating tasks.'
  },
  {
    title: 'See where your focus went',
    text: 'Focus time per day and per task, so you can tell a busy day from a productive one.'
  },
  {
    title: 'Works offline, everywhere',
    text: 'In your browser, installed like an app, and on the desktop. Without an account, everything stays on your device.'
  },
  {
    title: 'Sync when you want it',
    text: 'Sign in and your tasks, sessions and settings follow you between devices. Android is on the way.'
  },
  {
    title: 'Your data stays yours',
    text: 'No tracking. Export everything, or delete your account, whenever you like.'
  }
]

/** The public front page (#129): what Ekagram is, where to get it, and what it costs. */
export function LandingPage() {
  return (
    <SitePage title="Focus on one thing at a time">
      <p className="site-lead">
        Ekagram is a focused Pomodoro timer with your tasks beside it: free, private, and on all your devices.
      </p>
      <div className="site-actions">
        <Link to="/" className="site-button">
          Open Ekagram in your browser
        </Link>
        <Link to="/sign-up" className="site-button site-button-secondary">
          Create a free account
        </Link>
      </div>

      <section className="site-section">
        <h2>What it does</h2>
        <div className="site-grid">
          {FEATURES.map((f) => (
            <div key={f.title} className="site-card">
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="site-section">
        <h2>Get Ekagram</h2>
        <ul className="site-list">
          <li>
            <strong>In your browser:</strong> <Link to="/">open the app</Link>. To install it, use your browser&rsquo;s
            install button in the address bar.
          </li>
          <li>
            <strong>Windows desktop app:</strong> download coming soon.
          </li>
          <li>
            <strong>Android:</strong> coming later.
          </li>
        </ul>
      </section>

      <section className="site-section">
        <h2>Pricing</h2>
        <div className="site-grid">
          <div className="site-card">
            <h3>Free</h3>
            <p>Everything on your own device, without limits. With an account, sync includes:</p>
            <ul className="site-list">
              <li>{free('projects.active')} projects</li>
              <li>{free('tasks.active')} tasks</li>
              <li>{free('savedFilters.active')} saved filters</li>
              <li>{free('notes.active')} notes</li>
              <li>{free('devices.synced')} synced devices</li>
              <li>statistics for the last {free('history.days')} days</li>
            </ul>
          </div>
          <div className="site-card">
            <h3>Pro</h3>
            <p>No limits on sync, plus Pro sounds and themes. Coming soon; the price will be announced here.</p>
          </div>
        </div>
      </section>
    </SitePage>
  )
}
