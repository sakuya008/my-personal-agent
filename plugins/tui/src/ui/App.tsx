/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Root component: committed transcript in Ink's static region, the live area (running tools,
 * streaming text, working line), the prompt or a picker, and the footer. Owns the global keys.
 * @module my-personal-agent-tui/ui/App
 */
import { Box, Static, useInput } from 'ink'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { AskUserQuestionAnswerItem } from '@deepseek-ai/dsh-user-questions'
import type { TuiEngine } from '../engine.ts'
import { PromptInput } from './input.tsx'
import { ApprovalPrompt, Footer, Header, ItemView, QuestionPrompt, ResumePicker, Status, StreamView } from './views.tsx'

interface AppProps {
  readonly engine: TuiEngine
  readonly version: string
  /** Terminal background the mark blends toward. */
  readonly background: string
  readonly history: string[]
  readonly onHistory: (text: string) => void
  readonly onExit: () => void
}

/** The whole terminal application. */
export function App({ engine, version, background, history, onHistory, onExit }: AppProps): ReactNode {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const [choice, setChoice] = useState(0)
  const [hint, setHint] = useState<string | null>(null)
  const exitArmed = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Question answering: which question, checked options, the free-text reply, and answers so far.
  const [questionIndex, setQuestionIndex] = useState(0)
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set())
  const [custom, setCustom] = useState<string | null>(null)
  const [answers, setAnswers] = useState<AskUserQuestionAnswerItem[]>([])

  useEffect(() => { setChoice(0) }, [state.approval, state.resumeChoices])
  useEffect(() => {
    setChoice(0)
    setQuestionIndex(0)
    setChecked(new Set())
    setCustom(null)
    setAnswers([])
  }, [state.question])

  /** Record one answer and move to the next question, or submit them all. */
  const answer = (item: AskUserQuestionAnswerItem): void => {
    const collected = [...answers, item]
    const total = state.question?.items.length ?? 0
    if (collected.length >= total) {
      engine.answerQuestion(collected)
      return
    }
    setAnswers(collected)
    setQuestionIndex(index => index + 1)
    setChoice(0)
    setChecked(new Set())
    setCustom(null)
  }

  const flash = (text: string, ms = 2000): void => {
    setHint(text)
    setTimeout(() => { setHint(current => current === text ? null : current) }, ms)
  }

  const requestExit = (): void => {
    if (exitArmed.current !== undefined) {
      clearTimeout(exitArmed.current)
      onExit()
      return
    }
    flash('Press Ctrl+C again to exit', 1500)
    exitArmed.current = setTimeout(() => { exitArmed.current = undefined }, 1500)
  }

  const picking = state.approval !== null || state.resumeChoices !== null || state.question !== null

  useInput((input, key) => {
    if (key.ctrl && input === 'd') {
      onExit()
      return
    }
    if (key.tab && key.shift) {
      engine.cycleMode()
      return
    }
    if (state.approval !== null) {
      if (key.upArrow || key.downArrow) setChoice(value => (value + 1) % 2)
      else if (input === '1' || input === 'y') engine.answerApproval('allowed-once')
      else if (input === '2' || input === 'n' || key.escape) engine.answerApproval('rejected')
      else if (key.return) engine.answerApproval(choice === 0 ? 'allowed-once' : 'rejected')
      else if (key.ctrl && input === 'c') engine.answerApproval('rejected')
      return
    }
    if (state.question !== null) {
      const item = state.question.items[questionIndex]
      if (item === undefined) return
      const options = item.options ?? []
      const rows = options.length + 1
      if (custom !== null) {
        if (key.escape) setCustom(null)
        else if (key.return) {
          if (custom.trim() !== '') answer({ id: item.id, selected: [], custom: custom.trim() })
        } else if (key.backspace || key.delete) setCustom(custom.slice(0, -1))
        else if (!key.ctrl && !key.meta && input !== '') setCustom(custom + input.replace(/\r\n?/g, ' '))
        return
      }
      if (key.upArrow) setChoice(value => (value + rows - 1) % rows)
      else if (key.downArrow) setChoice(value => (value + 1) % rows)
      else if (key.escape || (key.ctrl && input === 'c')) engine.dismissQuestion()
      else if (input === ' ' && item.multiSelect === true && choice < options.length) {
        const next = new Set(checked)
        if (next.has(choice)) next.delete(choice)
        else next.add(choice)
        setChecked(next)
      } else if (/^[1-9]$/.test(input) && Number(input) <= options.length && item.multiSelect !== true) {
        answer({ id: item.id, selected: [options[Number(input) - 1]!.label] })
      } else if (key.return) {
        if (choice === options.length) setCustom('')
        else if (item.multiSelect === true) {
          const picked = [...(checked.size === 0 ? new Set([choice]) : checked)].sort().map(index => options[index]!.label)
          answer({ id: item.id, selected: picked })
        } else answer({ id: item.id, selected: [options[choice]!.label] })
      }
      return
    }
    if (state.resumeChoices !== null) {
      const choices = state.resumeChoices
      if (key.upArrow) setChoice(value => (value + choices.length - 1) % choices.length)
      else if (key.downArrow) setChoice(value => (value + 1) % choices.length)
      else if (key.return) void engine.pickResume(choices[choice]?.id).catch((error: unknown) => { engine.reportError(error) })
      else if (key.escape || (key.ctrl && input === 'c')) void engine.pickResume(undefined)
      return
    }
    if (key.escape && state.busy) engine.cancel()
  })

  return (
    <Box flexDirection="column">
      <Static items={[...state.done]}>
        {item => item.kind === 'header'
          ? <Header key={item.id} model={state.model} effort={state.effort} cwd={state.cwd} version={version} background={background} />
          : <ItemView key={item.id} item={item} />}
      </Static>
      {state.live.map(item => <ItemView key={item.id} item={item} />)}
      {state.stream !== null && <StreamView text={state.stream.text} reasoning={state.stream.reasoning} />}
      {state.busy && state.approval === null && state.question === null && <Status startedAt={state.turnStartedAt} outputTokens={state.outputTokens} />}
      {state.approval !== null && <ApprovalPrompt approval={state.approval} selected={choice} />}
      {state.resumeChoices !== null && <ResumePicker choices={state.resumeChoices} selected={choice} />}
      {state.question !== null && state.question.items[questionIndex] !== undefined && (
        <QuestionPrompt
          item={state.question.items[questionIndex]!}
          position={questionIndex}
          total={state.question.items.length}
          selected={choice}
          checked={checked}
          custom={custom}
        />
      )}
      <Box marginTop={1} flexDirection="column">
        <PromptInput
          active={!picking}
          busy={state.busy}
          cwd={state.cwd}
          commands={engine.commands()}
          history={history}
          attachments={state.pendingAttachments}
          onSubmit={(text) => {
            onHistory(text)
            void engine.submit(text).then((outcome) => { if (outcome === 'exit') onExit() }, (error: unknown) => { engine.reportError(error) })
          }}
          onAttachFiles={(paths) => {
            const count = engine.attachFiles(paths)
            if (count > 0) flash(`Attached ${count} ${count === 1 ? 'file' : 'files'}`, 2000)
          }}
          onClipboardPaste={async () => {
            try {
              const result = await engine.pasteFromClipboard()
              if (result.hint !== undefined) flash(result.hint, 2500)
              return result.text
            } catch (error: unknown) {
              engine.reportError(error)
              return undefined
            }
          }}
          onRemoveLastAttachment={() => {
            const removed = engine.removeLastAttachment()
            if (removed) flash('Removed last attachment', 1500)
            return removed
          }}
          onClearAttachments={() => { engine.clearAttachments() }}
          onEmptyInterrupt={() => {
            if (state.busy) engine.cancel()
            else requestExit()
          }}
        />
        <Footer mode={state.mode} hint={hint} model={state.model} />
      </Box>
    </Box>
  )
}
