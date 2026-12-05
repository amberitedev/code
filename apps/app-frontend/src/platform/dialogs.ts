import { open } from '@/platform/dialog'

export async function pickDirectory(title: string): Promise<string | null> {
	return await open({ multiple: false, directory: true, title })
}

export function pickFile(): Promise<string | null> {
	return open({ multiple: false, directory: false })
}
