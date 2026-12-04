<script setup lang="ts">
import { CheckIcon, RadioButtonIcon, XIcon } from '@modrinth/assets'
import { Accordion, defineMessages, useVIntl } from '@modrinth/ui'
import { usePreferredReducedMotion } from '@vueuse/core'
import { computed, onUnmounted, ref } from 'vue'

import { injectOnboardingChecklist } from '@/providers/onboarding-checklist'

import { onboardingChecklistDismissed } from './dismissed'

const emit = defineEmits<{
	'create-instance': []
	'login-minecraft': []
	'login-modrinth': []
}>()

const { formatMessage } = useVIntl()
const {
	hasCreatedInstance,
	hasLoggedIntoMinecraft,
	hasLoggedIntoModrinth,
	isReady,
	showChecklist,
} = injectOnboardingChecklist()
const dismissed = onboardingChecklistDismissed
const collapsedCornersVisible = ref(false)
const closing = ref(false)
const reducedMotion = usePreferredReducedMotion()

// Dismissing folds the card away first, then removes it.
function dismiss() {
	if (reducedMotion.value === 'reduce') dismissed.value = true
	else closing.value = true
}
let collapseTimer: ReturnType<typeof setTimeout> | undefined

const messages = defineMessages({
	title: {
		id: 'onboarding-checklist.title',
		defaultMessage: 'Getting started',
	},
	dismiss: {
		id: 'onboarding-checklist.dismiss',
		defaultMessage: 'Dismiss',
	},
	createInstance: {
		id: 'onboarding-checklist.create-instance',
		defaultMessage: 'Create first instance',
	},
	loginMinecraft: {
		id: 'onboarding-checklist.login-minecraft',
		defaultMessage: 'Sign in to Minecraft',
	},
	loginModrinth: {
		id: 'onboarding-checklist.login-modrinth',
		defaultMessage: 'Sign in to Modrinth',
	},
})

const steps = computed(() => [
	{
		id: 'create-instance',
		label: formatMessage(messages.createInstance),
		complete: hasCreatedInstance.value,
		action: () => emit('create-instance'),
	},
	{
		id: 'login-minecraft',
		label: formatMessage(messages.loginMinecraft),
		complete: hasLoggedIntoMinecraft.value,
		action: () => emit('login-minecraft'),
	},
	{
		id: 'login-modrinth',
		label: formatMessage(messages.loginModrinth),
		complete: hasLoggedIntoModrinth.value,
		action: () => emit('login-modrinth'),
	},
])

const accordionButtonClass = computed(
	() =>
		`flex w-full cursor-pointer items-center justify-between rounded-t-2xl border border-solid border-button-border bg-button-bg p-3 text-left text-contrast transition-[filter] hover:brightness-110${collapsedCornersVisible.value ? ' rounded-b-2xl' : ''}`,
)

function handleAccordionOpen() {
	clearTimeout(collapseTimer)
	collapsedCornersVisible.value = false
}

function handleAccordionClose() {
	clearTimeout(collapseTimer)
	collapseTimer = setTimeout(() => {
		collapsedCornersVisible.value = true
	}, 300)
}

onUnmounted(() => clearTimeout(collapseTimer))
</script>

<template>
	<div
		v-if="isReady && showChecklist && !dismissed"
		class="grid transition-[grid-template-rows,opacity] duration-300 ease-in-out"
		:class="closing ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr]'"
		@transitionend.self="closing && (dismissed = true)"
	>
		<div class="min-h-0 overflow-hidden">
			<div
				class="relative border-0 border-b-[1px] border-solid border-[--brand-gradient-border] p-4"
			>
				<Accordion
					open-by-default
					class="card-shadow w-full overflow-hidden rounded-2xl text-base"
					:button-class="accordionButtonClass"
					content-class="flex flex-col gap-2 rounded-b-2xl border border-t-0 border-solid border-button-border bg-surface-2 p-3"
					@on-open="handleAccordionOpen"
					@on-close="handleAccordionClose"
				>
					<template #title>
						<span class="pl-7 font-semibold leading-6">{{ formatMessage(messages.title) }}</span>
					</template>
					<button
						v-for="step in steps"
						:key="step.id"
						type="button"
						class="flex h-10 w-full items-center gap-2 rounded-lg border border-solid border-button-border px-4 py-2.5 text-left text-primary transition-colors"
						:class="
							step.complete
								? '!cursor-default border-transparent bg-transparent'
								: 'cursor-pointer bg-button-bg hover:bg-button-bgHover active:brightness-90'
						"
						:disabled="step.complete"
						@click="step.action"
					>
						<span
							v-if="step.complete"
							class="flex size-[18px] items-center justify-center rounded-full border-[1.5px] border-solid border-green bg-bg-green mr-0.5 relative left-px"
						>
							<CheckIcon class="size-3 text-green [stroke-width:3] top-px" />
						</span>
						<RadioButtonIcon v-else class="size-5 shrink-0" />
						<span
							class="min-w-0 truncate font-medium leading-5"
							:class="{ 'text-secondary': step.complete }"
						>
							{{ step.label }}
						</span>
					</button>
				</Accordion>
				<button
					v-tooltip="formatMessage(messages.dismiss)"
					type="button"
					class="absolute left-[1.5625rem] top-[1.8125rem] flex size-6 cursor-pointer items-center justify-center rounded-md border-none bg-transparent p-0 text-secondary hover:text-contrast"
					:aria-label="formatMessage(messages.dismiss)"
					@click="dismiss"
				>
					<XIcon class="size-4" />
				</button>
			</div>
		</div>
	</div>
</template>
