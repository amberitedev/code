<!-- Installs the old `v-tooltip` on the app, then renders its one default slot node as is, so a
twin's Vue original gets the directive's tabindex and aria-label. A Vue file, so this package's
stricter typecheck doesn't compile the old providers/tooltip.ts it imports. -->
<script setup lang="ts">
import { installTooltipDirective } from '@modrinth/ui/src/providers/tooltip'
import { getCurrentInstance, useSlots } from 'vue'

const app = getCurrentInstance()?.appContext.app
if (app && !app.directive('tooltip')) installTooltipDirective(app)
const slots = useSlots()
const Only = () => slots.default?.()[0]
</script>
<template>
	<Only />
</template>
