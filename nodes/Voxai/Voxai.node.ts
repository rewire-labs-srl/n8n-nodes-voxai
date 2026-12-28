import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { idempotencyKeyFor } from '../shared/idempotency';
import { NO_API_RESPONSE, voxaiApiList, voxaiApiRequest } from '../shared/transport';
import { callFields } from './callFields';

/** The key that keeps a repeated "Start" from placing a second call. */
function startKey(context: IExecuteFunctions, itemIndex: number, body: IDataObject): string {
	const executionId = context.getExecutionId();
	const workflowId = context.getWorkflow().id;
	if (!executionId || !workflowId) {
		throw new NodeOperationError(
			context.getNode(),
			'The call was not started: this execution has no ID',
			{
				description:
					'Without an ID, a repeated execution could call the same person twice. Start the call from a saved workflow that n8n runs as an execution.',
				itemIndex,
			},
		);
	}
	return idempotencyKeyFor({
		instanceId: context.getInstanceId(),
		workflowId,
		executionId,
		nodeId: context.getNode().id,
		// n8n gives this suffix to the type of a node used as a tool.
		...(context.getNode().type.endsWith('Tool')
			? { toolCall: { agentId: body.agent_id as string, to: body.to as string } }
			: {}),
		runIndex: context.getWorkflowDataProxy(itemIndex).$runIndex as number,
		itemIndex,
	});
}

function startBody(context: IExecuteFunctions, itemIndex: number): IDataObject {
	const text = (name: string) => String(context.getNodeParameter(name, itemIndex, '')).trim();
	const basis = text('basis');
	const purpose = text('purpose');
	if (!basis || !purpose) {
		throw new NodeOperationError(context.getNode(), 'Choose the basis and the purpose of the call', {
			description: 'VOXAI needs to know why you may call this person before it places the call.',
			itemIndex,
		});
	}
	const extra = context.getNodeParameter('additionalFields', itemIndex, {}) as {
		oppositionRegisterCheckedOn?: string;
		reference?: string;
		variables?: { variable?: Array<{ name: string; value: string }> };
	};
	const variables = Object.fromEntries(
		(extra.variables?.variable ?? [])
			.filter(({ name }) => name)
			.map(({ name, value }) => [name, value]),
	);
	return {
		agent_id: context.getNodeParameter('agentId', itemIndex, '', { extractValue: true }) as string,
		to: text('to').replace(/[\s().-]/g, ''),
		contact_origin: {
			basis,
			purpose,
			...(extra.reference ? { reference: String(extra.reference) } : {}),
			...(extra.oppositionRegisterCheckedOn
				? {
						opposition_register_checked_on: String(extra.oppositionRegisterCheckedOn).slice(0, 10),
					}
				: {}),
		},
		...(Object.keys(variables).length > 0 ? { variables } : {}),
	};
}

function callFilters(context: IExecuteFunctions, itemIndex: number): IDataObject {
	const filters = context.getNodeParameter('filters', itemIndex, {}) as IDataObject;
	const agentId = context.getNodeParameter('filters.agentId', itemIndex, '', {
		extractValue: true,
	}) as string;
	const status = (filters.status as string[] | undefined) ?? [];
	return {
		...(agentId ? { agent_id: agentId } : {}),
		...(filters.direction ? { direction: filters.direction } : {}),
		...(filters.period ? { period: filters.period } : {}),
		...(status.length > 0 ? { status: status.join(',') } : {}),
	};
}

async function runItem(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<IDataObject | IDataObject[]> {
	const resource = context.getNodeParameter('resource', itemIndex) as string;
	const operation = context.getNodeParameter('operation', itemIndex) as string;
	const read = async (path: string) =>
		(await voxaiApiRequest.call(context, { method: 'GET', path, itemIndex })).body;
	const id = (name: string) =>
		encodeURIComponent(String(context.getNodeParameter(name, itemIndex)).trim());
	const limit = () =>
		context.getNodeParameter('returnAll', itemIndex)
			? undefined
			: (context.getNodeParameter('limit', itemIndex) as number);

	switch (`${resource}:${operation}`) {
		case 'call:start': {
			const body = startBody(context, itemIndex);
			return (
				await voxaiApiRequest.call(context, {
					method: 'POST',
					path: '/calls',
					body,
					idempotencyKey: startKey(context, itemIndex, body),
					itemIndex,
				})
			).body;
		}
		case 'call:get':
			return await read(`/calls/${id('callId')}`);
		case 'call:getTranscript':
			return await read(`/calls/${id('callId')}/transcript`);
		case 'call:getOutbound':
			return await read(`/outbound-calls/${id('outboundCallId')}`);
		case 'call:getAll':
			return await voxaiApiList.call(
				context,
				'/calls',
				callFilters(context, itemIndex),
				limit(),
				itemIndex,
			);
		case 'agent:getAll':
			return await voxaiApiList.call(context, '/agents', {}, limit(), itemIndex);
		case 'usage:get':
			return await read('/usage');
		default:
			throw new NodeOperationError(
				context.getNode(),
				`The operation "${operation}" is not supported for "${resource}"`,
				{ itemIndex },
			);
	}
}

export class Voxai implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'VOXAI',
		name: 'voxai',
		icon: { light: 'file:../../icons/voxai.svg', dark: 'file:../../icons/voxai.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Make calls with your VOXAI agents and read calls, agents and usage',
		defaults: {
			name: 'VOXAI',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'voxaiApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				default: 'call',
				options: [
					{ name: 'Agent', value: 'agent' },
					{ name: 'Call', value: 'call' },
					{ name: 'Usage', value: 'usage' },
				],
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'get',
				displayOptions: { show: { resource: ['call'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get a call',
						description: 'Get a call with its summary, collected data and report card (calls:read)',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many calls',
						description: 'Get many calls, newest first (calls:read)',
					},
					{
						name: 'Get Outbound Status',
						value: 'getOutbound',
						action: 'Get the status of an outbound call',
						description: 'Get the status of a call started with Start (calls:read)',
					},
					{
						name: 'Get Transcript',
						value: 'getTranscript',
						action: 'Get the transcript of a call',
						description: 'Get the transcript of a call; it contains personal data (calls:read)',
					},
					{
						name: 'Start',
						value: 'start',
						action: 'Start a call',
						description: 'Make an agent call a phone number now (calls:start)',
					},
				],
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'getAll',
				displayOptions: { show: { resource: ['agent'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many agents',
						description: 'Get many agents (agents:read)',
					},
				],
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'get',
				displayOptions: { show: { resource: ['usage'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get the usage',
						description: 'Get the minutes and SMS used in the current period (usage:read)',
					},
				],
			},
			...callFields,
		],
	};

	methods = {
		listSearch: {
			async searchAgents(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const agents = await voxaiApiList.call(this, '/agents', {});
				const wanted = filter?.toLowerCase() ?? '';
				return {
					results: agents
						.map((agent) => ({
							name: String(agent.name ?? agent.id),
							value: String(agent.id),
						}))
						.filter(({ name }) => name.toLowerCase().includes(wanted)),
				};
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const output: INodeExecutionData[] = [];
		for (let itemIndex = 0; itemIndex < this.getInputData().length; itemIndex++) {
			try {
				const result = await runItem(this, itemIndex);
				output.push(
					...this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(result), {
						itemData: { item: itemIndex },
					}),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					const failure = error as NodeApiError;
					// Always present: n8n adds the input to a failed item, and in a loop the input may carry the
					// details of the previous pass. An old "lines_busy" would make the call start twice.
					const details = (failure.context?.voxai ?? { code: 'node_error' }) as IDataObject;
					// Only these two fields: with any other one, n8n sends the item to the success branch of
					// "Continue (using error output)". With `error` next to `json` it would drop the details.
					output.push({
						json: { error: failure.message, details },
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				// Both classes return the same error when they receive one of their own.
				const failure =
					error instanceof NodeOperationError
						? new NodeOperationError(this.getNode(), error)
						: new NodeApiError(this.getNode(), error as JsonObject, { itemIndex });
				// The error replaces the output: without this, nobody would know which calls were requested.
				if (this.getNodeParameter('operation', itemIndex) === 'start') {
					const { code, status } = (failure.context.voxai ?? {}) as IDataObject;
					const notes = [failure.description];
					if (code === NO_API_RESPONSE || Number(status) >= 500) {
						notes.push('This call may have started: read the calls before you repeat it.');
					}
					if (itemIndex > 0) {
						const ids = output.map(({ json }) => json.id).join(', ');
						notes.push(
							`The calls of the ${itemIndex} items before this one have already been requested: running the workflow again with those items calls the same people again. IDs: ${ids}`,
						);
					}
					failure.description = notes.filter(Boolean).join(' ');
				}
				throw failure;
			}
		}
		return [output];
	}
}
