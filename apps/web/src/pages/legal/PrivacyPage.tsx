import { Link } from 'react-router'
import { DraftNotice, Placeholder, SitePage } from '../../components/SitePage'

// The privacy policy (#129). Every practice below is what the code does today (apps/api, apps/desktop,
// apps/web); features not built yet (ads, analytics, AI, payments) are listed as not used. Update it in
// the same change as anything that collects, keeps or shares data differently.

export function PrivacyPage() {
  return (
    <SitePage
      title="Privacy policy"
      updated={
        <>
          Effective <Placeholder>EFFECTIVE DATE</Placeholder>
        </>
      }
    >
      <DraftNotice />

      <p>
        This policy explains what Ekagram (&ldquo;we&rdquo;) collects, why, how long it&rsquo;s kept and what you can do
        about it. Ekagram is run by <Placeholder>LEGAL ENTITY NAME AND ADDRESS</Placeholder>, the controller of your
        personal data. Questions: <Placeholder>PRIVACY CONTACT EMAIL</Placeholder>.
      </p>

      <h2>In short</h2>
      <ul>
        <li>Without an account, your data stays on your device: we never receive it.</li>
        <li>With an account, we keep what&rsquo;s needed to sync it and keep it safe, and nothing more.</li>
        <li>No ads, no analytics, no tracking, and we don&rsquo;t sell or share your data for advertising.</li>
        <li>You can export everything, or delete your account, from Settings at any time.</li>
      </ul>

      <h2>Using Ekagram without an account</h2>
      <p>
        On the desktop, your tasks, focus sessions, projects, filters and settings are stored in a database on your
        computer, and in backup files you choose to make. In the browser, they&rsquo;re stored in the browser&rsquo;s
        own storage (IndexedDB), together with the timer&rsquo;s current state. None of this is sent to us.
      </p>

      <h2>What we collect with an account</h2>
      <h3>Your account</h3>
      <ul>
        <li>
          <strong>Name and email address:</strong> to identify you and to send account emails.
        </li>
        <li>
          <strong>Your password:</strong> stored only as a one-way hash; we can&rsquo;t read it.
        </li>
        <li>
          <strong>If you sign in with Google:</strong> your Google account id, the name, email and profile picture
          Google shares, and the sign-in tokens Google issues. We ask Google for nothing beyond basic profile and email.
        </li>
        <li>
          <strong>Account details:</strong> when the account was created, whether your email is confirmed, your role
          (user or admin), your plan, and the date you asked for deletion, if you did.
        </li>
      </ul>
      <h3>What you sync</h3>
      <p>
        Your tasks (with their notes, subtasks, tags and due dates), projects, saved filters, focus sessions and
        settings, so they can reach your other devices. Deleted items are kept for 30 days as a record of the deletion,
        so every device learns of it, then removed.
      </p>
      <h3>Your devices and sign-ins</h3>
      <p>
        For each signed-in device or browser: when it signed in and was last active, its IP address and its user agent
        (the browser or app it reports). You see these under Settings → Account → Signed-in devices, and can sign any of
        them out. We also note which signed-in devices sync, to apply your plan&rsquo;s device limit.
      </p>
      <h3>Support and plan records</h3>
      <p>
        If our team changes your plan or one of your limits (for example to help with a problem), we record what was
        changed, when, by whom, and a short reason. These records are deleted with your account.
      </p>
      <h3>Technical records</h3>
      <ul>
        <li>
          <strong>Server logs:</strong> each request&rsquo;s time, address, result and the IP address it came from, to
          run and secure the service. Kept for <Placeholder>LOG RETENTION, e.g. 30 days</Placeholder>.
        </li>
        <li>
          <strong>Abuse protection:</strong> short-lived counters per IP address, so sign-in and email requests
          can&rsquo;t be tried endlessly.
        </li>
      </ul>

      <h3>Support access and suspensions</h3>
      <p>
        When you ask us for help, or to investigate abuse, a member of our support team can sign in as your account to
        see what you see. Every such session is recorded and appears in your list of signed-in devices, marked as
        support, and you can end it there. If we suspend an account for breaking our terms, we record that, why and
        until when.
      </p>

      <h2>Emails</h2>
      <p>
        We email you only about your account: to confirm your address and to reset your password. They&rsquo;re sent
        through <Placeholder>EMAIL PROVIDER</Placeholder>. No newsletters or marketing without your separate consent.
      </p>

      <h2 id="cookies">Cookies and storage on your device</h2>
      <p>
        These are strictly necessary for Ekagram to work, so they don&rsquo;t need your consent; we use nothing else.
      </p>
      <ul>
        <li>
          <strong>Sign-in cookie</strong> (<code>__Secure-better-auth.session_token</code>, or{' '}
          <code>better-auth.session_token</code> on a non-secure local copy): keeps you signed in, for up to 30 days
          after you last use Ekagram. It can&rsquo;t be read by scripts on the page.
        </li>
        <li>
          <strong>Sign-in with Google:</strong> short-lived cookies that protect the sign-in from forgery while
          it&rsquo;s under way (up to 10 minutes).
        </li>
        <li>
          <strong>Browser storage:</strong> your data and the timer (IndexedDB and local storage), who was last signed
          in (so the app opens offline), and that you&rsquo;ve seen notices like this one. A service worker keeps a copy
          of the app itself so it opens offline.
        </li>
        <li>
          <strong>Desktop app:</strong> your sign-in is kept encrypted by your operating system&rsquo;s credential
          store.
        </li>
      </ul>

      <h2>What we don&rsquo;t do</h2>
      <ul>
        <li>No advertising, and no ad or tracking cookies.</li>
        <li>No analytics or usage tracking.</li>
        <li>No AI processing of your data unless you turn the assistant on and ask it something (see below).</li>
        <li>No selling or renting of personal data, ever.</li>
      </ul>
      <p>
        If we add ads, analytics or paid plans, we&rsquo;ll update this policy first. Where consent is needed (for
        example for ad cookies) we&rsquo;ll ask before anything loads, and paid plans will be handled by a payment
        provider (<Placeholder>PAYMENT PROVIDERS, e.g. Razorpay, Google Play</Placeholder>) under their own policy.
      </p>

      <h2 id="ai">The AI assistant (optional)</h2>
      <p>
        The assistant is off until you turn it on, and Ekagram asks first, naming where your content goes. After that,
        only when you ask it something, the task or note you&rsquo;re working on (and your question) is sent to the AI
        service that answers. That may be a model we run ourselves, or a third-party AI service (
        <Placeholder>AI PROVIDERS IN USE, e.g. Groq, Google Gemini, OpenRouter</Placeholder>). A third-party service
        receives that content to answer, and free AI services may keep it or use it to improve their models. Don&rsquo;t
        use the assistant on passwords, health or financial details, or other people&rsquo;s personal information.
      </p>
      <p>
        We keep a record of each AI request (which feature, which service, how much it used) to run monthly limits and
        watch costs, but not the content. You can turn the assistant off at any time in Settings &rarr; Account.
      </p>
      <p>
        The one exception is &ldquo;Ask about this&rdquo;: the questions you ask about a task or note, and the answers,
        are kept with your account so the conversation is there on all your devices. Clearing a conversation deletes it
        from our servers; Settings &rarr; Account can delete all of them at once (including those about tasks and notes
        you&rsquo;ve deleted). They&rsquo;re included in your data export and deleted with your account.
      </p>
      <p>
        The AI assistant (the ✨ button) is shown your items so it can act on them: with each message you send it, a
        summary goes to the AI service with your message: your project names, your open tasks, your events from the past
        week to two months ahead and your repeating events still going, your recent notes (their titles and first lines)
        and any note you have open. It only proposes changes; nothing in your account changes until you apply them. Its
        conversation is kept like the others (your messages, its replies and what it proposed, not the summary of your
        items), and is cleared the same way.
      </p>

      <h2>Google Calendar (optional)</h2>
      <p>
        If you connect your Google Calendar, Ekagram keeps your events in sync with it and adds your tasks to a calendar
        of their own there. Ekagram stores the access Google gives it, encrypted, and uses it only for this.
        Disconnecting removes that access and the tasks calendar.
      </p>

      <h2>Who processes data for us</h2>
      <p>
        Only service providers that run Ekagram for us, under contract, and only as we instruct: hosting and database (
        <Placeholder>HOSTING AND DATABASE PROVIDERS</Placeholder>), email (<Placeholder>EMAIL PROVIDER</Placeholder>),
        Google, if you choose to sign in with it or connect your calendar, and the AI services named above if you use
        the assistant. The desktop app checks for updates with <Placeholder>UPDATE SERVER, e.g. GitHub</Placeholder>,
        which sees your IP address. Data may be processed in <Placeholder>COUNTRIES</Placeholder>, with{' '}
        <Placeholder>TRANSFER SAFEGUARDS</Placeholder> where required. We disclose data to authorities only when the law
        requires it.
      </p>

      <h2>Why we may process it (legal bases)</h2>
      <ul>
        <li>To provide the service you signed up for: your account, sync and emails (contract).</li>
        <li>To keep it secure and working: logs and abuse protection (legitimate interests).</li>
        <li>To meet legal duties (legal obligation).</li>
      </ul>

      <h2>How long we keep it</h2>
      <ul>
        <li>Your account and synced data: while you have an account.</li>
        <li>Deleted items: 30 days, then removed for good.</li>
        <li>
          Deleting your account: you have 14 days to change your mind, then the account and everything in it are erased.
          Our backups roll over within <Placeholder>BACKUP RETENTION</Placeholder>.
        </li>
        <li>Signed-in sessions: until you sign out, or 30 days without use.</li>
        <li>
          Logs: <Placeholder>LOG RETENTION</Placeholder>.
        </li>
      </ul>

      <h2>Your rights</h2>
      <p>
        You can see and correct your data in the app, download all of it (Settings → Account → Export my data), and
        delete your account (Settings → Account → Delete account). You can also ask us to access, correct, restrict or
        erase your data, object to processing, or receive it in a portable format, by writing to{' '}
        <Placeholder>PRIVACY CONTACT EMAIL</Placeholder>. You may complain to your data protection authority (
        <Placeholder>LEAD SUPERVISORY AUTHORITY</Placeholder>).
      </p>

      <h2>Security</h2>
      <p>
        Connections are encrypted (HTTPS), passwords are hashed, and the sign-in cookie can&rsquo;t be read by page
        scripts. Your data is available to your own account, and to our support team only as described above. No system
        is perfectly secure; if a breach affects you, we&rsquo;ll tell you as the law requires.
      </p>

      <h2>Children</h2>
      <p>
        Ekagram isn&rsquo;t meant for children under <Placeholder>MINIMUM AGE, e.g. 13 or 16</Placeholder>, and we
        don&rsquo;t knowingly collect their data.
      </p>

      <h2>Changes</h2>
      <p>
        We&rsquo;ll post changes here with a new effective date, and tell you in the app or by email before significant
        ones apply. See also our <Link to="/terms">terms of service</Link>.
      </p>
    </SitePage>
  )
}
