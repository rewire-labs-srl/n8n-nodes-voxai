import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

type RequestContext = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions;

export interface VoxaiRequest {
	method: IHttpRequestMethods;
	/** Path after `/v1`, for example `/calls`. */
	path: string;
	body?: IDataObject;
	qs?: IDataObject;
	idempotencyKey?: string;
	itemIndex?: number;
	/** Status codes returned to the caller instead of being thrown. */
	allowStatus?: number[];
}

export interface VoxaiResponse {
	statusCode: number;
	body: IDataObject;
}

const PAGE_SIZE = 100;

/** Our own code for a request that was sent but has no answer of the API: nobody knows its outcome. */
export const NO_API_RESPONSE = 'no_api_response';

/** What to do next, for the errors a person can fix. The other codes keep the message of the API. */
const HINTS: Record<string, string> = {
	insufficient_scope:
		'The API key lacks a permission needed here. Create a new key in the VOXAI app with the scopes listed in the documentation of this node.',
	invalid_api_key: 'Check the API key in the credential: it may be expired or revoked.',
	invalid_webhook_url:
		'VOXAI only sends events to a public https address on port 443. An n8n instance on a local network or on another port cannot receive them.',
	too_many_webhook_endpoints:
		'The organization has reached its number of webhooks. Delete the ones you no longer use in the VOXAI app.',
	outside_calling_hours:
		'The organization allows calls only in certain hours. "details.next_window_start" says when they start again.',
	lines_busy:
		'All the lines are busy and the call was not started. "Retry On Fail" cannot start it, because it repeats the same request: come back to this node after a Wait with only the items that did not start.',
	daily_outbound_limit_reached:
		'The organization has reached its outbound calls for today. Tomorrow run the workflow again with only the items that did not start.',
	idempotency_outcome_unknown:
		'A previous attempt of this execution failed without a certain outcome, so VOXAI does not repeat it. Read the calls: if this one did not start, run the workflow again with only this item.',
	idempotency_key_reused:
		'This execution has already asked for a call to this number with other data. To start a new request, run the workflow again with only this item.',
	webhook_endpoint_disabled_by_platform:
		'VOXAI has disabled this webhook. Contact VOXAI support.',
};

export async function voxaiApiRequest(
	this: RequestContext,
	request: VoxaiRequest,
): Promise<VoxaiResponse> {
	const credentials = await this.getCredentials<{ baseUrl: string }>('voxaiApi');
	const baseUrl = credentials.baseUrl.trim();
	if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/i.test(baseUrl)) {
		throw new NodeOperationError(this.getNode(), 'The Base URL of the credential must use https', {
			description: 'Over http the API key would travel in clear.',
			itemIndex: request.itemIndex,
		});
	}
	const options: IHttpRequestOptions = {
		method: request.method,
		url: `${baseUrl.replace(/\/+$/, '')}/v1${request.path}`,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		disableFollowRedirect: true,
		headers: request.idempotencyKey ? { 'Idempotency-Key': request.idempotencyKey } : {},
	};
	if (request.body) options.body = request.body;
	if (request.qs) options.qs = request.qs;

	let response: { statusCode: number; body: unknown; headers?: IDataObject };
	try {
		response = (await this.helpers.httpRequestWithAuthentication.call(
			this,
			'voxaiApi',
			options,
		)) as typeof response;
	} catch (error) {
		const failure = new NodeApiError(this.getNode(), error as JsonObject, {
			itemIndex: request.itemIndex,
		});
		// For some network errors n8n writes "You can retry the request immediately": wrong for a call
		// that may have started. It ignores the message in the options, so it is set afterwards.
		failure.message = 'No answer from VOXAI';
		failure.description = `The connection failed: ${failure.messages[0] ?? 'unknown reason'}.`;
		failure.context.voxai = { code: NO_API_RESPONSE };
		throw failure;
	}

	const { statusCode } = response;
	const body = (
		response.body && typeof response.body === 'object' ? response.body : {}
	) as IDataObject;
	if (statusCode >= 200 && statusCode < 300 && statusCode !== 204 && body !== response.body) {
		const failure = new NodeOperationError(
			this.getNode(),
			'The answer does not come from the VOXAI API',
			{
				description: 'Check the Base URL of the credential and any proxy in between.',
				itemIndex: request.itemIndex,
			},
		);
		failure.context.voxai = { code: NO_API_RESPONSE };
		throw failure;
	}
	if ((statusCode >= 200 && statusCode < 300) || request.allowStatus?.includes(statusCode)) {
		return { statusCode, body };
	}

	const code = typeof body.code === 'string' ? body.code : `http_${statusCode}`;
	const message = typeof body.error === 'string' ? body.error : `VOXAI answered ${statusCode}`;
	const requestId = typeof body.requestId === 'string' ? ` (request ${body.requestId})` : '';
	const retryAfter = Number(response.headers?.['retry-after']);
	const failure = new NodeApiError(this.getNode(), body as JsonObject, {
		message,
		description: `${HINTS[code] ?? `Error code: ${code}`}${requestId}`,
		httpCode: String(statusCode),
		itemIndex: request.itemIndex,
	});
	failure.context.voxai = {
		...(Array.isArray(body.details) ? { problems: body.details } : (body.details as IDataObject)),
		code,
		status: statusCode,
		...(retryAfter > 0 ? { retry_after_seconds: retryAfter } : {}),
	};
	throw failure;
}

/** Reads a list with cursor pagination, up to `limit` items (all of them when omitted). */
export async function voxaiApiList(
	this: RequestContext,
	path: string,
	qs: IDataObject,
	limit?: number,
	itemIndex?: number,
): Promise<IDataObject[]> {
	const items: IDataObject[] = [];
	let cursor: string | undefined;
	do {
		const size = limit === undefined ? PAGE_SIZE : Math.min(PAGE_SIZE, limit - items.length);
		const { body } = await voxaiApiRequest.call(this, {
			method: 'GET',
			path,
			qs: { ...qs, limit: size, ...(cursor ? { cursor } : {}) },
			itemIndex,
		});
		items.push(...((body.data as IDataObject[] | undefined) ?? []));
		const more = body.has_more === true && (limit === undefined || items.length < limit);
		const next = more ? body.next_cursor : undefined;
		if (more && (typeof next !== 'string' || next === cursor)) {
			throw new NodeOperationError(this.getNode(), 'VOXAI did not return the next page of the list', {
				description: 'The list would be incomplete. Try again later.',
				itemIndex,
			});
		}
		cursor = next as string | undefined;
	} while (cursor);
	return limit === undefined ? items : items.slice(0, limit);
}
