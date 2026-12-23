import * as Schema from 'effect/Schema'
import { Command, Head, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { PageLayout } from '../shell/page-layout.ts'
import { JoinShare } from '../sharing/components/JoinShare.ts'

const Message = UiSchema.TaggedEnum({ Closed: {} })

/**
 * An invite link to a share, as a deep link opens it: the join modal over an empty page, which
 * goes home once the modal closes.
 */
export const ShareInvitePage = Html.component({
	name: 'ShareInvitePage',
	props: Schema.Struct({ inviteId: Schema.String }),
	model: Schema.Null,
	message: Message,
}).make({
	init: () => null,
	update: {
		Closed: ($) =>
			$.run(Router.push(AppRoute, { _tag: 'Home', params: {}, search: {} }).pipe(Command.asNoop)),
	},
	head: () => [Head.title('Shared instance invite')],
	view: (h) =>
		PageLayout(h, {
			main: JoinShare(h, {
				key: h.props.inviteId,
				props: { source: { _tag: 'Link', inviteId: h.props.inviteId } },
				onEmit: {
					Closed: () => Message.Closed(),
					Joined: () => undefined,
					Accepted: () => undefined,
					Skipped: () => undefined,
				},
			}),
		}),
})
