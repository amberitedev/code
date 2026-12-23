import { defineMessages } from '@amberite/ui/composables/i18n'

export const skinMessages = defineMessages({
	title: { id: 'app.skins.title', defaultMessage: 'Skin selector' },
	addSkin: { id: 'app.skins.modal.add-skin-button', defaultMessage: 'Add skin' },
	searchPlaceholder: { id: 'app.skins.search-placeholder', defaultMessage: 'Search skins' },
	dropToAddSkin: { id: 'app.skins.drop-to-add', defaultMessage: 'Drop a skin file to add it' },
	selectSkin: { id: 'skins.select', defaultMessage: 'Select skin' },
	selectNamedSkin: { id: 'skins.select-named', defaultMessage: 'Select {name}' },
	noPreview: { id: 'app.skins.no-preview', defaultMessage: 'No preview' },
	loadFailed: { id: 'app.skins.load-failed', defaultMessage: 'Could not load your skins' },
	savedSkins: { id: 'app.skins.section.saved-skins', defaultMessage: 'Saved skins' },
	editSkin: { id: 'app.skins.edit-button', defaultMessage: 'Edit skin' },
	deleteSkin: { id: 'app.skins.delete-button', defaultMessage: 'Delete skin' },
	deleteTitle: {
		id: 'app.skins.delete-modal.title',
		defaultMessage: 'Are you sure you want to delete this skin?',
	},
	deleteDescription: {
		id: 'app.skins.delete-modal.description',
		defaultMessage: 'This will permanently delete the selected skin. This action cannot be undone.',
	},
	previewing: { id: 'app.skins.previewing-badge', defaultMessage: 'Previewing' },
	apply: { id: 'app.skins.apply-button', defaultMessage: 'Apply' },
	demoApply: { id: 'app.skins.demo.apply-tooltip', defaultMessage: 'Sign in to apply skins.' },
	demoTitle: { id: 'app.skins.demo.title', defaultMessage: 'Editing with a demo account' },
	demoDescription: {
		id: 'app.skins.demo.description',
		defaultMessage: 'Sign in to your Minecraft account to save and apply skins!',
	},
	signIn: { id: 'app.skins.sign-in.button', defaultMessage: 'Sign in to Microsoft' },
})

/** What failed, as the notification's title. */
export const failureTitles = defineMessages({
	equip: { id: 'app.skins.failed.equip', defaultMessage: 'Could not change your skin' },
	file: { id: 'app.skins.dropped-file-error.title', defaultMessage: 'Error processing file' },
	save: { id: 'app.skins.failed.save', defaultMessage: 'Could not save the skin' },
	remove: { id: 'app.skins.failed.remove', defaultMessage: 'Could not remove the skin' },
	signIn: { id: 'app.skins.failed.sign-in', defaultMessage: 'Could not sign in' },
})

export const failureReasons = defineMessages({
	rateLimitTitle: { id: 'app.skins.rate-limit.title', defaultMessage: 'Slow down!' },
	rateLimit: {
		id: 'app.skins.rate-limit.text',
		defaultMessage:
			"You're changing your skin too frequently. Mojang's servers have temporarily blocked further requests. Please wait a moment before trying again.",
	},
	noAccount: {
		id: 'app.skins.failed.no-account',
		defaultMessage: 'Sign in to a Minecraft account to change your skin.',
	},
	notASkin: {
		id: 'app.skins.failed.not-a-skin',
		defaultMessage: 'A skin is a PNG of 64 by 64 or 64 by 32 pixels.',
	},
})

/** The default skins' sections, by the name the host gives them. */
export const sectionMessages = defineMessages({
	'Default skins': { id: 'app.skins.section.default-skins', defaultMessage: 'Default skins' },
	Modrinth: { id: 'app.skins.section.modrinth', defaultMessage: 'Modrinth' },
	'MINECON Earth 2017': {
		id: 'app.skins.section.minecon-earth-2017',
		defaultMessage: 'MINECON Earth 2017',
	},
	'Builders & Biomes': {
		id: 'app.skins.section.builders-and-biomes',
		defaultMessage: 'Builders & Biomes',
	},
	'Striding Hero': { id: 'app.skins.section.striding-hero', defaultMessage: 'Striding Hero' },
	'The Garden Awakens': {
		id: 'app.skins.section.the-garden-awakens',
		defaultMessage: 'The Garden Awakens',
	},
	'Chase the Skies': {
		id: 'app.skins.section.chase-the-skies',
		defaultMessage: 'Chase the Skies',
	},
	'The Copper Age': { id: 'app.skins.section.the-copper-age', defaultMessage: 'The Copper Age' },
	'Mounts of Mayhem': {
		id: 'app.skins.section.mounts-of-mayhem',
		defaultMessage: 'Mounts of Mayhem',
	},
	'Tiny Takeover': { id: 'app.skins.section.tiny-takeover', defaultMessage: 'Tiny Takeover' },
	'Chaos Cubed': { id: 'app.skins.section.chaos-cubed', defaultMessage: 'Chaos Cubed' },
	'Dungeons Hero': { id: 'app.skins.section.dungeons-hero', defaultMessage: 'Dungeons Hero' },
	'Dungeons II Hero': {
		id: 'app.skins.section.dungeons-ii-hero',
		defaultMessage: 'Dungeons II Hero',
	},
	'Wilderness Bound': {
		id: 'app.skins.section.wilderness-bound',
		defaultMessage: 'Wilderness Bound',
	},
})

export const editorMessages = defineMessages({
	editTitle: { id: 'app.skins.modal.edit-title', defaultMessage: 'Editing skin' },
	addTitle: { id: 'app.skins.modal.add-title', defaultMessage: 'Adding a skin' },
	texture: { id: 'app.skins.modal.texture-section', defaultMessage: 'Texture' },
	replaceTexture: {
		id: 'app.skins.modal.replace-texture-button',
		defaultMessage: 'Replace texture',
	},
	armStyle: { id: 'app.skins.modal.arm-style-section', defaultMessage: 'Arm style' },
	wide: { id: 'app.skins.modal.arm-style-wide', defaultMessage: 'Wide' },
	slim: { id: 'app.skins.modal.arm-style-slim', defaultMessage: 'Slim' },
	cape: { id: 'app.skins.modal.cape-section', defaultMessage: 'Cape' },
	noCape: { id: 'app.skins.modal.no-cape-tooltip', defaultMessage: 'No cape' },
	none: { id: 'app.skins.modal.none-cape-option', defaultMessage: 'None' },
	unnamedCape: { id: 'app.skins.modal.cape-fallback-name', defaultMessage: 'Cape' },
	saving: { id: 'app.skins.modal.saving-tooltip', defaultMessage: 'Saving...' },
	uploadFirst: {
		id: 'app.skins.modal.upload-skin-first-tooltip',
		defaultMessage: 'Upload a skin first!',
	},
	makeEditFirst: {
		id: 'app.skins.modal.make-edit-first-tooltip',
		defaultMessage: 'Make an edit to the skin first!',
	},
	demoSave: { id: 'app.skins.modal.demo-save-tooltip', defaultMessage: 'Sign in to save skins.' },
	save: { id: 'app.skins.modal.save-skin-button', defaultMessage: 'Save skin' },
})
