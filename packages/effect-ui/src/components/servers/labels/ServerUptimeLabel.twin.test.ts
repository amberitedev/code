import OldServerUptimeLabel from '@modrinth/ui/src/components/servers/labels/ServerUptimeLabel.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../../testing/twin.ts'
import { ServerUptimeLabel } from './ServerUptimeLabel.ts'

test('ServerUptimeLabel with days, hours, minutes and seconds matches the original', () =>
	twin({
		vue: {
			component: OldServerUptimeLabel,
			props: { uptimeSeconds: 90061 },
		},
		effect: (h) => ServerUptimeLabel(h, { uptimeSeconds: 90061 }),
		steps: [{ hover: '[data-pyro-uptime]' }],
	}))

test('ServerUptimeLabel with plural units and no separator matches the original', () =>
	twin({
		vue: {
			component: OldServerUptimeLabel,
			props: { uptimeSeconds: 180122, noSeparator: true },
		},
		effect: (h) => ServerUptimeLabel(h, { uptimeSeconds: 180122, noSeparator: true }),
	}))

test('ServerUptimeLabel with minutes and seconds matches the original', () =>
	twin({
		vue: {
			component: OldServerUptimeLabel,
			props: { uptimeSeconds: 125 },
		},
		effect: (h) => ServerUptimeLabel(h, { uptimeSeconds: 125 }),
	}))

test('ServerUptimeLabel with zero uptime renders nothing', () =>
	twin({
		vue: {
			component: OldServerUptimeLabel,
			props: { uptimeSeconds: 0 },
		},
		effect: (h) => ServerUptimeLabel(h, { uptimeSeconds: 0 }),
	}))
