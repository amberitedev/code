<!-- Test-only wrapper for ServerSubdomainLabel.vue: provides the old notification manager so the
strict effect-ui typecheck never imports packages/ui's notification manager `.ts`. -->
<script setup lang="ts">
import OldServerSubdomainLabel from '@modrinth/ui/src/components/servers/labels/ServerSubdomainLabel.vue'
import { provideNotificationManager } from '@modrinth/ui/src/providers/web-notifications'

defineProps<{
	subdomain: string
	serverId?: string
	noSeparator?: boolean
}>()

provideNotificationManager({
	addNotification: () => {},
	removeNotification: () => {},
	clearAllNotifications: () => {},
	handleError: () => {},
	getNotifications: () => [],
	getNotificationLocation: () => 'right',
	setNotificationLocation: () => {},
})
</script>
<template>
	<OldServerSubdomainLabel
		:subdomain="subdomain"
		:server-id="serverId"
		:no-separator="noSeparator"
	/>
</template>
