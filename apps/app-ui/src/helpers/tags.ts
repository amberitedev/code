import { tags } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'

export const get_categories = Local.use((local) => local.call(tags.GetCategoryTags))

export const get_loaders = Local.use((local) => local.call(tags.GetLoaderTags))

export const get_game_versions = Local.use((local) => local.call(tags.GetGameVersionTags))
