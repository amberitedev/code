// Someone with several Minecraft accounts in the launcher: their own, two spare ones, and one
// that is already someone else's on Amberite. For signing in and linking.

import { minecraftAccounts, stack } from '@amberite/fixtures'

const { alice, bob } = await stack({ apps: ['alice'], users: ['bob'] })

await minecraftAccounts(alice, [alice, 'AliceAlt', 'Alice_Builds', bob])
