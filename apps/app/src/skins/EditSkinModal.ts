import { Cape, Skin, SkinVariant } from '@amberite/contracts/skins'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { RadioButtons } from '@amberite/ui/components/base/RadioButtons'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ScrollFadesMount } from '@amberite/ui/components/modal/scroll-fades'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { CapeButton } from '@amberite/ui/components/skin/CapeButton'
import { CapeLikeTextButton } from '@amberite/ui/components/skin/CapeLikeTextButton'
import { SkinPreviewRenderer } from '@amberite/ui/components/skin/SkinPreviewRenderer'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { editorMessages, skinMessages } from './messages.ts'

/** A picked texture, as PNG data URLs: the file as it was, which is kept, and as 64x64 to show. */
export const Upload = Schema.Struct({ original: Schema.String, preview: Schema.String })

/** What the edit dialog holds while it is open, and while it closes. */
export const Editor = Schema.Struct({
	/** The skin being edited, none while adding a new one. */
	skin: Schema.NullOr(Skin),
	upload: Schema.NullOr(Upload),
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

/** Why Save is off. */
const saveBlocker = (editor: Editor, demo: boolean) =>
	editor.saving
		? editorMessages.saving
		: demo
			? editorMessages.demoSave
			: editor.skin === null && editor.upload === null
				? editorMessages.uploadFirst
				: !hasEdits(editor)
					? editorMessages.makeEditFirst
					: undefined

/** Ends the cape list at the dialog's bottom edge in a short window, so only the list scrolls. */
export const FitCapeList = Mount.make('FitCapeList', {}, (list: HTMLElement) => {
	const content = list.closest<HTMLElement>('[data-modal-content]')
	if (content === null) return Effect.never
	const fit = () => {
		const { bottom, height } = content.getBoundingClientRect()
		// The dialog is scaled while it opens.
		const scale = height / content.offsetHeight || 1
		const room = (bottom - list.getBoundingClientRect().top) / scale
		list.style.maxHeight = `${Math.min(334, Math.max(0, Math.floor(room)))}px`
	}
	return Effect.callback<never>(() => {
		const resize = new ResizeObserver(fit)
		resize.observe(content)
		window.addEventListener('resize', fit, { passive: true })
		return Effect.sync(() => {
			resize.disconnect()
			window.removeEventListener('resize', fit)
		})
	})
})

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
		intl,
		open,
		editor,
		capes,
		demo,
		textureSrc,
		on,
	}: {
		readonly intl: VIntl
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
	const t = intl.formatMessage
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
								heading(t(editorMessages.texture)),
								Button(h)
									.on('click', on.replaceTexture)
									.children(UploadIcon(h), t(editorMessages.replaceTexture)),
							),
						canEditTexture &&
							h.section.children(
								heading(t(editorMessages.armStyle)),
								RadioButtons(h, {
									key: 'arm-style',
									value: editor.variant === 'SLIM' ? 'SLIM' : 'CLASSIC',
									items: ['CLASSIC', 'SLIM'],
									label: t(editorMessages.armStyle),
									row: true,
									onInput: (value) => on.pickVariant(value === 'SLIM' ? 'SLIM' : 'CLASSIC'),
									item: (value) => t(value === 'SLIM' ? editorMessages.slim : editorMessages.wide),
								}),
							),
						h.section.children(
							heading(t(editorMessages.cape)),
							h.div
								.class('group relative max-h-[334px] w-fit max-w-full')
								.onMount(FitCapeList({}))
								.children(
									h.div.class(
										FADE,
										'top-0 bg-linear-to-b from-bg-raised to-transparent group-data-[fade-top]:opacity-100',
									),
									h.div
										.class(
											'grid max-h-[inherit] auto-rows-max grid-cols-[repeat(4,max-content)] gap-2 overflow-y-auto pr-1',
										)
										.onMount(ScrollFadesMount({}))
										.children(
											CapeLikeTextButton(h, {
												tooltip: t(editorMessages.noCape),
												highlighted: cape === undefined,
												onClick: on.pickCape(null),
												icon: XIcon(h),
												label: t(editorMessages.none),
											}),
											...sortedCapes.map((entry) =>
												CapeButton(h, {
													id: entry.id,
													name: entry.name || t(editorMessages.unnamedCape),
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
				.children(t(adding ? editorMessages.addTitle : editorMessages.editTitle)),
			body,
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h)
					.disabled(editor?.saving === true)
					.on('click', on.hide)
					.children(XIcon(h), t(commonMessages.cancelButton)),
				Tooltip(h, {
					key: 'save',
					text: blocker && t(blocker),
					trigger: Button(h, { type: 'colored', color: 'brand' })
						.disabled(blocker !== undefined)
						.on('click', on.save)
						.children(
							(editor?.saving ? SpinnerIcon : adding ? CheckIcon : SaveIcon)(h),
							t(adding ? skinMessages.addSkin : editorMessages.save),
						),
				}),
			),
		},
	})
}
