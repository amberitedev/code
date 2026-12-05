<template>
	<button
		:id="id"
		type="button"
		:role="indeterminate ? 'checkbox' : 'switch'"
		:aria-checked="indeterminate ? 'mixed' : modelValue"
		:disabled="disabled"
		class="toggle group m-0 inline-flex shrink-0 touch-manipulation items-center rounded border-0 p-0.5 transition-[background-color,box-shadow,opacity] duration-200"
		:class="[
			small ? 'h-5 !w-9' : 'h-6 !w-11',
			indeterminate || modelValue ? 'toggle--on bg-brand' : 'bg-surface-5',
			disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
		]"
		@click="toggle"
	>
		<!-- The knob is a key: it slides across and stretches while pressed. -->
		<span
			class="toggle-knob rounded-[calc(var(--radius-control)-2px)] bg-white transition-[transform,width] duration-200 ease-out"
			:class="[
				small ? 'size-4' : 'size-5',
				indeterminate
					? small
						? 'translate-x-2'
						: 'translate-x-2.5'
					: modelValue
						? small
							? 'translate-x-4'
							: 'translate-x-5'
						: '',
				disabled || indeterminate
					? ''
					: small
						? modelValue
							? 'group-active:w-5 group-active:translate-x-3'
							: 'group-active:w-5'
						: modelValue
							? 'group-active:w-6 group-active:translate-x-4'
							: 'group-active:w-6',
			]"
		/>
	</button>
</template>

<script setup lang="ts">
const props = defineProps<{
	id?: string
	disabled?: boolean
	small?: boolean
	indeterminate?: boolean
}>()

const modelValue = defineModel<boolean>()

function toggle() {
	if (!props.disabled) {
		modelValue.value = !modelValue.value
	}
}
</script>

<style scoped>
.toggle {
	box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.25);
}

.toggle--on {
	box-shadow: inset 0 1px 2px color-mix(in srgb, var(--color-brand) 40%, #000);
}

.toggle-knob {
	box-shadow:
		0 1px 0 rgba(0, 0, 0, 0.18),
		0 1px 3px rgba(0, 0, 0, 0.3);
}
</style>
