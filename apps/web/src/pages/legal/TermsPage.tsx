import { Link } from 'react-router'
import { DraftNotice, Placeholder, SitePage } from '../../components/SitePage'

// The terms of service (#129). A draft: the owner fills in the highlighted details and has it reviewed.

export function TermsPage() {
  return (
    <SitePage
      title="Terms of service"
      updated={
        <>
          Effective <Placeholder>EFFECTIVE DATE</Placeholder>
        </>
      }
    >
      <DraftNotice />

      <p>
        These terms are an agreement between you and <Placeholder>LEGAL ENTITY NAME AND ADDRESS</Placeholder>{' '}
        (&ldquo;we&rdquo;) for using Ekagram: the web app, the desktop app and the service behind them. By using Ekagram
        you accept them. Our <Link to="/privacy">privacy policy</Link> explains how we handle your data.
      </p>

      <h2>Using Ekagram</h2>
      <p>
        You can use Ekagram without an account; your data then stays on your device. With an account, your data syncs
        between your devices. You must be at least <Placeholder>MINIMUM AGE</Placeholder> to create one.
      </p>

      <h2>Your account</h2>
      <p>
        Keep your password to yourself, and tell us at <Placeholder>SUPPORT CONTACT EMAIL</Placeholder> if you think
        someone else is using your account. You&rsquo;re responsible for what happens under it. Give us a real email
        address; we use it for account messages only.
      </p>

      <h2>Your content</h2>
      <p>
        Your tasks, notes and other content are yours. You allow us to store, copy and send them only as needed to run
        Ekagram for you (for example, to sync them to your devices). You can export or delete them at any time.
      </p>

      <h2>Acceptable use</h2>
      <p>Don&rsquo;t use Ekagram to break the law, or to:</p>
      <ul>
        <li>try to get into accounts or data that aren&rsquo;t yours;</li>
        <li>disrupt, overload or probe the service (beyond normal use), or get around its limits;</li>
        <li>copy, resell or make a competing service from it;</li>
        <li>store content that&rsquo;s illegal or infringes others&rsquo; rights.</li>
      </ul>

      <h2>Plans and limits</h2>
      <p>
        The free plan includes limits on what syncs (shown in Settings → Account and on our{' '}
        <Link to="/welcome">home page</Link>). We may change those limits; when one is lowered, nothing you already have
        is deleted, but you can&rsquo;t add more until you&rsquo;re under it. Paid plans (Pro) aren&rsquo;t available
        yet. When they are, these terms will cover their price, billing, renewal, cancellation and refunds:{' '}
        <Placeholder>PAID PLAN TERMS</Placeholder>.
      </p>

      <h2>The service</h2>
      <p>
        We work to keep Ekagram available and your data safe, but we provide it &ldquo;as is&rdquo;, without warranties,
        as far as the law allows. Keep your own backups of anything important (Settings → Data). We may change, suspend
        or end features; for significant changes we&rsquo;ll give notice when we reasonably can.
      </p>

      <h2>Liability</h2>
      <p>
        As far as the law allows, we aren&rsquo;t liable for indirect or consequential losses, or for lost data, and our
        total liability is limited to <Placeholder>LIABILITY CAP</Placeholder>. Nothing here limits liability that the
        law doesn&rsquo;t allow us to limit.
      </p>

      <h2>Ending</h2>
      <p>
        You can stop using Ekagram and delete your account at any time (Settings → Account). We may suspend or close an
        account that seriously or repeatedly breaks these terms, after warning you where we reasonably can.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        We&rsquo;ll post changes here with a new effective date, and tell you before significant ones apply. Continuing
        to use Ekagram after that means you accept them.
      </p>

      <h2>Law</h2>
      <p>
        These terms are governed by the laws of <Placeholder>GOVERNING LAW</Placeholder>, and disputes go to the courts
        of <Placeholder>JURISDICTION</Placeholder>, without taking away rights you have where you live.
      </p>

      <h2>Contact</h2>
      <p>
        <Placeholder>SUPPORT CONTACT EMAIL</Placeholder>
      </p>
    </SitePage>
  )
}
