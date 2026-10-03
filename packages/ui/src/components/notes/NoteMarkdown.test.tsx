import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { NoteMarkdown } from './NoteMarkdown'

const render = (source: string) => renderToStaticMarkup(<NoteMarkdown source={source} />)

/** Anything in the rendered tags (not the text, which is shown as text) that could run script or load
 *  something. */
function assertInert(html: string) {
  const tags = (html.toLowerCase().match(/<[^>]*>/g) ?? []).join(' ')
  expect(tags).not.toMatch(/<(script|iframe|object|embed|svg|math|style|img|form|button|body|details|base|link|meta)\b/)
  expect(tags).not.toMatch(/<input(?![^>]*type="checkbox")/)
  expect(tags).not.toMatch(/\son[a-z]+\s*=/) // event handler attributes
  expect(tags).not.toMatch(/javascript:|vbscript:|data:/)
  expect(tags).not.toMatch(/srcdoc|formaction|xlink:href|style=/)
  // Only these attributes ever appear.
  const allowed = ['class', 'href', 'target', 'rel', 'type', 'disabled', 'checked', 'start', 'align', 'id']
  for (const [, name] of tags.matchAll(/\s([a-z-]+)=/g)) {
    if (!name.startsWith('aria-') && !name.startsWith('data-footnote')) expect(allowed).toContain(name)
  }
  // Every link goes to a web or mail address, or within the note.
  for (const [, href] of tags.matchAll(/href="([^"]*)"/g)) expect(href).toMatch(/^(https?:\/\/|mailto:|#)/)
}

describe('rendering note Markdown', () => {
  it('renders the Markdown people write', () => {
    const html = render(
      '# Plan\n\n**Bold** and *italic* and `code`\n\n- one\n- two\n\n## Checklist\n\n- [x] done\n- [ ] todo\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> quote\n\n[site](https://example.com)'
    )
    expect(html).toContain('<h1>Plan</h1>')
    expect(html).toContain('<strong>Bold</strong>')
    expect(html).toContain('<em>italic</em>')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('<li>one</li>')
    expect(html).toMatch(/<input type="checkbox" disabled="" checked=""\/>/)
    expect(html).toContain('<table>')
    expect(html).toContain('<blockquote>')
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">site</a>')
  })

  // Payloads from the common XSS cheat sheets, as they could be typed or pasted into a note, or
  // arrive in a synced note from a compromised device.
  const payloads = [
    '<script>alert(1)</script>',
    '<SCRIPT SRC=https://evil.example/x.js></SCRIPT>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)>',
    '<iframe src="javascript:alert(1)"></iframe>',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
    '<a href="javascript:alert(1)">click</a>',
    '<body onload=alert(1)>',
    '<details open ontoggle=alert(1)>',
    '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
    '<form action="javascript:alert(1)"><button>go</button></form>',
    '<input autofocus onfocus=alert(1)>',
    '<object data="javascript:alert(1)">',
    '<embed src="javascript:alert(1)">',
    '<style>@import "https://evil.example/x.css"</style>',
    '[click](javascript:alert(1))',
    '[click](JaVaScRiPt:alert(1))',
    '[click](  javascript:alert(1))',
    '[click](javascript&#58;alert(1))',
    '[click](&#106;avascript:alert(1))',
    '[click](vbscript:msgbox(1))',
    '[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
    '[click][ref]\n\n[ref]: javascript:alert(1)',
    '<javascript:alert(1)>',
    '![x](javascript:alert(1))',
    '![x](https://tracker.example/pixel.gif)',
    '![x" onerror="alert(1)](https://example.com/a.png)',
    '[x](https://example.com "title\\" onmouseover=\\"alert(1)")',
    '`<script>alert(1)</script>`',
    '```html\n<script>alert(1)</script>\n```'
  ]

  for (const payload of payloads) {
    it(`neutralizes ${JSON.stringify(payload)}`, () => {
      assertInert(render(payload))
    })
  }

  it('shows raw HTML in code as text, and drops it elsewhere', () => {
    expect(render('`<b>x</b>`')).toContain('<code>&lt;b&gt;x&lt;/b&gt;</code>')
    expect(render('before <b>bold?</b> after')).not.toContain('<b>')
  })

  it('keeps footnotes within the note, with what they need to work', () => {
    const html = render('Claim[^1]\n\n[^1]: Source')
    assertInert(html)
    const ref = html.match(/<a [^>]*href="#user-content-fn-1"[^>]*>/)?.[0] ?? ''
    expect(ref).toContain('id="user-content-fnref-1"')
    expect(ref).toContain('data-footnote-ref')
    expect(ref).not.toContain('target=')
    expect(html).toContain('id="user-content-fn-1"')
  })

  it('removes relative and protocol-relative links, which would point into the app', () => {
    for (const source of [
      '[x](notes/plan.md)',
      '[x](/settings)',
      '[x](//evil.example/a)',
      '[x](./a)',
      '<//evil.example>'
    ]) {
      const html = render(source)
      assertInert(html)
      expect(html, source).not.toContain('<a ')
    }
  })

  it('shows a link whose address was removed as plain text', () => {
    expect(render('<javascript:alert(1)>')).toBe('<div class="note-markdown"><p>javascript:alert(1)</p></div>')
    expect(render('[click](javascript:alert(1))')).toBe('<div class="note-markdown"><p>click</p></div>')
  })

  it('shows images as links, so a note never loads anything', () => {
    const html = render('![diagram](https://example.com/a.png)')
    expect(html).toBe(
      '<div class="note-markdown"><p><a href="https://example.com/a.png" target="_blank" rel="noopener noreferrer">diagram</a></p></div>'
    )
  })
})
