import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { BaseEventProps, ParsedAuditEvent } from './events/types.ts'

/** Renders a parsed audit event with the cell's extra class applied to its root element. */
export type AuditEventView<M, R = never> = (
	h: Html.H<M>,
	props: BaseEventProps & Record<string, unknown>,
	className: string,
) => View.Content<M, R>

export const AuditLogEventCell = <M, R = never>(
	h: Html.H<M>,
	{ event }: { readonly event: ParsedAuditEvent<AuditEventView<M, R>> },
) =>
	h.div
		.class('audit-log-table-event min-w-0 truncate')
		.children(event.component(h, event.props, 'audit-log-table-event-component'))
