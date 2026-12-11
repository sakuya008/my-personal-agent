/** Settings page of the subagent supervisor bundle. */

import { useId, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { SettingsForm, SettingsValueField, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SettingsFieldState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BooleanField, NumberField, SupervisorFormFace, SupervisorFormState } from './controller.ts'
import { formLabels, type NS } from './locales.ts'
import css from './SupervisorSettings.module.css'

/** Framework-derived props of the bundle settings page. */
export type SupervisorSettingsProps = PropsRuntime<'plugins.bundle.config'>
  & PropsLocale<typeof NS> & InjectFace<SupervisorFormFace>

type Translate = SupervisorSettingsProps['t']

interface FieldRowProps {
  readonly t: Translate
  readonly state: SupervisorFormState
  readonly edit: SupervisorFormFace['edit']
  readonly resetField: SupervisorFormFace['resetField']
}

function BooleanRow(props: FieldRowProps & { readonly field: BooleanField }) {
  const { t, state, field } = props
  const value: SettingsFieldState = state[field]
  const hintId = useId()
  return (
    <div className={css.toggle}>
      <div className={css.toggleText}>
        <span className={css.toggleLabel}>{t(field)}</span>
        <span className={css.hint} id={hintId}>{t(`${field}Hint`)}</span>
      </div>
      <div className={css.toggleControls}>
        {value.overridden
          ? <button type="button" className={css.reset} disabled={!state.writable || state.saving} onClick={() => { props.resetField(field) }}>{t('reset')}</button>
          : null}
        <Switch checked={value.text === 'true'} label={t(field)} describedBy={hintId}
          disabled={!state.writable || state.saving}
          onChange={(next) => { props.edit(field, String(next)) }} />
      </div>
    </div>
  )
}

function NumberRow(props: FieldRowProps & { readonly field: NumberField }) {
  const { t, state, field } = props
  return (
    <div className={css.number}>
      <SettingsValueField id={`plugin-config-subagent-supervisor-${field}`} label={t(field)} hint={t(`${field}Hint`)}
        overriddenLabel={t('overridden')} resetLabel={t('reset')} invalidLabel={t('invalidCount')}
        numeric disabled={!state.writable || state.saving} {...state[field]}
        onEdit={(text) => { props.edit(field, text) }} onReset={() => { props.resetField(field) }} />
    </div>
  )
}

/**
 * Render the supervisor settings with one save control.
 * @param props - Locale, the staged form, and its actions.
 * @returns The one-line description for `summary`, otherwise the form.
 */
export function SupervisorSettings(props: SupervisorSettingsProps) {
  const { t } = props
  const state = props.useSupervisorForm(snapshot => snapshot)
  const headingId = useId()
  if (props.view === 'summary') return t('description')
  const row = { t, state, edit: props.edit, resetField: props.resetField }
  const section = (key: string, title: string, children: ReactNode) => (
    <section className={css.section} aria-labelledby={`${headingId}-${key}`}>
      <h3 className={css.heading} id={`${headingId}-${key}`}>{title}</h3>
      {children}
    </section>
  )
  return (
    <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
      {section('general', t('sectionGeneral'), <BooleanRow {...row} field="enabled" />)}
      {section('wait', t('sectionWait'), (
        <>
          <BooleanRow {...row} field="waitGuard" />
          <div className={css.grid}>
            <NumberRow {...row} field="maxNudgesPerChild" />
            <NumberRow {...row} field="maxBoardDenials" />
          </div>
        </>
      ))}
      {section('watchdog', t('sectionWatchdog'), (
        <>
          <BooleanRow {...row} field="watchdog" />
          <div className={css.grid}>
            <NumberRow {...row} field="childCheckIntervalMs" />
            <NumberRow {...row} field="maxChildStepsWarn" />
            <NumberRow {...row} field="maxChildCompactionsWarn" />
            <NumberRow {...row} field="maxWatchdogAlertsPerChild" />
          </div>
        </>
      ))}
      {section('review', t('sectionReview'), (
        <>
          <BooleanRow {...row} field="enableReviewReminder" />
          <div className={css.grid}>
            <NumberRow {...row} field="minOutputChars" />
          </div>
        </>
      ))}
      {section('busy', t('sectionBusy'), (
        <>
          <BooleanRow {...row} field="busyMode" />
          <div className={css.grid}>
            <NumberRow {...row} field="busyWaitSliceMs" />
            <NumberRow {...row} field="busyMaxHolds" />
          </div>
        </>
      ))}
    </SettingsForm>
  )
}
