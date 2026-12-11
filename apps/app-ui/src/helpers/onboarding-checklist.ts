import { onboarding, type OnboardingChecklist } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'

export type { OnboardingChecklist }

export const getOnboardingChecklist = Local.use((local) =>
	local.call(onboarding.getOnboardingChecklist),
)
