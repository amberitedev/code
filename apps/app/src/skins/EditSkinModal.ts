import { Cape, Skin, SkinVariant } from '@amberite/contracts/skins'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { RadioButtons } from '@amberite/ui/components/base/RadioButtons'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ScrollFadesMount } from '@amberite/ui/components/modal/scroll-fades'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { CapeButton } from '@amberite/ui/components/skin/CapeButton'
import { CapeLikeTextButton } from '@amberite/ui/components/skin/CapeLikeTextButton'
import { SkinPreviewRenderer } from '@amberite/ui/components/skin/SkinPreviewRenderer'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import type { Html } from 'effect/ui/html'

/** What the edit dialog holds while it is open, and while it closes. */
export const Editor = Schema.Struct({
	/** The skin being edited, none while adding a new one. */
	skin: Schema.NullOr(Skin),
	/** A texture picked in the dialog, as a 64x64 PNG data URL. */
	upload: Schema.NullOr(Schema.String),
	variant: SkinVariant,
	capeId: Schema.NullOr(Schema.String),
	saving: Schema.Boolean,
})
export type Editor = typeof Editor.Type

/** Whether saving would change anything: a new skin always does once it has a texture. */
const hasEdits = ({ skin, upload, variant, capeId }: Editor) =>
	skin === null
		? upload !== null
		: upload !== null || variant !== skin.variant || capeId !== skin.capeId

/** Why Save is off, as the old dialog's tooltip said it. */
const saveBlocker = (editor: Editor, demo: boolean) =>
	editor.saving
		? 'Saving...'
		: demo
			? 'Sign in to save skins.'
			: editor.skin === null && editor.upload === null
				? 'Upload a skin first!'
				: !hasEdits(editor)
					? 'Make an edit to the skin first!'
					: undefined

const FADE =
	'pointer-events-none absolute left-0 right-0 z-10 h-6 opacity-0 transition-opacity duration-200'

/**
 * The old `EditSkinModal`: the skin turning on the left, and its texture, arm style and cape on
 * the right. Without a `skin` it adds the uploaded texture as a new one. Default skins change only
 * their cape.
 */
export const EditSkinModal = <M>(
	h: Html.H<M>,
	{
		open,
		editor,
		capes,
		demo,
		textureSrc,
		on,
	}: {
		readonly open: boolean
		readonly editor: Editor | null
		readonly capes: ReadonlyArray<Cape>
		readonly demo: boolean
		/** The skin's 64x64 texture for the preview, empty while it loads. */
		readonly textureSrc: string
		readonly on: {
			readonly hide: M
			readonly afterHide: M
			readonly replaceTexture: M
			readonly pickVariant: (variant: 'CLASSIC' | 'SLIM') => M
			readonly pickCape: (capeId: string | null) => M
			readonly save: M
		}
	},
) => {
	const adding = editor?.skin === null
	const canEditTexture = editor !== null && editor.skin?.source !== 'default'
	const cape = capes.find(({ id }) => id === editor?.capeId)
	const blocker = editor === null ? undefined : saveBlocker(editor, demo)
	const sortedCapes = capes.toSorted((a, b) =>
		a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
	)
	const heading = (text: string) => h.h2.class('m-0 mb-2 text-base font-semibold').children(text)

	const body =
		editor === null
			? h.div
			: h.div.class('flex flex-col gap-6 md:flex-row').children(
					h.div.class('h-[25rem] w-[16rem] min-w-[16rem] shrink-0 md:self-center').children(
						SkinPreviewRenderer(h, {
							props: {
								textureSrc,
								...(cape === undefined ? {} : { capeSrc: cape.texture }),
								variant: editor.variant,
								framing: 'modal',
								initialRotation: Math.PI / 8,
							},
						}),
					),
					h.div.class('flex min-h-[20rem] w-full min-w-52 flex-col gap-4').children(
						!adding &&
							canEditTexture &&
							h.section.children(
								heading('Texture'),
								Button(h, {})
									.on('click', on.replaceTexture)
									.children(UploadIcon(h), 'Replace texture'),
							),
						canEditTexture &&
							h.section.children(
								heading('Arm style'),
								RadioButtons(h, {
									key: 'arm-style',
									value: editor.variant === 'SLIM' ? 'SLIM' : 'CLASSIC',
									items: ['CLASSIC', 'SLIM'],
									label: 'Arm style',
									row: true,
									onInput: (value) => on.pickVariant(value === 'SLIM' ? 'SLIM' : 'CLASSIC'),
									item: (value) => (value === 'SLIM' ? 'Slim' : 'Wide'),
								}),
							),
						h.section.children(
							heading('Cape'),
							h.div.class('group relative w-fit max-w-full').children(
								h.div.class(
									FADE,
									'top-0 bg-linear-to-b from-bg-raised to-transparent group-data-[fade-top]:opacity-100',
								),
								h.div
									.class(
										'grid max-h-[334px] auto-rows-max grid-cols-[repeat(4,max-content)] gap-2 overflow-y-auto pr-1',
									)
									.onMount(ScrollFadesMount({}))
									.children(
										CapeLikeTextButton(h, {
											tooltip: 'No cape',
											highlighted: cape === undefined,
											onClick: on.pickCape(null),
											icon: XIcon(h),
											label: 'None',
										}),
										...sortedCapes.map((entry) =>
											CapeButton(h, {
												id: entry.id,
												name: entry.name || 'Cape',
												texture: entry.texture,
												selected: entry.id === cape?.id,
												onSelect: on.pickCape(entry.id),
											}),
										),
									),
								h.div.class(
									FADE,
									'bottom-0 bg-linear-to-t from-bg-raised to-transparent group-data-[fade-bottom]:opacity-100',
								),
							),
						),
					),
				)

	return NewModal(h, {
		key: 'edit-skin',
		props: { open, hasActions: true },
		onEmit: { Hide: () => on.hide, AfterHide: () => on.afterHide },
		slots: {
			title: h.span
				.class('text-lg font-extrabold text-contrast')
				.children(adding ? 'Adding a skin' : 'Editing skin'),
			body,
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.disabled(editor?.saving === true)
					.on('click', on.hide)
					.children(XIcon(h), 'Cancel'),
				Tooltip(h, {
					key: 'save',
					text: blocker,
					trigger: Button(h, { type: 'colored', color: 'brand' })
						.disabled(blocker !== undefined)
						.on('click', on.save)
						.children(adding ? CheckIcon(h) : SaveIcon(h), adding ? 'Add skin' : 'Save skin'),
				}),
			),
		},
	})
}
