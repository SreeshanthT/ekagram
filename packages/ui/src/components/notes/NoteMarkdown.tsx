import Markdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

// Renders a note's Markdown safely (#137). react-markdown builds React elements, never HTML strings;
// `skipHtml` drops any raw HTML in the note instead of rendering it; and every URL must be a web or
// mail address, or a link within the note (footnotes), so `javascript:`, `data:` and relative links
// (which would point into the app itself) are removed. Images are shown as links rather than loaded,
// so opening a note never fetches anything.

/** A URL a note may link to, or '' (the link then shows as plain text). */
export function safeNoteUrl(url: string): string {
  const checked = defaultUrlTransform(url)
  return /^(https?:\/\/|mailto:|#)/i.test(checked) ? checked : ''
}

/** A component's props without react-markdown's syntax tree node, which isn't an HTML attribute. */
const withoutNode = (props: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(props).filter(([k]) => k !== 'node'))

const components: Components = {
  a: ({ href, children, ...props }) => {
    if (!href) return <>{children}</>
    // A footnote and its way back stay in the note; anything else opens outside the app.
    if (href.startsWith('#')) {
      return (
        <a href={href} {...withoutNode(props)}>
          {children}
        </a>
      )
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    )
  },
  img: ({ src, alt }) =>
    typeof src === 'string' && src ? (
      <a href={src} target="_blank" rel="noopener noreferrer">
        {alt || src}
      </a>
    ) : null
}

export function NoteMarkdown({ source }: { source: string }) {
  return (
    <div className="note-markdown">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={safeNoteUrl} components={components}>
        {source}
      </Markdown>
    </div>
  )
}
