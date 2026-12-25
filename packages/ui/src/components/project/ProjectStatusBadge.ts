import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { PROJECT_STATUS_ICONS, type ProjectStatus } from '../../utils/auto-icons.ts'
import { SimpleBadge } from '../base/SimpleBadge.ts'

const messages = defineMessages({
	approved: { id: 'project.visibility.public', defaultMessage: 'Public' },
	unlisted: { id: 'project.visibility.unlisted', defaultMessage: 'Unlisted' },
	withheld: { id: 'project.visibility.unlisted-by-staff', defaultMessage: 'Unlisted by staff' },
	private: { id: 'project.visibility.private', defaultMessage: 'Private' },
	scheduled: { id: 'project.visibility.scheduled', defaultMessage: 'Scheduled' },
	draft: { id: 'project.visibility.draft', defaultMessage: 'Draft' },
	archived: { id: 'project.visibility.archived', defaultMessage: 'Archived' },
	rejected: { id: 'project.visibility.rejected', defaultMessage: 'Rejected' },
	processing: { id: 'project.visibility.under-review', defaultMessage: 'Under review' },
	unknown: { id: 'project.visibility.unknown', defaultMessage: 'Unknown' },
})

const isKnown = (status: string): status is ProjectStatus => status in messages

/** Who can see a project, such as "Archived", beside its title. */
export const ProjectStatusBadge = <M>(
	h: Html.H<M>,
	{ intl, status }: { readonly intl: VIntl; readonly status: string },
) =>
	SimpleBadge(h, {
		icon: PROJECT_STATUS_ICONS[isKnown(status) ? status : 'unknown'],
		formattedName: isKnown(status) ? intl.formatMessage(messages[status]) : status,
	})
