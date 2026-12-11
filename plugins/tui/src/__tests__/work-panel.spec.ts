import { createElement } from 'react'
import { renderToString } from 'ink'
import { describe, expect, it } from 'vitest'
import { WorkPanel, workPanelHeight } from '../ui/views.tsx'

describe('WorkPanel', () => {
  it('keeps multi-line job labels, todos and goals on the rows workPanelHeight budgets', () => {
    const goal = { phase: 'running', rounds: 1, maxRounds: 5, objective: 'line one\nline two\nline three' } as never
    const todos = [{ content: 'step a\nstep a detail', status: 'in_progress' }] as never
    const jobs = [{ id: '1', kind: 'bash', label: "python3 - <<'PY'\nimport json\nfor i in range(3):\n    print(i)\nPY", status: 'running' }] as never
    const out = renderToString(createElement(WorkPanel, { goal, todos, jobs, subagents: [], subagentLimit: null, mainModel: '', maxCols: 100 }), { columns: 100 })
    const rows = out.split('\n').filter(line => line.trim() !== '')
    expect(rows.length).toBe(workPanelHeight(goal, todos, jobs, []))
    expect(out).toContain("python3 - <<'PY' import json")
  })
})
