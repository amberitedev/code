import { expect, it } from 'vitest'

import { count } from './check-custom-ui.ts'

it('counts custom UI in the template and style blocks, and not kit components or token classes', () => {
	const source = `<template>
	<div class="flex gap-4 bg-surface-3 text-contrast">
		<ButtonStyled><button>Kit button</button></ButtonStyled>
		<input v-model="name" />
		<span class="w-[320px] hover:bg-[#1e1f22] text-red-500" :style="{ opacity }" />
		<Avatar size="32px" />
	</div>
</template>
<script setup lang="ts">
const css = 'w-[1px] bg-red-500'
</script>
<style scoped>
.x { color: red }
</style>`
	expect(count(source)).toEqual({
		'style block': 1,
		'raw control': 2,
		'arbitrary Tailwind value': 2,
		'raw palette color': 1,
		'inline style': 1,
	})
})
