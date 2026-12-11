import OldBaseEvent from '@modrinth/ui/src/components/servers/access/events/BaseEvent.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../../../testing/twin.ts'
import { BaseEvent } from './BaseEvent.ts'

test('a BaseEvent matches the original', () =>
	twin({
		vue: {
			component: OldBaseEvent,
			slots: { default: () => [vh('strong', 'ilai'), ' started the server'] },
		},
		effect: (h) => BaseEvent(h, { children: [h.strong('ilai'), ' started the server'] }),
	}))
