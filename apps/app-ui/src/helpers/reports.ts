import { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'

import { labrinth } from '../platform/modrinth-client.ts'

type ReportItemType = 'project' | 'version' | 'user' | 'shared-instance'

export interface CreateReportRequest {
	report_type: string
	item_id: string
	item_type: ReportItemType
	body: string
	uploaded_images: string[]
}

export interface CreateReportResponse {
	id: string
}

export const create_report = (request: CreateReportRequest) =>
	// The account backend does not take reports yet, and Modrinth has no record of its users or shares.
	request.item_type === 'user' || request.item_type === 'shared-instance'
		? Effect.fail(
				ApiCallError.of(
					0,
					'unknown',
					'Reporting local accounts and shared instances is not supported by this service yet.',
				),
			)
		: labrinth<CreateReportResponse>('/v3/report', { method: 'POST', body: request })
