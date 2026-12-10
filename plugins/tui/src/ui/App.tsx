/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Root component: committed transcript in Ink's static region, the live area (running tools,
 * streaming text, working line), the prompt or one mutually-exclusive modal, and the footer.
 * Owns the global keys and reactive session prompt history.
 * @module my-personal-agent-tui/ui/App
 */
import { Box, Static, useInput, usePaste, useWindowSize } from 'ink'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { AskUserQuestionAnswerItem } from '@deepseek-ai/dsh-user-questions'
import { formatClipboardCopyHint, startClipboardWatcher } from '../clipboard-watch.ts'
import type { TuiEngine } from '../engine.ts'
import { HISTORY_LIMIT } from '../index.ts'
import { PromptInput } from './input.tsx'
import { displayWidth, prevGraphemeOffset } from './text.ts'
import {
  activityGroupHeight,
  ActivityGroupView,
  ApprovalPrompt,
  buildDetailLines,
  buildPreviewLines,
  collectDetailGroups,
  type DetailFocus,
  DetailPanel,
  detailPanelLayout,
  Footer,
  type FooterHintTone,
  Header,
  ImageViewer,
  imageViewerPreviewBounds,
  InboxDock,
  ItemView,
  ModelPicker,
  PluginPanel,
  PresetPicker,
  projectTranscript,
  QuestionPrompt,
  SessionBrowser,
  sortSubagentsForDisplay,
  Status,
  statusLabel,
  StreamView,
  SubagentPanel,
  type SubagentPanelFocus,
  subagentPanelLayout,
  type TranscriptEntry,
  WorkPanel,
  workPanelHeight,
} from './views.tsx'

/** Wait for window-manager resize animations to settle before clearing and replaying the screen. */
const RESIZE_REPAINT_DELAY_MS = 120

type ActiveModal = 'approval' | 'question' | 'model' | 'preset' | 'plugins' | 'agents' | 'image' | 'session' | null

interface AppProps {
  readonly engine: TuiEngine
  readonly version: string
  /** Terminal background the mark blends toward. */
  readonly background: string
  readonly initialHistory: readonly string[]
  readonly onPersistHistory: (entries: readonly string[]) => void
  readonly onClearScreen?: (preserveScrollback?: boolean) => void
  readonly watchClipboard?: boolean
  readonly onExit: () => void
}

function estimateWrappedLines(text: string, width: number): number {
  const cols = Math.max(20, width)
  return text.replace(/\r\n/g, '\n').split('\n')
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(Math.max(1, displayWidth(line)) / cols)), 0)
}

/** The whole terminal application. */
export function App({
  engine,
  version,
  background,
  initialHistory,
  onPersistHistory,
  onClearScreen,
  watchClipboard = false,
  onExit,
}: AppProps): ReactNode {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const { rows: termRows, columns: termCols } = useWindowSize()
  const [resizeEpoch, setResizeEpoch] = useState(0)
  const [history, setHistory] = useState<readonly string[]>(initialHistory)
  const prevSizeRef = useRef({ cols: termCols, rows: termRows })
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const onClearScreenRef = useRef(onClearScreen)
  onClearScreenRef.current = onClearScreen

  // Independent modal selection indices so overlapping modal updates never trample each other.
  const [approvalChoice, setApprovalChoice] = useState(0)
  const [questionChoice, setQuestionChoice] = useState(0)
  const [modelChoice, setModelChoice] = useState(0)
  const [effortIndex, setEffortIndex] = useState(0)
  const [presetChoice, setPresetChoice] = useState(0)
  const [pluginChoice, setPluginChoice] = useState(0)
  const [subagentChoice, setSubagentChoice] = useState(0)
  const [subagentPreviewScroll, setSubagentPreviewScroll] = useState(0)
  const [subagentFocus, setSubagentFocus] = useState<SubagentPanelFocus>('list')
  const [imageChoice, setImageChoice] = useState<number | null>(null)
  const [sessionChoice, setSessionChoice] = useState(0)
  const [previewScroll, setPreviewScroll] = useState(0)
  const [detailScroll, setDetailScroll] = useState(0)
  const [detailGroupIndex, setDetailGroupIndex] = useState(0)
  const [detailShowAll, setDetailShowAll] = useState(false)
  const [detailFocus, setDetailFocus] = useState<DetailFocus>('list')

  const [hint, setHint] = useState<{ readonly text: string; readonly tone: FooterHintTone } | null>(null)
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const exitArmed = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const menuOpenRef = useRef(false)
  const promptEmptyRef = useRef(true)

  const handleMenuOpenChange = useCallback((open: boolean) => { menuOpenRef.current = open }, [])
  const handleEmptyStateChange = useCallback((empty: boolean) => { promptEmptyRef.current = empty }, [])

  // Reflowing terminals wrap wide `<Static>` lines (side-by-side logo, user banners, tool rows)
  // and dynamic prompt boxes before SIGWINCH arrives. Once resize settles, clear BOTH the viewport
  // and scrollback (`preserveScrollback = false`, emitting `\x1b[2J\x1b[3J\x1b[H`) before remounting
  // `<Static>` via `resizeEpoch`. Keeping scrollback while replaying `<Static>` duplicates the
  // entire transcript on every resize and leaves stale wide-width banners in scrollback to reflow
  // into garbled lines; clearing first preserves the full conversation via the fresh replay alone.
  useEffect(() => {
    if (termCols === prevSizeRef.current.cols && termRows === prevSizeRef.current.rows) return
    prevSizeRef.current = { cols: termCols, rows: termRows }
    if (resizeTimerRef.current !== undefined) clearTimeout(resizeTimerRef.current)
    resizeTimerRef.current = setTimeout(() => {
      resizeTimerRef.current = undefined
      onClearScreenRef.current?.(false)
      setResizeEpoch(epoch => epoch + 1)
    }, RESIZE_REPAINT_DELAY_MS)
  }, [termCols, termRows])

  useEffect(() => () => {
    if (resizeTimerRef.current !== undefined) clearTimeout(resizeTimerRef.current)
    if (hintTimerRef.current !== undefined) clearTimeout(hintTimerRef.current)
    if (exitArmed.current !== undefined) clearTimeout(exitArmed.current)
  }, [])

  // Question answering state.
  const [questionIndex, setQuestionIndex] = useState(0)
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set())
  const [custom, setCustom] = useState<string | null>(null)
  const [answers, setAnswers] = useState<AskUserQuestionAnswerItem[]>([])

  // Mutually exclusive modal priority: urgent agent prompts preempt passive browsers/pickers.
  const activeModal: ActiveModal = state.approval !== null
    ? 'approval'
    : state.question !== null
      ? 'question'
      : state.modelChoices !== null
        ? 'model'
        : state.presetChoices !== null
          ? 'preset'
          : state.pluginPanel !== null
            ? 'plugins'
            : state.subagentPanel !== null
            ? 'agents'
            : state.imageViewer !== null
              ? 'image'
              : state.sessionBrowser !== null
                ? 'session'
                : null
  const picking = activeModal !== null

  useEffect(() => { setApprovalChoice(0) }, [state.approval])

  const browserOpen = activeModal === 'session'
  const browserLoading = state.sessionBrowser?.loading ?? false
  const browserScope = state.sessionBrowser?.scope ?? 'all'
  const browserHasNewRow = state.sessionBrowser !== null && state.sessionBrowser.query === ''
  const browserChoices = state.sessionBrowser?.choices
  const browserChoiceCount = browserChoices?.length ?? 0

  useEffect(() => {
    if (!browserOpen) {
      setSessionChoice(0)
      setPreviewScroll(0)
      return
    }
    if (!browserLoading) {
      setSessionChoice(browserHasNewRow && browserChoiceCount > 0 ? 1 : 0)
      setPreviewScroll(0)
    }
  }, [browserOpen, browserLoading, browserHasNewRow, browserScope, browserChoiceCount])

  const selectedSessionId = (() => {
    if (!browserOpen || browserChoices === undefined || browserChoices.length === 0) return undefined
    const total = browserChoices.length + (browserHasNewRow ? 1 : 0)
    const idx = Math.min(sessionChoice, total - 1)
    if (browserHasNewRow && idx === 0) return undefined
    return browserChoices[browserHasNewRow ? idx - 1 : idx]?.id
  })()

  useEffect(() => {
    if (selectedSessionId !== undefined) {
      setPreviewScroll(0)
      void engine.loadSessionPreview(selectedSessionId)
    }
  }, [engine, selectedSessionId])

  const orderedSubagents = useMemo(
    () => sortSubagentsForDisplay(state.subagents),
    [state.subagents],
  )
  const activeSubagentCount = useMemo(
    () => state.subagents.filter(item => item.status === 'running').length,
    [state.subagents],
  )
  const agentsOpen = activeModal === 'agents'
  const safeSubagentChoice = orderedSubagents.length === 0
    ? 0
    : Math.min(subagentChoice, orderedSubagents.length - 1)
  const selectedSubagent = agentsOpen ? orderedSubagents[safeSubagentChoice] : undefined

  useEffect(() => {
    if (!agentsOpen) {
      setSubagentChoice(0)
      setSubagentPreviewScroll(0)
      setSubagentFocus('list')
    }
  }, [agentsOpen])

  useEffect(() => {
    if (selectedSubagent !== undefined) {
      setSubagentPreviewScroll(0)
      void engine.loadSubagentPreview(selectedSubagent.id)
    }
  }, [engine, selectedSubagent?.id])

  const { committed, activeGroup } = useMemo(
    () => projectTranscript(state.done, state.live, state.busy, state.currentTurn),
    [state.done, state.live, state.busy, state.currentTurn],
  )
  const detailGroups = useMemo(
    () => collectDetailGroups(state.done, state.live),
    [state.done, state.live],
  )
  const detailOpen = !picking && state.verbose
  const streamingReplyText = state.stream !== null && state.stream.text.trim() !== ''
  const showLiveTicker = !picking && !detailOpen && !streamingReplyText
  const liveTickerTailLines = termRows >= 28 ? 4 : 2
  const activeGroupRows = activeGroup === null
    ? 0
    : activityGroupHeight(activeGroup, showLiveTicker, liveTickerTailLines)
  const dynamicMaxHeight = Math.max(8, termRows - 2)
  const dynamicMaxWidth = Math.max(20, termCols - 2)
  const workRows = workPanelHeight(state.goal, state.todos, state.jobs, state.subagents)
  const bottomDockRows = 5 + workRows + state.inbox.length + (state.pendingAttachments.length > 0 ? 1 : 0)
  const chromeRows = 12 + activeGroupRows + state.inbox.length + workRows
    + (state.pendingAttachments.length > 0 ? 1 : 0)
  const dynamicBudget = Math.max(4, termRows - chromeRows)

  const safeDetailGroupIndex = detailGroups.length === 0
    ? 0
    : Math.max(0, Math.min(detailGroupIndex, detailGroups.length - 1))
  const hasVisibleStream = state.stream !== null
    && (streamingReplyText || (state.stream.reasoning.trim() !== '' && !detailOpen))
  const streamMaxRows = detailOpen && hasVisibleStream ? Math.max(4, Math.floor(dynamicBudget / 2)) : dynamicBudget
  const detailMaxRows = hasVisibleStream
    ? Math.max(8, dynamicBudget - streamMaxRows)
    : Math.max(8, Math.min(26, dynamicBudget))
  const detailLayout = useMemo(
    () => detailPanelLayout(detailMaxRows, dynamicMaxWidth, detailGroups.length, detailShowAll),
    [detailMaxRows, dynamicMaxWidth, detailGroups.length, detailShowAll],
  )
  const effectiveDetailFocus: DetailFocus = detailLayout.split ? detailFocus : 'content'
  const detailMaxScroll = useMemo(() => {
    if (!detailOpen) return 0
    const lines = buildDetailLines(detailGroups, safeDetailGroupIndex, detailShowAll, detailLayout.contentWidth)
    return Math.max(0, lines.length - detailLayout.contentRows)
  }, [detailOpen, detailGroups, safeDetailGroupIndex, detailShowAll, detailLayout.contentWidth, detailLayout.contentRows])

  const viewerOpen = activeModal === 'image'
  const viewerImages = state.imageViewer?.images
  const viewerImageCount = viewerImages?.length ?? 0
  useEffect(() => {
    if (!viewerOpen) setImageChoice(null)
    else if (viewerImageCount > 0) setImageChoice(prev => prev === null ? viewerImageCount - 1 : Math.min(prev, viewerImageCount - 1))
  }, [viewerOpen, viewerImageCount])

  // Default to the latest image immediately on the first open render to avoid a double `magick` spawn.
  const effectiveImageIndex = viewerImageCount === 0
    ? 0
    : Math.min(imageChoice ?? (viewerImageCount - 1), viewerImageCount - 1)
  const selectedGalleryImageId = viewerOpen && viewerImages !== undefined && viewerImages.length > 0
    ? viewerImages[effectiveImageIndex]?.id
    : undefined
  const galleryMaxRows = Math.max(8, Math.min(26, dynamicMaxHeight - bottomDockRows - 2))
  const galleryBounds = imageViewerPreviewBounds(dynamicMaxWidth, galleryMaxRows)
  useEffect(() => {
    if (selectedGalleryImageId !== undefined) {
      void engine.renderGalleryPreview(selectedGalleryImageId, galleryBounds.cols, galleryBounds.rows)
    }
  }, [engine, selectedGalleryImageId, galleryBounds.cols, galleryBounds.rows])

  useEffect(() => {
    const models = state.modelChoices
    if (models === null || models.length === 0) return
    const currentIdx = Math.max(0, models.findIndex(item => item.provider === state.provider && item.model === state.model))
    setModelChoice(currentIdx)
    const efforts = models[currentIdx]?.efforts ?? []
    const eIdx = state.effort === undefined ? -1 : efforts.findIndex(level => String(level) === state.effort)
    setEffortIndex(eIdx >= 0 ? eIdx : Math.max(0, efforts.length - 1))
  }, [state.modelChoices, state.provider, state.model, state.effort])

  // The plugin selection follows the same plugin when a refresh moves it between groups.
  const pluginRowsBefore = useRef<readonly { readonly name: string }[] | null>(null)
  useEffect(() => {
    const before = pluginRowsBefore.current
    const rows = state.pluginPanel?.rows ?? null
    pluginRowsBefore.current = rows
    if (rows === null) return
    if (before === null) {
      setPluginChoice(0)
      return
    }
    setPluginChoice((current) => {
      const name = before[Math.min(current, before.length - 1)]?.name
      const index = name === undefined ? -1 : rows.findIndex(row => row.name === name)
      return index >= 0 ? index : Math.min(current, Math.max(0, rows.length - 1))
    })
  }, [state.pluginPanel])

  useEffect(() => {
    const presets = state.presetChoices
    if (presets === null || presets.length === 0) return
    const currentIdx = presets.findIndex(item => item.id === state.agentPreset)
    setPresetChoice(currentIdx >= 0 ? currentIdx : 0)
  }, [state.presetChoices, state.agentPreset])

  useEffect(() => {
    setQuestionChoice(0)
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
    setQuestionChoice(0)
    setChecked(new Set())
    setCustom(null)
  }

  const flash = useCallback((text: string, ms = 2000, tone: FooterHintTone = 'warn'): void => {
    if (hintTimerRef.current !== undefined) clearTimeout(hintTimerRef.current)
    setHint({ text, tone })
    hintTimerRef.current = setTimeout(() => {
      hintTimerRef.current = undefined
      setHint(null)
    }, ms)
  }, [])

  useEffect(() => {
    engine.setToastListener?.((text) => { flash(text, 3000, 'info') })
    return () => { engine.setToastListener?.(undefined) }
  }, [engine, flash])

  useEffect(() => {
    if (!watchClipboard) return
    const watcher = startClipboardWatcher({
      onCopy: ({ chars }) => {
        flash(formatClipboardCopyHint(chars), 2500, 'info')
      },
    })
    return () => { watcher.stop() }
  }, [watchClipboard, flash])

  const recordHistory = (text: string): void => {
    if (text.trim() === '') return
    setHistory((prev) => {
      if (prev.at(-1) === text) return prev
      const next = [...prev, text].slice(-HISTORY_LIMIT)
      onPersistHistory(next)
      return next
    })
  }

  const requestExit = (): void => {
    if (exitArmed.current !== undefined) {
      clearTimeout(exitArmed.current)
      exitArmed.current = undefined
      onExit()
      return
    }
    flash('Press Ctrl+C again to exit', 1500)
    exitArmed.current = setTimeout(() => { exitArmed.current = undefined }, 1500)
  }

  const activeQuestion = state.question?.items[questionIndex]
  const activeQuestionChromeRows = activeQuestion === undefined
    ? 0
    : 7
      + estimateWrappedLines(activeQuestion.question, dynamicMaxWidth - 6)
      + (activeQuestion.options?.length ?? 0) + 1
      + (activeQuestion.options ?? []).reduce((sum, opt) =>
        sum + (opt.description === undefined ? 0 : estimateWrappedLines(opt.description, dynamicMaxWidth - 10)), 0)
      + (custom !== null ? 2 : 0)
  const questionMaxDetailRows = Math.max(4, dynamicMaxHeight - activeGroupRows - activeQuestionChromeRows - bottomDockRows)
  const sessionBrowserMaxRows = Math.max(8, Math.min(24, dynamicMaxHeight - bottomDockRows - 2))
  const subagentLayout = useMemo(
    () => subagentPanelLayout(sessionBrowserMaxRows, dynamicMaxWidth),
    [sessionBrowserMaxRows, dynamicMaxWidth],
  )
  const canFocusSubagentContent = subagentLayout.previewRows > 0 && selectedSubagent !== undefined
  const effectiveSubagentFocus: SubagentPanelFocus = canFocusSubagentContent ? subagentFocus : 'list'
  const subagentPreviewMaxScroll = useMemo(() => {
    if (!agentsOpen || subagentLayout.previewRows <= 0) return 0
    const preview = state.subagentPanel?.preview
    if (preview === null || preview === undefined || preview.loading || preview.error !== undefined) return 0
    const lines = buildPreviewLines(preview, subagentLayout.rightWidth)
    return Math.max(0, lines.length - subagentLayout.previewBodyRows)
  }, [agentsOpen, state.subagentPanel?.preview, subagentLayout.previewRows, subagentLayout.rightWidth, subagentLayout.previewBodyRows])

  // Keep bracketed paste active inside modals that accept text input (session search & custom answer).
  usePaste((pasted) => {
    const clean = pasted.replace(/\r?\n/g, ' ')
    if (activeModal === 'session' && state.sessionBrowser !== null) {
      engine.setSessionBrowserQuery(state.sessionBrowser.query + clean)
      setSessionChoice(0)
      setPreviewScroll(0)
    } else if (activeModal === 'question' && custom !== null) {
      setCustom(prev => (prev ?? '') + clean)
    }
  }, { isActive: activeModal === 'session' || (activeModal === 'question' && custom !== null) })

  useInput((input, key) => {
    if (key.ctrl && input === 'd') {
      if (!picking && !state.busy && promptEmptyRef.current) onExit()
      return
    }
    if (key.ctrl && input === 'o') {
      const next = engine.toggleVerbose()
      setDetailScroll(0)
      setDetailShowAll(false)
      setDetailGroupIndex(Math.max(0, detailGroups.length - 1))
      setDetailFocus(detailGroups.length > 1 ? 'list' : 'content')
      flash(next ? 'Details open (↑/↓ select · →/enter scroll · ctrl+o/esc close)' : 'Compact view restored', 2500)
      return
    }
    if (detailOpen) {
      const stepGroup = (delta: number): void => {
        if (detailGroups.length === 0) return
        setDetailShowAll(false)
        setDetailGroupIndex((prev) => {
          const cur = Math.max(0, Math.min(prev, detailGroups.length - 1))
          return (cur + delta + detailGroups.length) % detailGroups.length
        })
        setDetailScroll(0)
      }
      if (key.escape || (key.ctrl && input === 'c')) {
        engine.toggleVerbose()
        setDetailScroll(0)
        flash('Compact view restored', 1500)
        return
      }
      if (key.pageUp || (key.upArrow && (key.shift || key.meta))) {
        setDetailScroll(value => Math.max(0, Math.min(value, detailMaxScroll) - 8))
        return
      }
      if (key.pageDown || (key.downArrow && (key.shift || key.meta))) {
        setDetailScroll(value => Math.min(detailMaxScroll, value + 8))
        return
      }
      if (input === '[') {
        stepGroup(-1)
        return
      }
      if (input === ']') {
        stepGroup(1)
        return
      }
      if (key.tab || input.toLowerCase() === 'a') {
        if (detailGroups.length > 1) {
          setDetailShowAll((prev) => {
            const next = !prev
            setDetailFocus(next ? 'content' : 'list')
            return next
          })
          setDetailScroll(0)
        }
        return
      }
      if (/^[1-9]$/.test(input)) {
        const idx = Number(input) - 1
        if (idx < detailGroups.length) {
          setDetailShowAll(false)
          setDetailGroupIndex(idx)
          setDetailScroll(0)
        }
        return
      }
      if (key.home || input === 'g') {
        setDetailScroll(0)
        return
      }
      if (key.end || input === 'G') {
        setDetailScroll(detailMaxScroll)
        return
      }
      if (effectiveDetailFocus === 'list') {
        if (key.upArrow || input === 'k') {
          stepGroup(-1)
          return
        }
        if (key.downArrow || input === 'j') {
          stepGroup(1)
          return
        }
        if (key.rightArrow || key.return || input === 'l') {
          setDetailFocus('content')
          return
        }
        return
      }
      // Content focus: ↑/↓ scroll output, ← returns to split list (or steps group when single-pane).
      if (key.upArrow || input === 'k') {
        setDetailScroll(value => Math.max(0, Math.min(value, detailMaxScroll) - 2))
        return
      }
      if (key.downArrow || input === 'j') {
        setDetailScroll(value => Math.min(detailMaxScroll, value + 2))
        return
      }
      if (key.leftArrow || input === 'h') {
        if (detailLayout.split) setDetailFocus('list')
        else stepGroup(-1)
        return
      }
      if (key.rightArrow || input === 'l') {
        if (!detailLayout.split) stepGroup(1)
        return
      }
      return
    }
    if (key.tab && key.shift) {
      if (!picking) engine.cycleMode()
      return
    }
    if (activeModal === 'approval') {
      const lower = input.toLowerCase()
      if (key.upArrow || key.downArrow) setApprovalChoice(value => (value + 1) % 2)
      else if (input === '1' || lower === 'y') engine.answerApproval('allowed-once')
      else if (input === '2' || lower === 'n' || key.escape) engine.answerApproval('rejected')
      else if (key.return) engine.answerApproval(approvalChoice === 0 ? 'allowed-once' : 'rejected')
      else if (key.ctrl && input === 'c') engine.answerApproval('rejected')
      return
    }
    if (activeModal === 'question' && state.question !== null) {
      const item = state.question.items[questionIndex]
      if (item === undefined) return
      const options = item.options ?? []
      const rows = options.length + 1
      if (custom !== null) {
        if (key.escape || (key.ctrl && input === 'c')) setCustom(null)
        else if (key.return) {
          if (custom.trim() !== '') answer({ id: item.id, selected: [], custom: custom.trim() })
        } else if (key.backspace || key.delete) {
          const prev = prevGraphemeOffset(custom, custom.length)
          setCustom(custom.slice(0, prev))
        } else if (key.ctrl && input === 'u') {
          setCustom('')
        } else if (!key.ctrl && !key.meta && input !== '') {
          setCustom(custom + input.replace(/\r\n?/g, ' '))
        }
        return
      }
      if (key.upArrow) setQuestionChoice(value => (value + rows - 1) % rows)
      else if (key.downArrow) setQuestionChoice(value => (value + 1) % rows)
      else if (key.escape || (key.ctrl && input === 'c')) engine.dismissQuestion()
      else if (input === ' ' && item.multiSelect === true && questionChoice < options.length) {
        const next = new Set(checked)
        if (next.has(questionChoice)) next.delete(questionChoice)
        else next.add(questionChoice)
        setChecked(next)
      } else if (/^[1-9]$/.test(input) && Number(input) <= options.length && item.multiSelect !== true) {
        answer({ id: item.id, selected: [options[Number(input) - 1]!.label] })
      } else if (key.return) {
        if (questionChoice === options.length) setCustom('')
        else if (item.multiSelect === true) {
          const picked = [...(checked.size === 0 ? new Set([questionChoice]) : checked)]
            .sort((a, b) => a - b)
            .map(index => options[index]!.label)
          answer({ id: item.id, selected: picked })
        } else answer({ id: item.id, selected: [options[questionChoice]!.label] })
      }
      return
    }
    if (activeModal === 'model' && state.modelChoices !== null) {
      const models = state.modelChoices
      if (models.length === 0) {
        if (key.escape || (key.ctrl && input === 'c')) engine.selectModel(undefined)
        return
      }
      const safeIdx = Math.min(modelChoice, models.length - 1)
      const moveModel = (delta: number): void => {
        const nextIdx = (safeIdx + delta + models.length) % models.length
        setModelChoice(nextIdx)
        const efforts = models[nextIdx]?.efforts ?? []
        const eIdx = state.effort === undefined ? -1 : efforts.findIndex(level => String(level) === state.effort)
        setEffortIndex(eIdx >= 0 ? eIdx : Math.max(0, efforts.length - 1))
      }
      const active = models[safeIdx]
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
    if (activeModal === 'preset' && state.presetChoices !== null) {
      const presets = state.presetChoices
      if (presets.length === 0) {
        if (key.escape || (key.ctrl && input === 'c')) void engine.selectPreset(undefined)
        return
      }
      const safeIdx = Math.min(presetChoice, presets.length - 1)
      const active = presets[safeIdx]
      if (key.upArrow) setPresetChoice((safeIdx + presets.length - 1) % presets.length)
      else if (key.downArrow) setPresetChoice((safeIdx + 1) % presets.length)
      else if (key.return && active !== undefined) {
        void engine.selectPreset(active).catch((error: unknown) => { engine.reportError(error) })
      } else if (key.escape || (key.ctrl && input === 'c')) {
        void engine.selectPreset(undefined)
      }
      return
    }
    if (activeModal === 'plugins' && state.pluginPanel !== null) {
      const rows = state.pluginPanel.rows
      const safeIdx = Math.min(pluginChoice, Math.max(0, rows.length - 1))
      const active = rows[safeIdx]
      if (key.escape || (key.ctrl && input === 'c') || input === 'q') engine.closePluginPanel()
      else if (rows.length === 0) return
      else if (key.upArrow) setPluginChoice((safeIdx + rows.length - 1) % rows.length)
      else if (key.downArrow) setPluginChoice((safeIdx + 1) % rows.length)
      else if (active !== undefined && (key.return || input === ' ')) engine.pluginPanelAction(active, 'toggle-web')
      else if (active !== undefined && input === 'x') engine.pluginPanelAction(active, 'exclude')
      else if (active !== undefined && input === 'r') engine.pluginPanelAction(active, 'retry')
      return
    }
    if (activeModal === 'agents' && state.subagentPanel !== null) {
      const total = orderedSubagents.length
      const stepSubagent = (delta: number): void => {
        if (total === 0) return
        setSubagentChoice((safeSubagentChoice + delta + total) % total)
        setSubagentPreviewScroll(0)
      }
      const scrollPreviewUp = (step: number): void => {
        setSubagentPreviewScroll(value => Math.min(subagentPreviewMaxScroll, Math.min(value, subagentPreviewMaxScroll) + step))
      }
      const scrollPreviewDown = (step: number): void => {
        setSubagentPreviewScroll(value => Math.max(0, Math.min(value, subagentPreviewMaxScroll) - step))
      }
      if (key.escape || (key.ctrl && input === 'c')) {
        engine.closeSubagentPanel()
      } else if (key.pageUp || (key.upArrow && (key.shift || key.meta))) {
        scrollPreviewUp(6)
      } else if (key.pageDown || (key.downArrow && (key.shift || key.meta))) {
        scrollPreviewDown(6)
      } else if (key.home || input === 'g') {
        setSubagentPreviewScroll(subagentPreviewMaxScroll)
      } else if (key.end || input === 'G') {
        setSubagentPreviewScroll(0)
      } else if (input === '[') {
        stepSubagent(-1)
      } else if (input === ']') {
        stepSubagent(1)
      } else if (key.tab && canFocusSubagentContent) {
        setSubagentFocus(prev => (prev === 'list' ? 'content' : 'list'))
      } else if (input.toLowerCase() === 'r' && selectedSubagent !== undefined) {
        void engine.loadSubagentPreview(selectedSubagent.id, true)
        flash(`Refreshed ${selectedSubagent.name}`, 1200, 'info')
      } else if (input.toLowerCase() === 'x' && selectedSubagent !== undefined) {
        if (selectedSubagent.status !== 'running') {
          flash(`${selectedSubagent.name} is already ${selectedSubagent.status}`, 1800, 'info')
        } else if (engine.interruptSubagent(selectedSubagent.id)) {
          flash(`Interrupt requested for ${selectedSubagent.name}`, 2000, 'warn')
        }
      } else if (effectiveSubagentFocus === 'list') {
        if (key.upArrow || input === 'k') {
          stepSubagent(-1)
        } else if (key.downArrow || input === 'j') {
          stepSubagent(1)
        } else if ((key.rightArrow || key.return || input === 'l') && canFocusSubagentContent) {
          setSubagentFocus('content')
        }
      } else {
        // Content focus: ↑/↓ scroll transcript, ← returns to the subagent list.
        if (key.upArrow || input === 'k') {
          scrollPreviewUp(2)
        } else if (key.downArrow || input === 'j') {
          scrollPreviewDown(2)
        } else if (key.leftArrow || input === 'h') {
          setSubagentFocus('list')
        }
      }
      return
    }
    if (activeModal === 'image' && state.imageViewer !== null) {
      const images = state.imageViewer.images
      const safeSelected = effectiveImageIndex
      if (key.upArrow && images.length > 0) {
        setImageChoice((safeSelected + images.length - 1) % images.length)
      } else if (key.downArrow && images.length > 0) {
        setImageChoice((safeSelected + 1) % images.length)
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
    if (activeModal === 'session' && state.sessionBrowser !== null) {
      const browser = state.sessionBrowser
      const choices = browser.choices
      const showNewRow = browser.query === ''
      const totalRows = choices.length + (showNewRow ? 1 : 0)
      const safeSelected = totalRows === 0 ? 0 : Math.min(sessionChoice, totalRows - 1)
      const previewScrollCap = Math.max(0, (browser.preview?.messages.length ?? 0) * 12)
      if (key.rightArrow && browser.query === '') {
        engine.closeSessionBrowser()
      } else if (key.escape) {
        if (browser.query !== '') {
          engine.setSessionBrowserQuery('')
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
          setPreviewScroll(0)
        }
      } else if (key.tab) {
        engine.toggleSessionBrowserScope()
        setPreviewScroll(0)
      } else if (key.pageUp || (key.upArrow && (key.shift || key.meta))) {
        setPreviewScroll(value => Math.min(previewScrollCap, value + 6))
      } else if (key.pageDown || (key.downArrow && (key.shift || key.meta))) {
        setPreviewScroll(value => Math.max(0, value - 6))
      } else if (key.upArrow && totalRows > 0) {
        setSessionChoice((safeSelected + totalRows - 1) % totalRows)
        setPreviewScroll(0)
      } else if (key.downArrow && totalRows > 0) {
        setSessionChoice((safeSelected + 1) % totalRows)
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
          const prev = prevGraphemeOffset(browser.query, browser.query.length)
          engine.setSessionBrowserQuery(browser.query.slice(0, prev))
          setSessionChoice(0)
          setPreviewScroll(0)
        }
      } else if (!key.ctrl && !key.meta && input !== '') {
        engine.setSessionBrowserQuery(browser.query + input.replace(/\r\n?/g, ' '))
        setSessionChoice(0)
        setPreviewScroll(0)
      }
      return
    }
    if (key.escape && !menuOpenRef.current) {
      if (state.busy) engine.cancel()
      else if (state.verbose) {
        engine.toggleVerbose()
        setDetailScroll(0)
        flash('Compact view restored', 1500)
      }
    }
  })

  return (
    <Box flexDirection="column">
      <Static key={`${state.viewEpoch}-${resizeEpoch}`} items={committed as TranscriptEntry[]} style={{ width: termCols }}>
        {entry => entry.kind === 'activity'
          ? <ActivityGroupView key={entry.id} tools={entry.tools} maxCols={dynamicMaxWidth} />
          : entry.item.kind === 'header'
            ? (
              <Header
                key={entry.id}
                model={state.model}
                effort={state.effort}
                cwd={state.cwd}
                version={version}
                background={background}
                subagentsEnabled={state.subagentsEnabled}
                agentPresetLabel={state.agentPresetLabel}
                columns={termCols}
                sessionTitle={state.sessionTitle}
              />
            )
            : <ItemView key={entry.id} item={entry.item} verbose={state.verbose} maxCols={dynamicMaxWidth} />}
      </Static>
      <Box flexDirection="column" marginRight={2} maxHeight={dynamicMaxHeight} overflowX="hidden" overflowY="hidden">
        {activeGroup !== null && (
          <ActivityGroupView
            tools={activeGroup}
            live={showLiveTicker}
            maxTailLines={liveTickerTailLines}
            maxCols={dynamicMaxWidth}
          />
        )}
        {state.stream !== null && (
          <StreamView
            text={state.stream.text}
            reasoning={state.stream.reasoning}
            verbose={state.verbose && !detailOpen}
            showReasoning={!detailOpen}
            maxRows={streamMaxRows}
            maxCols={dynamicMaxWidth}
          />
        )}
        {detailOpen && (
          <DetailPanel
            groups={detailGroups}
            selectedIndex={safeDetailGroupIndex}
            focus={effectiveDetailFocus}
            showAll={detailShowAll}
            maxRows={detailMaxRows}
            maxCols={dynamicMaxWidth}
            scroll={detailScroll}
          />
        )}
        {state.busy && activeModal !== 'approval' && activeModal !== 'question' && (
          <Status
            startedAt={state.turnStartedAt}
            outputTokens={state.outputTokens}
            label={statusLabel(state.live, state.stream)}
          />
        )}
        {activeModal === 'approval' && state.approval !== null && (
          <ApprovalPrompt approval={state.approval} selected={approvalChoice} />
        )}
        {activeModal === 'session' && state.sessionBrowser !== null && (
          <SessionBrowser
            browser={state.sessionBrowser}
            selected={sessionChoice}
            previewScroll={previewScroll}
            currentCwd={state.cwd}
            maxRows={sessionBrowserMaxRows}
            maxCols={dynamicMaxWidth}
          />
        )}
        {activeModal === 'agents' && state.subagentPanel !== null && (
          <SubagentPanel
            subagents={state.subagents}
            subagentLimit={state.subagentLimit}
            panel={state.subagentPanel}
            selected={safeSubagentChoice}
            focus={effectiveSubagentFocus}
            previewScroll={subagentPreviewScroll}
            mainModel={state.model}
            maxRows={sessionBrowserMaxRows}
            maxCols={dynamicMaxWidth}
          />
        )}
        {activeModal === 'image' && state.imageViewer !== null && (
          <ImageViewer
            viewer={state.imageViewer}
            selected={effectiveImageIndex}
            maxRows={galleryMaxRows}
            maxCols={dynamicMaxWidth}
          />
        )}
        {activeModal === 'model' && state.modelChoices !== null && (
          <ModelPicker
            choices={state.modelChoices}
            selected={Math.min(modelChoice, Math.max(0, state.modelChoices.length - 1))}
            effortIndex={effortIndex}
            currentProvider={state.provider}
            currentModel={state.model}
          />
        )}
        {activeModal === 'preset' && state.presetChoices !== null && (
          <PresetPicker
            choices={state.presetChoices}
            selected={Math.min(presetChoice, Math.max(0, state.presetChoices.length - 1))}
            currentPreset={state.agentPreset}
            locked={state.agentPresetLocked}
            maxCols={dynamicMaxWidth}
          />
        )}
        {activeModal === 'plugins' && state.pluginPanel !== null && (
          <PluginPanel
            rows={state.pluginPanel.rows}
            selected={Math.min(pluginChoice, Math.max(0, state.pluginPanel.rows.length - 1))}
            maxCols={dynamicMaxWidth}
          />
        )}
        {activeModal === 'question' && state.question !== null && activeQuestion !== undefined && (
          <QuestionPrompt
            item={activeQuestion}
            position={questionIndex}
            total={state.question.items.length}
            selected={questionChoice}
            checked={checked}
            custom={custom}
            maxDetailRows={questionMaxDetailRows}
            maxCols={dynamicMaxWidth}
          />
        )}
        <Box marginTop={1} flexDirection="column" flexShrink={0}>
          <WorkPanel
            goal={state.goal}
            todos={state.todos}
            jobs={state.jobs}
            subagents={state.subagents}
            subagentLimit={state.subagentLimit}
            mainModel={state.model}
            maxCols={dynamicMaxWidth}
          />
          <InboxDock items={state.inbox} />
          <PromptInput
            active={!picking && !detailOpen}
            busy={state.busy}
            cwd={state.cwd}
            commands={engine.commands()}
            history={history}
            attachments={state.pendingAttachments}
            onMenuOpenChange={handleMenuOpenChange}
            onEmptyStateChange={handleEmptyStateChange}
            onSubmit={(text, delivery) => {
              recordHistory(text)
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
            agentPreset={state.agentPreset}
            agentPresetLabel={state.agentPresetLabel}
            hint={hint?.text ?? null}
            hintTone={hint?.tone ?? 'warn'}
            model={state.model}
            contextUsage={state.contextUsage}
            planActive={state.planActive}
            goal={state.goal}
            activeSubagents={activeSubagentCount}
            totalSubagents={state.subagents.length}
            subagentLimit={state.subagentLimit}
            activeJobs={state.jobs.length}
            imageCount={state.images.length + state.pendingAttachments.filter(item => item.kind === 'image').length}
            mcpIssueCount={state.mcpIssueCount}
            sessionTitle={state.sessionTitle}
            maxCols={dynamicMaxWidth}
            verbose={state.verbose}
          />
        </Box>
      </Box>
    </Box>
  )
}
