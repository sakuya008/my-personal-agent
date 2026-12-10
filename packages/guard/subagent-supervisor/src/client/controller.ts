/** Staged settings form over the Host's `subagent-supervisor` settings section. */

import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  SettingsFormModel, settingsNumberField,
  type SettingsFieldSpec, type SettingsFieldState, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { BOOLEAN_FIELDS, NUMBER_FIELDS, type SupervisorSettings } from '../fields.ts'

/** A boolean field of the supervisor settings. */
export type BooleanField = typeof BOOLEAN_FIELDS[number]
/** A numeric field of the supervisor settings. */
export type NumberField = keyof typeof NUMBER_FIELDS

/** Effective values and drafts the settings page renders. */
export type SupervisorFormState = SettingsFormShell & Record<BooleanField | NumberField, SettingsFieldState>

/** Observable state and staged write actions bound by the slot renderer. */
export interface SupervisorFormFace extends SettingsFormActions {
  hooks: {
    supervisorForm: SnapshotStore<SupervisorFormState>
  }
}

/** Stage a boolean as the text `true` or `false`. */
function booleanField(field: BooleanField): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'boolean' ? String(value) : '',
    parse: (text) => {
      if (text === 'true') return { kind: 'set', value: true }
      if (text === 'false') return { kind: 'set', value: false }
      return undefined
    },
  }
}

/** Stage a non-negative safe integer. */
function countField(field: NumberField): SettingsFieldSpec {
  const numeric = settingsNumberField(field)
  const minimum = NUMBER_FIELDS[field]
  return {
    ...numeric,
    parse: (text) => {
      const write = numeric.parse(text)
      if (write?.kind !== 'set') return write
      const value = write.value as number
      return Number.isSafeInteger(value) && value >= minimum && !Object.is(value, -0) ? write : undefined
    },
  }
}

const NUMBER_FIELD_NAMES = Object.keys(NUMBER_FIELDS) as NumberField[]

/** Bind every supervisor field to one staged settings form. */
export class SupervisorFormController {
  private readonly form: SettingsFormModel<SupervisorSettings>
  private readonly store: SnapshotStore<SupervisorFormState>

  /** @param scope - The Host's `subagent-supervisor` settings section. */
  constructor(scope: SettingsFormScope<SupervisorSettings>) {
    this.form = new SettingsFormModel(scope, [...BOOLEAN_FIELDS.map(booleanField), ...NUMBER_FIELD_NAMES.map(countField)])
    this.store = this.form.bind(() => {
      const fields = {} as Record<BooleanField | NumberField, SettingsFieldState>
      for (const field of [...BOOLEAN_FIELDS, ...NUMBER_FIELD_NAMES]) fields[field] = this.form.field(field)
      return { ...this.form.shell(), ...fields }
    })
  }

  /**
   * Bind the form to the slot renderer.
   * @returns The form snapshot and staged write actions.
   */
  inject(): SupervisorFormFace {
    return { hooks: { supervisorForm: this.store }, ...this.form.actions() }
  }

  /** Release accepted-value subscriptions. */
  dispose(): void { this.form.dispose() }
}
