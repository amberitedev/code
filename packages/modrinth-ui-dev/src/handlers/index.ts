import type { App } from '../app.ts'
import { accountHandlers } from './account.ts'
import { desktopHandlers } from './desktop.ts'
import { hostingHandlers } from './hosting.ts'
import { instanceHandlers } from './instances.ts'
import { publicHandlers } from './public.ts'

/** Every answer we write ourselves. Whatever is missing here gets an empty one of the right type. */
export async function createHandlers(app: App) {
	const [instances, hosting] = await Promise.all([instanceHandlers(app), hostingHandlers(app)])
	const account = accountHandlers(app)
	return {
		hosting,
		commands: {
			...publicHandlers(app),
			...account.commands,
			...desktopHandlers(app),
			...instances.commands,
		},
		routes: [...account.routes, ...instances.routes, ...hosting.routes],
	}
}
