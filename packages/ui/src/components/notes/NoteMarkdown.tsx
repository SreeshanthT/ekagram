import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

// Renders a note's Markdown safely (#137). react-markdown builds React elements, never HTML strings;
// `skipHtml` drops any raw HTML in the note instead of rendering it; and its default URL check lets
// only http(s), mailto and relative links through, so `javascript:` and `data:` URLs are removed.
// Images are shown as links rather than loaded, so opening a note never fetches anything.

const components: Components = {
  // A link whose address the URL check removed is shown as its text.
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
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
      <Markdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {source}
      </Markdown>
    </div>
  )
}
