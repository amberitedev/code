import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

import { FALLBACK_LOCALE, makeVIntl, type VIntl } from '../composables/i18n.ts'

/**
 * The App's formatter. It starts with no messages, so each shows its `defaultMessage`, until the
 * App sets the loaded locale (`setLocale` in app-ui) before it mounts.
 */
export const vintlAtom = Atom.make<VIntl>(makeVIntl(FALLBACK_LOCALE, {})).pipe(Atom.keepAlive)

/**
 * The formatter as a shared key. A component lists it in `reads` and formats in its view, so it
 * renders again when the locale changes:
 *
 * ```ts
 * reads: { intl: I18n },
 * view: (h) => h.span(h.reads.intl.formatMessage(messages.title)),
 * ```
 */
export const I18n = UiAtom.share(vintlAtom, { name: 'I18n' })
