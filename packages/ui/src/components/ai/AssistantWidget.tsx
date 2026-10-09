import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure } from '@ekagram/contract'
import type { AiFailure } from '@ekagram/contract/ai-stream'
import { AI_ASSISTANT_MESSAGE_MAX_LENGTH } from '@ekagram/contract/constants'
import { todayIso } from '@ekagram/core'
import {
  applyAction,
  canApply,
  readAnswer,
  resolveAction,
  withDates,
  type ActionContext,
  type Applied,
  type Resolved,
  type StoreOps,
  type Unclear
} from '../../ai/agentActions'
import { buildWorkspace } from '../../ai/workspace'
import { viewerZone } from '../calendar/calendarModel'
import { useAiAccess, useAiRun } from '../../hooks/useAiRun'
import { useAiStore } from '../../state/aiStore'
import { platform } from '../../platform'
import { useAssistantContext } from '../../state/assistantContextStore'
import { useEventStore } from '../../state/eventStore'
import { useNoteStore } from '../../state/noteStore'
import { useProjectStore } from '../../state/projectStore'
import { useTaskStore } from '../../state/taskStore'
import { Button } from '../shared/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { SparkleIcon } from '../shared/icons'
import { NoteMarkdown } from '../notes/NoteMarkdown'
import { ActionCard, type CardState } from './ActionCard'
import { AiQuota } from './AiQuota'
import './ai.css'

// The assistant (#229): a floating panel on every screen. Ask it to add, move, finish or remove tasks;
// it answers and proposes the changes as cards, which change nothing until applied (and can be undone).
// The conversation is kept on the server, so it's the same on every device.

const SUBJECT = { kind: 'assistant', id: 'main' } as const
/** How long an applied change can be undone; after that a delete is made final (purged), as the task
 *  list does with its own deletes. */
const UNDO_WINDOW_MS = 10 * 60_000

interface Card {
  resolved: Resolved
  state: CardState
  applied?: Applied
  /** The person's words for days or times that couldn't be worked out: the card asks for them. */
  unclear?: Unclear
}

/** Whether a card can be applied as it stands (a day it couldn't work out needs a date picked). */
const ready = (card: Card) => canApply(card.resolved)

/** The stores as the actions use them (reading each record back as it is now). */
const storeOps = (): StoreOps => ({
  ...useTaskStore.getState(),
  ...useEventStore.getState(),
  ...useNoteStore.getState(),
  getTask: (id) => useTaskStore.getState().tasks.find((t) => t.id === id),
  getEvent: (id) => useEventStore.getState().events.find((e) => e.id === id),
  getNote: (id) => useNoteStore.getState().notes.find((n) => n.id === id),
  beforeNoteChange: (id) => {
    const open = useAssistantContext.getState()
    if (open.openNoteId === id) open.flushOpenNote?.()
  }
})

/** Everything the actions read, as the stores have it now. */
const current = () => ({
  tasks: useTaskStore.getState().tasks,
  events: useEventStore.getState().events,
  notes: useNoteStore.getState().notes,
  projects: useProjectStore.getState().projects
})

/** Ctrl+. (Cmd+. on a Mac): not Ctrl+Alt, which is AltGr on Windows keyboards that type with it. */
const isShortcut = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '.' && !e.getModifierState?.('AltGraph')

type Turn =
  | { id: string; role: 'user'; text: string }
  | { id: string; role: 'assistant'; text: string; cards: Card[]; ctx?: ActionContext }

const localNow = (at = new Date()) =>
  `${todayIso(at)}T${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`

/** `hidden`: on the full-screen timer. It stays mounted, so a conversation and its cards (and their
 *  undo) survive going there and back. */
export function AssistantWidget({ hidden = false }: { hidden?: boolean }) {
  const { t } = useTranslation()
  const { available, offline } = useAiAccess()
  const { run, stop } = useAiRun()
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState<'no' | 'loading' | 'yes' | AccountFailure>('no')
  const [turns, setTurns] = useState<Turn[]>([])
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [failure, setFailure] = useState<AiFailure | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const fab = useRef<HTMLButtonElement>(null)
  // The month's requests used up: nothing more can be asked until they renew (the quota line says so).
  const usedUp = useAiStore((s) => {
    const quota = s.status?.quota
    return !!quota && quota.limit !== null && quota.used >= quota.limit
  })
  /** Closes the panel, back to the button that opened it (for the keyboard). */
  const close = () => {
    setOpen(false)
    fab.current?.focus()
  }
  const input = useRef<HTMLTextAreaElement>(null)

  const load = useCallback(async () => {
    setLoaded('loading')
    const result = await platform.ai.chat(SUBJECT)
    if (!result.ok) return setLoaded(result.reason)
    // Earlier answers come back as text (their proposals summarized): no live cards for those.
    setTurns(
      result.chat.messages.map((m) =>
        m.role === 'user'
          ? { id: m.id, role: 'user', text: m.content }
          : { id: m.id, role: 'assistant', text: m.content, cards: [] }
      )
    )
    setLoaded('yes')
  }, [])

  useEffect(() => {
    if (open && loaded === 'no') void load()
    if (open) input.current?.focus()
  }, [open, loaded, load])

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'nearest' })
  }, [turns, pending])

  // Ctrl+. opens and closes it, anywhere in the app.
  useEffect(() => {
    if (!available || hidden) return
    const onKey = (e: KeyboardEvent) => {
      if (isShortcut(e)) {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [available, hidden])

  if (!available || hidden) return null

  const setCard = (turnId: string, index: number, change: Partial<Card>) =>
    setTurns((all) =>
      all.map((turn) =>
        turn.id === turnId && turn.role === 'assistant'
          ? { ...turn, cards: turn.cards.map((c, i) => (i === index ? { ...c, ...change } : c)) }
          : turn
      )
    )

  const send = async () => {
    const asked = message.trim()
    if (!asked || pending !== null || loaded !== 'yes' || offline || usedUp) return
    // Everything it may be asked about, loaded (the person may not have opened those screens yet).
    await Promise.all([
      useTaskStore.getState().loaded || useTaskStore.getState().load(),
      useEventStore.getState().loaded || useEventStore.getState().load(),
      useNoteStore.getState().loaded || useNoteStore.getState().load()
    ])
    const today = todayIso()
    const timeZone = viewerZone()
    const workspace = buildWorkspace({
      ...current(),
      today,
      timeZone,
      openNoteId: useAssistantContext.getState().openNoteId
    })
    const result = await run(
      'assistant',
      {
        message: asked,
        now: localNow(),
        timeZone,
        workspace: workspace.text
      },
      {
        onStart: () => {
          setFailure(null)
          setMessage('')
          setPending(asked)
        }
      }
    )
    if (!result) return
    setPending(null)
    const answer = result.ok ? readAnswer(result.value) : null
    if (!result.ok || !answer) {
      setMessage(asked)
      if (!result.ok && result.reason === 'cancelled') return
      setFailure(result.ok ? 'ai_invalid_output' : result.reason)
      return
    }
    const ctx: ActionContext = { handles: workspace.handles, ...current(), today, timeZone }
    const at = Date.now()
    setTurns((all) => [
      ...all,
      { id: `q-${at}`, role: 'user', text: asked },
      {
        id: `a-${at}`,
        role: 'assistant',
        text: answer.reply,
        ctx,
        cards: answer.actions.map((proposed) => {
          const { action, unclear } = withDates(proposed, today)
          return { resolved: resolveAction(action, ctx), state: 'proposed', unclear }
        })
      }
    ])
  }

  const apply = async (turn: Extract<Turn, { role: 'assistant' }>, index: number) => {
    const card = turn.cards[index]
    if (!turn.ctx || card.state !== 'proposed') return
    setCard(turn.id, index, { state: 'applying' })
    // As things are now (the task may have changed since the answer).
    const ctx = { ...turn.ctx, ...current(), today: todayIso() }
    const applied = await applyAction(resolveAction(card.resolved.action, ctx), ctx, storeOps())
    if (!applied) return setCard(turn.id, index, { state: 'failed' })
    setCard(turn.id, index, { state: 'applied', applied })
    // Undo is offered for a while; then a delete is made final, and the card just says it's done.
    setTimeout(() => {
      setTurns((all) =>
        all.map((t) => {
          if (t.id !== turn.id || t.role !== 'assistant') return t
          const current = t.cards[index]
          if (current?.state !== 'applied' || current.applied !== applied) return t
          void applied.finalize?.()
          return { ...t, cards: t.cards.map((c, i) => (i === index ? { ...c, applied: undefined } : c)) }
        })
      )
    }, UNDO_WINDOW_MS)
  }

  const applyAll = async (turn: Extract<Turn, { role: 'assistant' }>) => {
    // Deletes aren't part of it: each one is confirmed on its own.
    for (const [i, card] of turn.cards.entries()) {
      if (card.state === 'proposed' && ready(card) && !card.resolved.action.type.startsWith('delete_'))
        await apply(turn, i)
    }
  }

  const undo = async (turnId: string, index: number, card: Card) => {
    if (!card.applied) return
    setCard(turnId, index, { state: 'undoing' })
    await card.applied.undo()
    setCard(turnId, index, { state: 'undone', applied: undefined })
  }

  const clear = async () => {
    setConfirmClear(false)
    const result = await platform.ai.clearChat(SUBJECT)
    if (result.ok) setTurns([])
    else setLoaded(result.reason)
  }

  return (
    <>
      <button
        type="button"
        ref={fab}
        className={`ai-assistant-fab${open ? ' active' : ''}`}
        aria-label={t('ai.assistant.open')}
        aria-expanded={open}
        aria-keyshortcuts="Control+Period"
        title={offline ? t('ai.offline') : `${t('ai.assistant.open')} (Ctrl+.)`}
        onClick={() => setOpen((o) => !o)}
      >
        <SparkleIcon />
      </button>

      {open && (
        <section
          className="ai-assistant-panel"
          role="dialog"
          aria-label={t('ai.assistant.title')}
          onKeyDown={(e) => {
            // A dialog inside it (confirming a delete) closes on its own Escape, not the panel too.
            if (e.key === 'Escape' && !(e.target as HTMLElement).closest('[aria-modal="true"]')) close()
          }}
        >
          <header className="ai-assistant-header">
            <h3>{t('ai.assistant.title')}</h3>
            <div className="ai-note-actions">
              {turns.length > 0 && pending === null && (
                <Button type="button" variant="ghost" onClick={() => setConfirmClear(true)}>
                  {t('ai.ask.clear')}
                </Button>
              )}
              <Button type="button" variant="ghost" aria-label={t('ai.notes.close')} onClick={close}>
                ×
              </Button>
            </div>
          </header>

          <div
            className="ai-assistant-messages"
            aria-live="polite"
            aria-busy={pending !== null || loaded === 'loading'}
          >
            {loaded === 'loading' && <p className="ai-note-muted">{t('ai.ask.loading')}</p>}
            {loaded !== 'no' && loaded !== 'loading' && loaded !== 'yes' && (
              <div className="ai-note-actions" role="alert">
                <span className="ai-breakdown-error">{t(`account.errors.${loaded}`)}</span>
                <Button type="button" variant="ghost" onClick={() => void load()}>
                  {t('ai.retry')}
                </Button>
              </div>
            )}
            {loaded === 'yes' && turns.length === 0 && pending === null && (
              <div className="ai-note-muted ai-assistant-empty">
                <p>{t('ai.assistant.empty')}</p>
                <ul>
                  <li>{t('ai.assistant.example1')}</li>
                  <li>{t('ai.assistant.example2')}</li>
                  <li>{t('ai.assistant.example3')}</li>
                </ul>
              </div>
            )}
            {turns.map((turn) =>
              turn.role === 'user' ? (
                <div key={turn.id} className="ai-ask-message user">
                  {turn.text}
                </div>
              ) : (
                <div key={turn.id} className="ai-assistant-turn">
                  <div className="ai-ask-message assistant">
                    <NoteMarkdown source={turn.text} />
                  </div>
                  {turn.cards.map((card, i) => (
                    <ActionCard
                      key={i}
                      resolved={card.resolved}
                      state={card.state}
                      canUndo={!!card.applied}
                      unclear={card.unclear}
                      ready={ready(card)}
                      onChange={(action) => setCard(turn.id, i, { resolved: { ...card.resolved, action } as Resolved })}
                      onApply={() => void apply(turn, i)}
                      onDismiss={() => setCard(turn.id, i, { state: 'dismissed' })}
                      onUndo={() => void undo(turn.id, i, card)}
                    />
                  ))}
                  {turn.cards.filter(
                    (c) => c.state === 'proposed' && c.resolved.ok && !c.resolved.action.type.startsWith('delete_')
                  ).length > 1 && (
                    <Button
                      type="button"
                      variant="primary"
                      className="ai-assistant-apply-all"
                      onClick={() => void applyAll(turn)}
                    >
                      {t('ai.assistant.applyAll')}
                    </Button>
                  )}
                </div>
              )
            )}
            {pending !== null && (
              <>
                <div className="ai-ask-message user">{pending}</div>
                <div className="ai-ask-message assistant">
                  <span className="ai-note-muted">{t('ai.breakdown.asking')}</span>
                </div>
              </>
            )}
            <div ref={end} />
          </div>

          {failure && (
            <p className="ai-breakdown-error" role="alert">
              {t(`ai.errors.${failure}`)}
            </p>
          )}
          {offline && <p className="ai-note-muted">{t('ai.offline')}</p>}
          <AiQuota />

          <div className="ai-ask-form">
            <textarea
              ref={input}
              className="ai-note-prompt-text"
              rows={2}
              value={message}
              maxLength={AI_ASSISTANT_MESSAGE_MAX_LENGTH}
              disabled={pending !== null}
              placeholder={t('ai.assistant.placeholder')}
              aria-label={t('ai.assistant.message')}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            {pending !== null ? (
              <Button type="button" variant="ghost" onClick={stop}>
                {t('ai.stop')}
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                disabled={!message.trim() || loaded !== 'yes' || offline || usedUp}
                onClick={() => void send()}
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
      )}
    </>
  )
}
