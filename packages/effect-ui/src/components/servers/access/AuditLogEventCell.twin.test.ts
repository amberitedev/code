import OldAuditLogEventCell from '@modrinth/ui/src/components/servers/access/AuditLogEventCell.vue'
import OldBaseEvent from '@modrinth/ui/src/components/servers/access/events/BaseEvent.vue'
import { test } from 'vite-plus/test'
import { defineComponent, h as vh } from 'vue'

import { twin } from '../../../testing/twin.ts'
import { AuditLogEventCell } from './AuditLogEventCell.ts'
import { BaseEvent } from './events/BaseEvent.ts'
import type { BaseEventProps } from './events/types.ts'

const baseProps: BaseEventProps = {
	action: 'server.start',
	timestamp: '2026-01-01T00:00:00Z',
	actor: { id: 'u1', username: 'ilai' },
	world: null,
}

const OldSampleEvent = defineComponent({
	props: {
		action: { type: String, required: true },
		timestamp: { type: String, required: true },
		actor: { type: Object, required: true },
		world: { type: Object, default: null },
		label: { type: String, required: true },
	},
	setup(props) {
		return () =>
			vh(OldBaseEvent, null, {
				default: () => [
					vh('strong', (props.actor as { username: string }).username),
					` ${props.label}`,
				],
			})
	},
})

test('AuditLogEventCell renders the event component with the cell class', () =>
	twin({
		vue: {
			component: OldAuditLogEventCell,
			props: {
				event: {
					key: 'ev-1',
					component: OldSampleEvent,
					props: { ...baseProps, label: 'started the server' },
					searchText: 'ilai started the server',
				},
			},
		},
		effect: (h) =>
			AuditLogEventCell(h, {
				event: {
					key: 'ev-1',
					component: (hh, props, className) =>
						BaseEvent(hh, {
							children: [hh.strong(props.actor.username), ` ${String(props.label)}`],
						}).class(className),
					props: { ...baseProps, label: 'started the server' },
					searchText: 'ilai started the server',
				},
			}),
	}))
