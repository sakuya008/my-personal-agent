/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Root component: committed transcript in Ink's static region, the live area (running tools,
 * streaming text, working line), the prompt or a picker, and the footer. Owns the global keys.
 * @module my-personal-agent-tui/ui/App
 */
import { Box, Static, useInput } from 'ink'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { TuiEngine } from '../engine.ts'
import { PromptInput } from './input.tsx'
import { ApprovalPrompt, Footer, Header, ItemView, ResumePicker, Status, StreamView } from './views.tsx'

interface AppProps {
  readonly engine: TuiEngine
  readonly version: string
  readonly history: string[]
  readonly onHistory: (text: string) => void
  readonly onExit: () => void
}

/** The whole terminal application. */
export function App({ engine, version, history, onHistory, onExit }: AppProps): ReactNode {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const [choice, setChoice] = useState(0)
  const [hint, setHint] = useState<string | null>(null)
  const exitArmed = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => { setChoice(0) }, [state.approval, state.resumeChoices])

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

  const picking = state.approval !== null || state.resumeChoices !== null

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
          ? <Header key={item.id} model={state.model} effort={state.effort} cwd={state.cwd} version={version} />
          : <ItemView key={item.id} item={item} />}
      </Static>
      {state.live.map(item => <ItemView key={item.id} item={item} />)}
      {state.stream !== null && <StreamView text={state.stream.text} reasoning={state.stream.reasoning} />}
      {state.busy && state.approval === null && <Status startedAt={state.turnStartedAt} outputTokens={state.outputTokens} />}
      {state.approval !== null && <ApprovalPrompt approval={state.approval} selected={choice} />}
      {state.resumeChoices !== null && <ResumePicker choices={state.resumeChoices} selected={choice} />}
      <Box marginTop={1} flexDirection="column">
        <PromptInput
          active={!picking}
          busy={state.busy}
          commands={engine.commands()}
          history={history}
          onSubmit={(text) => {
            onHistory(text)
            void engine.submit(text).then((outcome) => { if (outcome === 'exit') onExit() }, (error: unknown) => { engine.reportError(error) })
          }}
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
