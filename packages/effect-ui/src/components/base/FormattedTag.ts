import type { VIntlFormatters } from '../../composables/i18n.ts'
import { formatTag } from '../../utils/tag-messages.ts'

/** A loader's or category's name, as text: `FormattedTag({ intl, tag })` in a children list. */
export const FormattedTag = ({
	intl,
	tag,
	enforceType,
}: {
	readonly intl: VIntlFormatters
	readonly tag: string
	readonly enforceType?: 'loader' | 'category' | undefined
}) => formatTag(intl.formatMessage, tag, enforceType)
