import { describe, expect, it } from 'vite-plus/test'

import { applyChecklist, onboardingChecklistView } from './onboarding-checklist.ts'

const none = {
	has_created_instance: false,
	has_logged_into_minecraft: false,
	has_logged_into_modrinth: false,
	show_checklist: true,
}

describe('the onboarding checklist', () => {
	it('keeps a done step done and a hidden checklist hidden, whatever arrives later', () => {
		const first = applyChecklist(undefined, { ...none, has_created_instance: true })
		expect(first).toEqual({ ...none, has_created_instance: true })

		const hidden = applyChecklist(first, { ...none, show_checklist: false })
		expect(hidden).toEqual({ ...none, has_created_instance: true, show_checklist: false })
		expect(applyChecklist(hidden, none).show_checklist).toBe(false)
	})

	it('hides the checklist until the App answers', () => {
		expect(onboardingChecklistView(undefined)).toMatchObject({
			isReady: false,
			showChecklist: false,
		})
		expect(onboardingChecklistView(none)).toMatchObject({ isReady: true, showChecklist: true })
	})
})
