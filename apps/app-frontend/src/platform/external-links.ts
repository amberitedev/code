import { openUrl } from '@/platform/opener'

export function openExternalUrl(url: string): Promise<void> {
	return openUrl(url)
}
