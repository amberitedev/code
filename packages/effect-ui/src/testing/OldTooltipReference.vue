<!-- The old `v-tooltip` on a span, with the old App's TooltipDirective. A Vue file, so this package's
stricter typecheck doesn't compile the old providers/tooltip.ts it imports. -->
<script setup lang="ts">
import TooltipDirective from '@modrinth/ui/src/components/floating/TooltipDirective.vue'
import { installTooltipDirective } from '@modrinth/ui/src/providers/tooltip'
import { getCurrentInstance, h, withDirectives } from 'vue'

const props = defineProps<{ text: string; placement?: string }>()

const app = getCurrentInstance()?.appContext.app
if (app && !app.directive('tooltip')) installTooltipDirective(app)
const tooltip = app?.directive('tooltip')

const Reference = () =>
	withDirectives(h('span', { class: 'tooltip-reference' }, 'Hover me'), [
		[tooltip, props.text, undefined, props.placement ? { [props.placement]: true } : {}],
	])
</script>
<template>
	<Reference />
	<TooltipDirective />
</template>
