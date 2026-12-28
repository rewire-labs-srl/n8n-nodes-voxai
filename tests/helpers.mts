import type { IDataObject, INode } from 'n8n-workflow';

export interface SentRequest {
	method: string;
	url: string;
	body?: IDataObject;
	qs?: IDataObject;
	headers: Record<string, string>;
}

export type Answer = (request: SentRequest) => {
	statusCode: number;
	body: unknown;
	headers?: Record<string, string>;
};

export const NODE: INode = {
	id: 'node-1',
	name: 'VOXAI',
	type: 'n8n-nodes-voxai.voxai',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

/** The part of the n8n context the nodes use, with a fake API behind it. */
export function fakeContext(options: {
	answer?: Answer;
	parameters?: Record<string, unknown>;
	staticData?: IDataObject;
	baseUrl?: string;
	extra?: Record<string, unknown>;
}) {
	const sent: SentRequest[] = [];
	const staticData = options.staticData ?? {};
	const context = {
		getNode: () => NODE,
		getCredentials: async () => ({
			apiKey: 'vx_live_x',
			baseUrl: options.baseUrl ?? 'https://api.example.com/',
		}),
		getWorkflowStaticData: () => staticData,
		getNodeParameter: (name: string, second?: unknown, third?: unknown) => {
			const value = options.parameters?.[name];
			return value === undefined ? (typeof second === 'number' ? third : second) : value;
		},
		helpers: {
			httpRequestWithAuthentication: async (credential: string, request: SentRequest) => {
				if (credential !== 'voxaiApi') throw new Error('wrong credential');
				sent.push(request);
				return (options.answer ?? (() => ({ statusCode: 200, body: {} })))(request);
			},
			returnJsonArray: (data: IDataObject | IDataObject[]) =>
				(Array.isArray(data) ? data : [data]).map((json) => ({ json })),
			constructExecutionMetaData: (items: object[], { itemData }: { itemData: unknown }) =>
				items.map((item) => ({ ...item, pairedItem: itemData })),
		},
		...options.extra,
	};
	return { context, sent, staticData };
}
