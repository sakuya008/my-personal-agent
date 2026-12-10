/**
 * Subagent supervisor settings page, browser half. While the Host serves the
 * `subagent-supervisor` settings section, the page registers into the Plugins
 * page's `plugins.bundle.config` slot under this package's name, so it renders
 * on the bundle's own page.
 */

import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { SUPERVISOR_NAMESPACE, type SupervisorSettings as SupervisorSettingsValues } from '../fields.ts'
import { SupervisorFormController } from './controller.ts'
import { NS, en, zh, type SupervisorLocaleKey } from './locales.ts'
import { SupervisorSettings } from './SupervisorSettings.tsx'

export type { SupervisorFormFace, SupervisorFormState } from './controller.ts'
export type { SupervisorSettingsProps } from './SupervisorSettings.tsx'
export type { SupervisorLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Subagent supervisor settings page copy. */
    'settings.subagentSupervisor': SupervisorLocaleKey
  }
}

/** Package whose bundle page carries the settings. */
const BUNDLE = '@deepseek-ai/dsh-subagent-supervisor'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'remote', 'configForms']

/**
 * Mount the settings page while the Host serves the supervisor's settings section.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja: en, es: en, fr: en, de: en, ru: en, pt: en }), 'subagent-supervisor: dictionaries')
  const form = new SupervisorFormController(ctx.configForms.get<SupervisorSettingsValues>(SUPERVISOR_NAMESPACE))
  ctx.effect(() => () => { form.dispose() }, 'subagent-supervisor: form subscription')
  const face = form.inject()
  ctx.effect(() => ctx.configForms.whileServed([SUPERVISOR_NAMESPACE], () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: BUNDLE,
    locale: NS,
    inject: () => face,
  }, SupervisorSettings))), 'subagent-supervisor: settings page')
}
