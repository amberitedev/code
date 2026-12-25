// Someone with several Minecraft accounts in the launcher: their own, a second one that is linked
// too, one that is not, and one that is already someone else's on Amberite.

import { linkMinecraft, minecraftAccounts, stack } from '@amberite/fixtures'

const { alice, bob } = await stack({ apps: ['alice'], users: ['bob'] })

await minecraftAccounts(alice, [alice, 'AliceAlt', 'Alice_Builds', bob])
await linkMinecraft(alice, ['AliceAlt'])
