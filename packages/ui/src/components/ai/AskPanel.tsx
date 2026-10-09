import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure, AiChatMessage, AiChatSubject } from '@ekagram/contract'
import type { AiFailure } from '@ekagram/contract/ai-stream'
import { AI_ASK_QUESTION_MAX_LENGTH } from '@ekagram/contract/constants'
import { useAiAccess, useAiRun } from '../../hooks/useAiRun'
import { AiQuota } from './AiQuota'
import { useThrottledRender } from '../../hooks/useThrottledRender'
import { platform } from '../../platform'
import { Button } from '../shared/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { NoteMarkdown } from '../notes/NoteMarkdown'
import './ai.css'

// "Ask doubts" (#150): a conversation about one task or note. The server keeps it, so it's the same on
// every device, and clearing it deletes it there. Each question goes with the task or note as it reads
// now on this device.

type Loaded = { phase: 'loading' } | { phase: 'failed'; reason: AccountFailure } | { phase: 'ready' }

export function AskPanel({
  subject,
  title,
  body,
  onClose
}: {
  subject: AiChatSubject
  title: string
  /** The rest of the task or note, as it reads now. */
  body: string
  onClose?: () => void
}) {
  const { t } = useTranslation()
  const { run, stop } = useAiRun()
  const { offline } = useAiAccess()
  const [loaded, setLoaded] = useState<Loaded>({ phase: 'loading' })
  const [messages, setMessages] = useState<AiChatMessage[]>([])
  /** The question being answered, and the answer streaming in. */
  const [pending, setPending] = useState<{ question: string; answer: string } | null>(null)
  const [question, setQuestion] = useState('')
  const [failure, setFailure] = useState<AiFailure | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const throttle = useThrottledRender()
  /** Answers given here that stopped at their length limit. */
  const [cutShort, setCutShort] = useState<Set<string>>(() => new Set())
  const end = useRef<HTMLDivElement>(null)

  const { kind, id } = subject
  const load = useCallback(async () => {
    setLoaded({ phase: 'loading' })
    const result = await platform.ai.chat({ kind, id })
    if (!result.ok) return setLoaded({ phase: 'failed', reason: result.reason })
    setMessages(result.chat.messages)
    setLoaded({ phase: 'ready' })
  }, [kind, id])

  useEffect(() => {
    void load()
  }, [load])
  // A block, not an expression: scrollIntoView returns a Promise in newer browsers, and an effect may
  // return only its cleanup function (React calls whatever it returns).
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'nearest' })
  }, [messages, pending])

  /** Asks a question; or, regenerating, the last one again for a new answer in place of its answer. */
  const send = async (asked: string, regenerate = false) => {
    // Only once the conversation is read (an answer added before then would be lost under it).
    if (!asked || pending || loaded.phase !== 'ready' || offline) return
    const before = messages
    let text = ''
    const show = () => setPending({ question: asked, answer: text })
    const result = await run(
      'ask',
      {
        subject,
        question: asked,
        ...(regenerate ? { regenerate: true } : {}),
        context: { title: title.trim() || '…', body: body.trim() || undefined }
      },
      {
        onStart: () => {
          setFailure(null)
          // The exchange being replaced makes way for the new one.
          if (regenerate) setMessages((m) => m.slice(0, -2))
          else setQuestion('')
          setPending({ question: asked, answer: '' })
        },
        onDelta: (delta) => {
          text += delta
          throttle.schedule(show)
        }
      }
    )
    throttle.cancel()
    if (!result) return
    setPending(null)
    if (result.ok) {
      // As the server kept it (the next read, on any device, shows the same).
      const at = new Date().toISOString()
      setMessages((m) => [
        ...m,
        { id: `local-q-${at}`, role: 'user', content: asked, createdAt: at },
        { id: `local-a-${at}`, role: 'assistant', content: result.text, createdAt: at }
      ])
      if (result.done.cutShort) setCutShort((ids) => new Set(ids).add(`local-a-${at}`))
      return
    }
    // Not answered, so not kept: the question goes back in the box (or the old answer, back in place).
    if (regenerate) setMessages(before)
    else setQuestion(asked)
    if (!result.ok && result.reason === 'ai_chat_changed') void load()
    if (result.reason !== 'cancelled') setFailure(result.reason)
  }

  const clear = async () => {
    setConfirmClear(false)
    const result = await platform.ai.clearChat(subject)
    if (result.ok) setMessages([])
    else setLoaded({ phase: 'failed', reason: result.reason })
  }

  const asking = pending !== null
  const [previous, last] = messages.slice(-2)

  return (
    <section className="ai-ask" aria-label={t('ai.ask.title')}>
      <div className="ai-ask-header">
        <span className="ai-note-label">{t('ai.ask.title')}</span>
        <div className="ai-note-actions">
          {messages.length > 0 && !asking && (
            <Button type="button" variant="ghost" onClick={() => setConfirmClear(true)}>
              {t('ai.ask.clear')}
            </Button>
          )}
          {onClose && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                stop()
                onClose()
              }}
            >
              {t('ai.notes.close')}
            </Button>
          )}
        </div>
      </div>

      {loaded.phase === 'failed' ? (
        <div className="ai-note-actions" role="alert">
          <span className="ai-breakdown-error">{t(`account.errors.${loaded.reason}`)}</span>
          <Button type="button" variant="ghost" onClick={() => void load()}>
            {t('ai.retry')}
          </Button>
        </div>
      ) : (
        <div className="ai-ask-messages" aria-live="polite" aria-busy={loaded.phase === 'loading' || asking}>
          {loaded.phase === 'loading' && <p className="ai-note-muted">{t('ai.ask.loading')}</p>}
          {loaded.phase === 'ready' && messages.length === 0 && !asking && (
            <p className="ai-note-muted">{t('ai.ask.empty')}</p>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`ai-ask-message ${m.role}`}>
              {m.role === 'assistant' ? <NoteMarkdown source={m.content} /> : m.content}
              {cutShort.has(m.id) && <p className="ai-note-muted">{t('ai.notes.cutShort')}</p>}
            </div>
          ))}
          {pending && (
            <>
              <div className="ai-ask-message user">{pending.question}</div>
              <div className="ai-ask-message assistant">
                {pending.answer ? (
                  <NoteMarkdown source={pending.answer} />
                ) : (
                  <span className="ai-note-muted">{t('ai.breakdown.asking')}</span>
                )}
              </div>
            </>
          )}
          {!pending && last?.role === 'assistant' && previous?.role === 'user' && (
            <Button
              type="button"
              variant="ghost"
              className="ai-ask-regenerate"
              aria-label={t('ai.ask.regenerateLabel')}
              disabled={offline}
              onClick={() => void send(previous.content, true)}
            >
              {t('ai.ask.regenerate')}
            </Button>
          )}
          <div ref={end} />
        </div>
      )}

      {failure && (
        <p className="ai-breakdown-error" role="alert">
          {t(`ai.errors.${failure}`)}
        </p>
      )}
      {offline && <p className="ai-note-muted">{t('ai.offline')}</p>}
      <AiQuota />

      {/* Not a <form>: the panel can sit inside the task form, which a submit would save and close. */}
      <div className="ai-ask-form">
        <textarea
          className="ai-note-prompt-text"
          rows={2}
          value={question}
          maxLength={AI_ASK_QUESTION_MAX_LENGTH}
          disabled={asking}
          placeholder={t('ai.ask.placeholder')}
          aria-label={t('ai.ask.question')}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            // Not while an input method is composing (Enter there picks a candidate).
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send(question.trim())
            }
          }}
        />
        {asking ? (
          <Button type="button" variant="ghost" onClick={stop}>
            {t('ai.stop')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="primary"
            disabled={!question.trim() || loaded.phase !== 'ready' || offline}
            onClick={() => void send(question.trim())}
          >
            {t('ai.ask.send')}
          </Button>
        )}
      </div>

      {confirmClear && (
        <ConfirmDialog
          title={t('ai.ask.clearTitle')}
          message={t('ai.ask.clearMessage')}
          confirmLabel={t('ai.ask.clear')}
          onConfirm={() => void clear()}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </section>
  )
}
