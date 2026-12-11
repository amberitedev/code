import { open } from './dialog.ts'

export const pickDirectory = (title: string) => open({ multiple: false, directory: true, title })

export const pickFile = () => open({ multiple: false, directory: false })
