/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Root component: committed transcript in Ink's static region, the live area (running tools,
 * streaming text, working line), the prompt or a picker, and the footer. Owns the global keys.
 * @module my-personal-agent-tui/ui/App
 */
import { Box, Static, useInput, useWindowSize } from 'ink'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { AskUserQuestionAnswerItem } from '@deepseek-ai/dsh-user-questions'
import type { TuiEngine } from '../engine.ts'
import { PromptInput } from './input.tsx'
import { displayWidth } from './markdown.tsx'
import {
  ApprovalPrompt,
  DetailPanel,
  Footer,
  Header,
  ImageViewer,
  imageViewerPreviewBounds,
  InboxDock,
  ItemView,
  ModelPicker,
  QuestionPrompt,
  SessionBrowser,
  Status,
  statusLabel,
  StreamView,
  WorkPanel,
} from './views.tsx'

/** Wait for window-manager resize animations to settle before clearing and replaying the screen. */
const RESIZE_REPAINT_DELAY_MS = 120

interface AppProps {
  readonly engine: TuiEngine
  readonly version: string
  /** Terminal background the mark blends toward. */
  readonly background: string
  readonly history: string[]
  readonly onHistory: (text: string) => void
  readonly onClearScreen?: () => void
  readonly onExit: () => void
}

/** The whole terminal application. */
export function App({ engine, version, background, history, onHistory, onClearScreen, onExit }: AppProps): ReactNode {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const { rows: termRows, columns: termCols } = useWindowSize()
  const [resizeEpoch, setResizeEpoch] = useState(0)
  const prevSizeRef = useRef({ cols: termCols, rows: termRows })
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const onClearScreenRef = useRef(onClearScreen)
  onClearScreenRef.current = onClearScreen
  const [choice, setChoice] = useState(0)
  const [effortIndex, setEffortIndex] = useState(0)
  const [previewScroll, setPreviewScroll] = useState(0)
  const [hint, setHint] = useState<string | null>(null)
  const exitArmed = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Reflowing terminals wrap wide bordered lines before SIGWINCH arrives, leaving Ink's cursor-up
  // erase short of the reflowed rows and stranding duplicate prompt frames in scrollback. Once a
  // resize or window-mode transition settles, clear the screen and cleanly replay `<Static>` at
  // the new terminal dimensions while preserving live state and any unsent prompt draft.
  useEffect(() => {
    if (termCols === prevSizeRef.current.cols && termRows === prevSizeRef.current.rows) return
    prevSizeRef.current = { cols: termCols, rows: termRows }
    if (resizeTimerRef.current !== undefined) clearTimeout(resizeTimerRef.current)
    resizeTimerRef.current = setTimeout(() => {
      resizeTimerRef.current = undefined
      onClearScreenRef.current?.()
      setResizeEpoch(epoch => epoch + 1)
    }, RESIZE_REPAINT_DELAY_MS)
  }, [termCols, termRows])
  useEffect(() => () => {
    if (resizeTimerRef.current !== undefined) clearTimeout(resizeTimerRef.current)
  }, [])

  // Question answering: which question, checked options, the free-text reply, and answers so far.
  const [questionIndex, setQuestionIndex] = useState(0)
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set())
  const [custom, setCustom] = useState<string | null>(null)
  const [answers, setAnswers] = useState<AskUserQuestionAnswerItem[]>([])

  useEffect(() => { setChoice(0) }, [state.approval])
  const browserOpen = state.sessionBrowser !== null
  const browserLoading = state.sessionBrowser?.loading ?? false
  const browserScope = state.sessionBrowser?.scope ?? 'all'
  const browserHasNewRow = state.sessionBrowser !== null && state.sessionBrowser.query === ''
  const browserChoices = state.sessionBrowser?.choices
  const browserChoiceCount = browserChoices?.length ?? 0
  useEffect(() => {
    if (!browserOpen) {
      setChoice(0)
      setPreviewScroll(0)
      return
    }
    if (!browserLoading) {
      setChoice(browserHasNewRow && browserChoiceCount > 0 ? 1 : 0)
      setPreviewScroll(0)
    }
  }, [browserOpen, browserLoading, browserHasNewRow, browserScope])
  const selectedSessionId = (() => {
    if (browserChoices === undefined || browserChoices.length === 0) return undefined
    const total = browserChoices.length + (browserHasNewRow ? 1 : 0)
    const idx = Math.min(choice, total - 1)
    if (browserHasNewRow && idx === 0) return undefined
    return browserChoices[browserHasNewRow ? idx - 1 : idx]?.id
  })()
  useEffect(() => {
    if (selectedSessionId !== undefined) {
      setPreviewScroll(0)
      void engine.loadSessionPreview(selectedSessionId)
    }
  }, [engine, selectedSessionId])
  const viewerOpen = state.imageViewer !== null
  const viewerImages = state.imageViewer?.images
  const viewerImageCount = viewerImages?.length ?? 0
  useEffect(() => {
    if (viewerOpen && viewerImageCount > 0) setChoice(viewerImageCount - 1)
  }, [viewerOpen, viewerImageCount])
  const selectedGalleryImageId = viewerImages !== undefined && viewerImages.length > 0
    ? viewerImages[Math.min(choice, viewerImages.length - 1)]?.id
    : undefined
  const dynamicMaxHeightEarly = Math.max(8, termRows - 2)
  const dynamicMaxWidthEarly = Math.max(20, termCols - 2)
  const galleryMaxRows = Math.max(12, Math.min(26, dynamicMaxHeightEarly - 7))
  const galleryBounds = imageViewerPreviewBounds(dynamicMaxWidthEarly, galleryMaxRows)
  useEffect(() => {
    if (selectedGalleryImageId !== undefined) {
      void engine.renderGalleryPreview(selectedGalleryImageId, galleryBounds.cols, galleryBounds.rows)
    }
  }, [engine, selectedGalleryImageId, galleryBounds.cols, galleryBounds.rows])
  useEffect(() => {
    const models = state.modelChoices
    if (models === null) return
    const currentIdx = Math.max(0, models.findIndex(item => item.provider === state.provider && item.model === state.model))
    setChoice(currentIdx)
    const efforts = models[currentIdx]?.efforts ?? []
    const eIdx = state.effort === undefined ? -1 : efforts.findIndex(level => String(level) === state.effort)
    setEffortIndex(eIdx >= 0 ? eIdx : Math.max(0, efforts.length - 1))
  }, [state.modelChoices, state.provider, state.model, state.effort])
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

  const picking = state.approval !== null || state.sessionBrowser !== null || state.imageViewer !== null || state.modelChoices !== null || state.question !== null
  // Keep dynamic Ink regions strictly below the terminal height so overflowing frames never stamp
  // duplicate copies of top lines into terminal scrollback on every streaming redraw.
  const workRows = (state.goal !== null ? 1 : 0)
    + (state.todos.some(item => item.status !== 'completed') ? Math.min(state.todos.length, 6) + 2 : 0)
    + (state.jobs.length > 0 ? 1 : 0)
  const chromeRows = 14 + state.live.length * 2 + state.inbox.length + workRows
    + (state.pendingAttachments.length > 0 ? 1 : 0)
  const dynamicBudget = Math.max(4, termRows - chromeRows)
  const dynamicMaxHeight = Math.max(8, termRows - 2)
  // Reserve 2 columns of horizontal safety margin + hard X/Y clip so Ink/wrap-ansi CJK width
  // off-by-ones or wide tables can NEVER trigger terminal hardware line-wrapping (which desyncs
  // Ink's cursor-up row count and stamps duplicate lines into scrollback on every frame).
  const dynamicMaxWidth = Math.max(20, termCols - 2)
  const activeQuestion = state.question?.items[questionIndex]
  const activeQuestionChromeRows = activeQuestion === undefined
    ? 0
    : 7
      + Math.max(1, Math.ceil(displayWidth(activeQuestion.question) / Math.max(20, dynamicMaxWidth - 6)))
      + (activeQuestion.options?.length ?? 0) + 1
      + (activeQuestion.options ?? []).reduce((sum, opt) =>
        sum + (opt.description === undefined ? 0 : Math.max(1, Math.ceil((displayWidth(opt.description) + 6) / Math.max(20, dynamicMaxWidth - 6)))), 0)
      + (custom !== null ? 2 : 0)
  const bottomDockRows = 5 + workRows + state.inbox.length + (state.pendingAttachments.length > 0 ? 1 : 0)
  const questionMaxDetailRows = Math.max(4, dynamicMaxHeight - state.live.length * 2 - activeQuestionChromeRows - bottomDockRows)

  useInput((input, key) => {
    if (key.ctrl && input === 'd') {
      onExit()
      return
    }
    if (key.ctrl && input === 'o') {
      const next = engine.toggleVerbose()
      flash(next ? 'Expanded details ON (ctrl+o to collapse)' : 'Compact view restored', 2000)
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
    if (state.modelChoices !== null) {
      const models = state.modelChoices
      const moveModel = (delta: number): void => {
        const nextIdx = (choice + delta + models.length) % models.length
        setChoice(nextIdx)
        const efforts = models[nextIdx]?.efforts ?? []
        const eIdx = state.effort === undefined ? -1 : efforts.findIndex(level => String(level) === state.effort)
        setEffortIndex(eIdx >= 0 ? eIdx : Math.max(0, efforts.length - 1))
      }
      const active = models[choice]
      if (key.upArrow) moveModel(-1)
      else if (key.downArrow) moveModel(1)
      else if (key.leftArrow && active !== undefined && active.efforts.length > 0) {
        setEffortIndex(idx => (idx + active.efforts.length - 1) % active.efforts.length)
      } else if (key.rightArrow && active !== undefined && active.efforts.length > 0) {
        setEffortIndex(idx => (idx + 1) % active.efforts.length)
      } else if (key.return && active !== undefined) {
        const effort = active.efforts.length > 0 ? active.efforts[Math.min(effortIndex, active.efforts.length - 1)] : undefined
        engine.selectModel(active, effort)
      } else if (key.escape || (key.ctrl && input === 'c')) {
        engine.selectModel(undefined)
      }
      return
    }
    if (state.imageViewer !== null) {
      const images = state.imageViewer.images
      const safeSelected = images.length === 0 ? 0 : Math.min(choice, images.length - 1)
      if (key.upArrow && images.length > 0) {
        setChoice((safeSelected + images.length - 1) % images.length)
      } else if (key.downArrow && images.length > 0) {
        setChoice((safeSelected + 1) % images.length)
      } else if (key.return && images[safeSelected] !== undefined) {
        engine.openImageInViewer(images[safeSelected]!)
        engine.closeImageViewer()
      } else if (input.toLowerCase() === 'o' && images[safeSelected] !== undefined) {
        engine.openImageInViewer(images[safeSelected]!)
      } else if (key.escape || (key.ctrl && input === 'c')) {
        engine.closeImageViewer()
      }
      return
    }
    if (state.sessionBrowser !== null) {
      const browser = state.sessionBrowser
      const choices = browser.choices
      const showNewRow = browser.query === ''
      const totalRows = choices.length + (showNewRow ? 1 : 0)
      const safeSelected = totalRows === 0 ? 0 : Math.min(choice, totalRows - 1)
      if (key.rightArrow && browser.query === '') {
        engine.closeSessionBrowser()
      } else if (key.escape) {
        if (browser.query !== '') {
          engine.setSessionBrowserQuery('')
          setChoice(choices.length > 0 ? 1 : 0)
          setPreviewScroll(0)
        } else {
          engine.closeSessionBrowser()
        }
      } else if (key.ctrl && input === 'c') {
        engine.closeSessionBrowser()
      } else if (key.ctrl && input === 'n') {
        engine.closeSessionBrowser()
        void engine.newSession().catch((error: unknown) => { engine.reportError(error) })
      } else if (key.ctrl && input === 'u') {
        if (browser.query !== '') {
          engine.setSessionBrowserQuery('')
          setChoice(choices.length > 0 ? 1 : 0)
          setPreviewScroll(0)
        }
      } else if (key.tab) {
        engine.toggleSessionBrowserScope()
        setChoice(showNewRow ? 1 : 0)
        setPreviewScroll(0)
      } else if (key.pageUp || (key.upArrow && (key.shift || key.meta))) {
        setPreviewScroll(value => value + 6)
      } else if (key.pageDown || (key.downArrow && (key.shift || key.meta))) {
        setPreviewScroll(value => Math.max(0, value - 6))
      } else if (key.upArrow && totalRows > 0) {
        setChoice((safeSelected + totalRows - 1) % totalRows)
        setPreviewScroll(0)
      } else if (key.downArrow && totalRows > 0) {
        setChoice((safeSelected + 1) % totalRows)
        setPreviewScroll(0)
      } else if (key.return && totalRows > 0) {
        if (showNewRow && safeSelected === 0) {
          engine.closeSessionBrowser()
          void engine.newSession().catch((error: unknown) => { engine.reportError(error) })
        } else {
          const picked = choices[showNewRow ? safeSelected - 1 : safeSelected]
          void engine.pickResume(picked?.id).catch((error: unknown) => { engine.reportError(error) })
        }
      } else if (key.backspace || key.delete) {
        if (browser.query.length > 0) {
          engine.setSessionBrowserQuery(browser.query.slice(0, -1))
          setChoice(0)
          setPreviewScroll(0)
        }
      } else if (!key.ctrl && !key.meta && input !== '') {
        engine.setSessionBrowserQuery(browser.query + input.replace(/\r\n?/g, ' '))
        setChoice(0)
        setPreviewScroll(0)
      }
      return
    }
    if (key.escape && state.busy) engine.cancel()
  })

  return (
    <Box flexDirection="column">
      <Static key={`${state.viewEpoch}-${resizeEpoch}`} items={[...state.done]}>
        {item => item.kind === 'header'
          ? (
            <Header
              key={item.id}
              model={state.model}
              effort={state.effort}
              cwd={state.cwd}
              version={version}
              background={background}
              subagentsEnabled={state.subagentsEnabled}
              columns={termCols}
            />
          )
          : <ItemView key={item.id} item={item} verbose={state.verbose} />}
      </Static>
      <Box flexDirection="column" marginRight={2} maxHeight={dynamicMaxHeight} overflowX="hidden" overflowY="hidden">
      {state.live.map(item => (
        <Box key={item.id} flexDirection="column" flexShrink={0}>
          <ItemView item={item} verbose={state.verbose} />
        </Box>
      ))}
      {state.stream !== null && (
        <StreamView
          text={state.stream.text}
          reasoning={state.stream.reasoning}
          verbose={state.verbose}
          maxRows={dynamicBudget}
          maxCols={dynamicMaxWidth}
        />
      )}
      {state.verbose && !picking && state.stream === null && (
        <DetailPanel items={state.done} maxRows={dynamicBudget} maxCols={dynamicMaxWidth} />
      )}
      {state.busy && state.approval === null && state.question === null && (
        <Status
          startedAt={state.turnStartedAt}
          outputTokens={state.outputTokens}
          label={statusLabel(state.live, state.stream)}
        />
      )}
      {state.approval !== null && <ApprovalPrompt approval={state.approval} selected={choice} />}
      {state.sessionBrowser !== null && (
        <SessionBrowser
          browser={state.sessionBrowser}
          selected={choice}
          previewScroll={previewScroll}
          currentCwd={state.cwd}
          maxRows={Math.max(10, Math.min(24, dynamicMaxHeight - 7))}
          maxCols={dynamicMaxWidth}
        />
      )}
      {state.imageViewer !== null && (
        <ImageViewer
          viewer={state.imageViewer}
          selected={choice}
          maxRows={galleryMaxRows}
          maxCols={dynamicMaxWidth}
        />
      )}
      {state.modelChoices !== null && (
        <ModelPicker
          choices={state.modelChoices}
          selected={choice}
          effortIndex={effortIndex}
          currentProvider={state.provider}
          currentModel={state.model}
        />
      )}
      {state.question !== null && activeQuestion !== undefined && (
        <QuestionPrompt
          item={activeQuestion}
          position={questionIndex}
          total={state.question.items.length}
          selected={choice}
          checked={checked}
          custom={custom}
          maxDetailRows={questionMaxDetailRows}
          maxCols={dynamicMaxWidth}
        />
      )}
      <Box marginTop={1} flexDirection="column" flexShrink={0}>
        <WorkPanel goal={state.goal} todos={state.todos} jobs={state.jobs} />
        <InboxDock items={state.inbox} />
        <PromptInput
          active={!picking}
          busy={state.busy}
          cwd={state.cwd}
          commands={engine.commands()}
          history={history}
          attachments={state.pendingAttachments}
          onSubmit={(text, delivery) => {
            onHistory(text)
            void engine.submit(text, delivery).then((outcome) => { if (outcome === 'exit') onExit() }, (error: unknown) => { engine.reportError(error) })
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
          onOpenSessions={() => {
            void engine.openSessionBrowser('all').catch((error: unknown) => { engine.reportError(error) })
          }}
          onEmptyInterrupt={() => {
            if (state.busy) engine.cancel()
            else requestExit()
          }}
        />
        <Footer
          mode={state.mode}
          hint={hint}
          model={state.model}
          contextUsage={state.contextUsage}
          planActive={state.planActive}
          goal={state.goal}
          activeJobs={state.jobs.length}
          imageCount={state.images.length + state.pendingAttachments.filter(item => item.kind === 'image').length}
          verbose={state.verbose}
        />
      </Box>
      </Box>
    </Box>
  )
}
