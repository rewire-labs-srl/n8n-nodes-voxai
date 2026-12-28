import { randomUUID } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { isValidSignature } from '../shared/signature';
import { voxaiApiList, voxaiApiRequest } from '../shared/transport';

const TRANSCRIPT_EVENTS = ['call.analyzed', 'call.ended'];

function wantedSubscription(context: IHookFunctions): {
	events: string[];
	includeTranscript: boolean;
} {
	const events = [...(context.getNodeParameter('events') as string[])].sort();
	const options = context.getNodeParameter('options', {}) as IDataObject;
	return {
		events,
		includeTranscript:
			options.includeTranscript === true &&
			events.some((event) => TRANSCRIPT_EVENTS.includes(event)),
	};
}

/** A test key only simulates the writes: the webhook would look right and send nothing. */
function refuseSimulated(context: IHookFunctions, body: IDataObject): void {
	if (body.simulated !== true) return;
	throw new NodeOperationError(
		context.getNode(),
		'The VOXAI Trigger does not work with a test API key',
		{
			description:
				'With a test key (vx_test_) VOXAI only simulates the webhook and sends no events. Use a live key (vx_live_).',
		},
	);
}

export class VoxaiTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'VOXAI Trigger',
		name: 'voxaiTrigger',
		icon: { light: 'file:../../icons/voxai.svg', dark: 'file:../../icons/voxai.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when something happens in VOXAI, for example a call is analyzed',
		defaults: {
			name: 'VOXAI Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'voxaiApi', required: true }],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				default: ['call.analyzed'],
				description:
					'The events that start the workflow. The API key needs the webhooks:manage scope and the scope shown for each event.',
				options: [
					{
						name: 'Call Analyzed',
						value: 'call.analyzed',
						description:
							'The summary, the collected data and the report card of a call are ready (calls:read)',
					},
					{
						name: 'Call Ended',
						value: 'call.ended',
						description: 'A call ended; the summary is not ready yet (calls:read)',
					},
					{
						name: 'Call Missed',
						value: 'call.missed',
						description: 'An inbound call was not answered (calls:read)',
					},
					{
						name: 'Call Started',
						value: 'call.started',
						description: 'A call started (calls:read)',
					},
					{
						name: 'Call Transferred',
						value: 'call.transferred',
						description: 'A call was passed to a person who answered (calls:read)',
					},
					{
						name: 'Caller Request Received',
						value: 'caller_request.received',
						description:
							'The request of a caller about their data entered the register (caller_requests:manage)',
					},
					{
						name: 'Campaign Completed',
						value: 'campaign.completed',
						description: 'A campaign finished (campaigns:read)',
					},
					{
						name: 'Campaign Contact Completed',
						value: 'campaign.contact.completed',
						description: 'A contact of a campaign has a final outcome (campaigns:read)',
					},
					{
						name: 'Campaign Paused',
						value: 'campaign.paused',
						description: 'A campaign stopped (campaigns:read)',
					},
					{
						name: 'Campaign Started',
						value: 'campaign.started',
						description: 'A campaign started or resumed (campaigns:read)',
					},
					{
						name: 'Knowledge Document Failed',
						value: 'knowledge.document.failed',
						description: 'A document could not be indexed (knowledge:read)',
					},
					{
						name: 'Knowledge Document Indexed',
						value: 'knowledge.document.indexed',
						description: 'A document is ready (knowledge:read)',
					},
					{
						name: 'License Changed',
						value: 'license.changed',
						description: 'The license was activated, renewed, changed or closed (usage:read)',
					},
					{
						name: 'License Expiring',
						value: 'license.expiring',
						description: 'The license is about to end (usage:read)',
					},
					{
						name: 'Line Activated',
						value: 'line.activated',
						description: 'A phone line was activated (lines:read)',
					},
					{
						name: 'Line Status Changed',
						value: 'line.status_changed',
						description: 'A phone line changed state (lines:read)',
					},
					{
						name: 'Payment Failed',
						value: 'payment.failed',
						description: 'The charge for the subscription did not succeed (usage:read)',
					},
					{
						name: 'SMS Failed',
						value: 'sms.failed',
						description: 'An SMS was not sent (calls:read)',
					},
					{
						name: 'SMS Sent',
						value: 'sms.sent',
						description: 'An SMS was sent during a call (calls:read)',
					},
					{
						name: 'Usage Threshold Reached',
						value: 'usage.threshold_reached',
						description: 'Minutes or SMS reached 80% or 100% of those included (usage:read)',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Include Transcript',
						name: 'includeTranscript',
						type: 'boolean',
						default: false,
						description:
							'Whether to add the transcript to Call Analyzed and Call Ended. It contains personal data: turn it on only if you need it.',
					},
				],
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (!data.endpointId || !data.secret) return false;

				const path = `/webhook-endpoints/${encodeURIComponent(data.endpointId as string)}`;
				const { statusCode, body } = await voxaiApiRequest.call(this, {
					method: 'GET',
					path,
					allowStatus: [404],
				});
				if (statusCode === 404 || body.url !== this.getNodeWebhookUrl('default')) {
					delete data.endpointId;
					delete data.secret;
					return false;
				}

				const { events, includeTranscript } = wantedSubscription(this);
				const changes: IDataObject = {};
				if ([...((body.events as string[]) ?? [])].sort().join() !== events.join()) {
					changes.events = events;
				}
				if (body.include_transcript !== includeTranscript) {
					changes.include_transcript = includeTranscript;
				}
				if (body.status !== 'active') changes.status = 'active';
				if (Object.keys(changes).length > 0) {
					const changed = await voxaiApiRequest.call(this, {
						method: 'PATCH',
						path,
						body: changes,
						idempotencyKey: randomUUID(),
					});
					refuseSimulated(this, changed.body);
				}

				// The secret was rotated in the app and this node has the old one. A new rotation gives it a
				// secret and, unlike a new webhook, keeps the events that wait for another attempt. The hour
				// of overlap leaves the sign to repeat it, if n8n stops before it saves the new secret.
				if (body.secret_rotation) {
					const rotated = await voxaiApiRequest.call(this, {
						method: 'POST',
						path: `${path}/rotate-secret`,
						body: { overlap_hours: 1 },
						idempotencyKey: randomUUID(),
					});
					refuseSimulated(this, rotated.body);
					data.secret = rotated.body.secret as string;
				}
				return true;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default') as string;

				// An endpoint left behind with this same address would deliver every event twice,
				// signed with a secret this node does not have.
				const existing = await voxaiApiList.call(this, '/webhook-endpoints', {});
				for (const endpoint of existing.filter((item) => item.url === url)) {
					if (endpoint.disabled_reason === 'platform') {
						throw new NodeOperationError(this.getNode(), 'VOXAI has disabled this webhook', {
							description: 'Contact VOXAI support.',
						});
					}
					await voxaiApiRequest.call(this, {
						method: 'DELETE',
						path: `/webhook-endpoints/${encodeURIComponent(endpoint.id as string)}`,
						idempotencyKey: randomUUID(),
						allowStatus: [404],
					});
				}

				const { events, includeTranscript } = wantedSubscription(this);
				const { body } = await voxaiApiRequest.call(this, {
					method: 'POST',
					path: '/webhook-endpoints',
					body: { url, events, description: 'n8n', include_transcript: includeTranscript },
					idempotencyKey: randomUUID(),
				});
				refuseSimulated(this, body);
				if (typeof body.id !== 'string' || typeof body.secret !== 'string') {
					throw new NodeOperationError(
						this.getNode(),
						'VOXAI did not return the signing secret of the webhook',
						{ description: 'Deactivate the workflow and activate it again.' },
					);
				}

				const data = this.getWorkflowStaticData('node');
				data.endpointId = body.id;
				data.secret = body.secret;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (data.endpointId) {
					const path = `/webhook-endpoints/${encodeURIComponent(data.endpointId as string)}`;
					const stored = await voxaiApiRequest.call(this, {
						method: 'GET',
						path,
						allowStatus: [404],
					});
					// A copy of the n8n database on another instance carries the ID of a webhook that is
					// not its own: another address means another instance, and its webhook stays. One that
					// VOXAI disabled stays too, or a restart would replace it with an active one.
					if (
						stored.statusCode !== 404 &&
						stored.body.url === this.getNodeWebhookUrl('default') &&
						stored.body.disabled_reason !== 'platform'
					) {
						const { body } = await voxaiApiRequest.call(this, {
							method: 'DELETE',
							path,
							idempotencyKey: randomUUID(),
							allowStatus: [404],
						});
						if (body.simulated === true) {
							throw new NodeOperationError(
								this.getNode(),
								'The webhook was not removed: the credential has a test API key',
								{
									description:
										'Put back a live key (vx_live_) and deactivate the workflow again, or delete the webhook in the VOXAI app.',
								},
							);
						}
					}
				}
				delete data.endpointId;
				delete data.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const { rawBody } = this.getRequestObject();
		const { secret } = this.getWorkflowStaticData('node');
		const signature = this.getHeaderData()['voxai-signature'];

		if (
			!Buffer.isBuffer(rawBody) ||
			typeof secret !== 'string' ||
			typeof signature !== 'string' ||
			!isValidSignature(rawBody, signature, secret)
		) {
			this.getResponseObject().status(401).send('Invalid signature').end();
			return { noWebhookResponse: true };
		}

		const event = this.getBodyData();
		// The test sent from the VOXAI app checks the address: it does not start the workflow.
		if (!(this.getNodeParameter('events') as string[]).includes(event.type as string)) {
			return { webhookResponse: 'OK' };
		}
		return { workflowData: [this.helpers.returnJsonArray(event)] };
	}
}
