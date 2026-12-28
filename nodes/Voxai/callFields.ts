import type { INodeProperties } from 'n8n-workflow';

const forOperation = (resource: string, ...operation: string[]) => ({
	show: { resource: [resource], operation },
});

const agentLocator: Pick<INodeProperties, 'type' | 'default' | 'modes'> = {
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: { searchListMethod: 'searchAgents', searchable: true },
		},
		{
			displayName: 'By ID',
			name: 'id',
			type: 'string',
			validation: [
				{
					type: 'regex',
					properties: {
						regex: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$',
						errorMessage: 'Not a valid agent ID',
					},
				},
			],
		},
	],
};

export const callFields: INodeProperties[] = [
	// ----- call: start -----
	{
		displayName:
			'This operation places a real phone call, which uses the minutes of your plan. Only Italian numbers can be called, within the calling hours of your organization.',
		name: 'startNotice',
		type: 'notice',
		default: '',
		displayOptions: forOperation('call', 'start'),
	},
	{
		displayName: 'Agent',
		name: 'agentId',
		...agentLocator,
		required: true,
		description: 'The agent that makes the call. It needs an Italian phone line.',
		displayOptions: forOperation('call', 'start'),
	},
	{
		displayName: 'Phone Number',
		name: 'to',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'e.g. +393331234567',
		description: 'The number to call, in international format',
		displayOptions: forOperation('call', 'start'),
	},
	{
		displayName: 'Basis',
		name: 'basis',
		type: 'options',
		required: true,
		default: '',
		description: 'Why you may call this person. VOXAI records your declaration and does not verify it.',
		options: [
			{
				name: 'Callback Request',
				value: 'callback_request',
				description: 'The person asked to be called back',
			},
			{ name: 'Choose…', value: '' },
			{
				name: 'Consent',
				value: 'consent',
				description: 'The person gave you consent to be called',
			},
			{
				name: 'Contract',
				value: 'contract',
				description: 'The person is your customer and the call is about the contract',
			},
			{
				name: 'Legitimate Interest',
				value: 'legitimate_interest',
				description: 'You rely on a legitimate interest you have assessed',
			},
		],
		displayOptions: forOperation('call', 'start'),
	},
	{
		displayName: 'Purpose',
		name: 'purpose',
		type: 'options',
		required: true,
		default: '',
		description: 'What the call is for',
		options: [
			{ name: 'Choose…', value: '' },
			{ name: 'Marketing', value: 'marketing', description: 'To promote or sell' },
			{
				name: 'Service',
				value: 'service',
				description: 'About something the person already has with you, for example an appointment',
			},
		],
		displayOptions: forOperation('call', 'start'),
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: forOperation('call', 'start'),
		options: [
			{
				displayName: 'Opposition Register Checked On',
				name: 'oppositionRegisterCheckedOn',
				type: 'dateTime',
				default: '',
				description:
					'The day you last checked the number against the Italian Register of Oppositions. Required when the purpose is Marketing and the basis is not Consent.',
			},
			{
				displayName: 'Reference',
				name: 'reference',
				type: 'string',
				default: '',
				description:
					'A reference in your own system, for example a request number. Do not put personal data in it.',
			},
			{
				displayName: 'Variables',
				name: 'variables',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				placeholder: 'Add Variable',
				default: {},
				description: 'Values the agent uses in the conversation, by the name of the variable',
				options: [
					{
						displayName: 'Variable',
						name: 'variable',
						values: [
							{ displayName: 'Name', name: 'name', type: 'string', default: '' },
							{ displayName: 'Value', name: 'value', type: 'string', default: '' },
						],
					},
				],
			},
		],
	},

	// ----- call: get, getTranscript -----
	{
		displayName: 'Call ID',
		name: 'callId',
		type: 'string',
		required: true,
		default: '',
		displayOptions: forOperation('call', 'get', 'getTranscript'),
	},

	// ----- call: getOutbound -----
	{
		displayName: 'Outbound Call ID',
		name: 'outboundCallId',
		type: 'string',
		required: true,
		default: '',
		description: 'The ID returned by the Start operation',
		displayOptions: forOperation('call', 'getOutbound'),
	},

	// ----- call and agent: getAll -----
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
		displayOptions: { show: { resource: ['call', 'agent'], operation: ['getAll'] } },
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
		displayOptions: {
			show: { resource: ['call', 'agent'], operation: ['getAll'], returnAll: [false] },
		},
	},
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: forOperation('call', 'getAll'),
		options: [
			{
				displayName: 'Agent',
				name: 'agentId',
				...agentLocator,
				description: 'Only the calls handled by this agent',
			},
			{
				displayName: 'Direction',
				name: 'direction',
				type: 'options',
				default: 'inbound',
				options: [
					{ name: 'Inbound', value: 'inbound' },
					{ name: 'Outbound', value: 'outbound' },
					{ name: 'Web', value: 'web' },
				],
			},
			{
				displayName: 'Period',
				name: 'period',
				type: 'options',
				default: '7d',
				description: 'The period to read. The default is the last 7 days.',
				options: [
					{ name: 'Last 12 Months', value: '12m' },
					{ name: 'Last 30 Days', value: '30d' },
					{ name: 'Last 6 Months', value: '6m' },
					{ name: 'Last 7 Days', value: '7d' },
					{ name: 'Previous Month', value: 'last_month' },
					{ name: 'Today', value: 'today' },
				],
			},
			{
				displayName: 'Status',
				name: 'status',
				type: 'multiOptions',
				default: [],
				options: [
					{ name: 'Completed', value: 'completed' },
					{ name: 'Failed', value: 'failed' },
					{ name: 'Forwarded', value: 'forwarded' },
					{ name: 'In Progress', value: 'in_progress' },
					{ name: 'Interrupted', value: 'interrupted' },
					{ name: 'Missed: Agent Suspended', value: 'missed_agent_suspended' },
					{ name: 'Missed: Lines Busy', value: 'missed_lines_busy' },
					{ name: 'Missed: Organization Suspended', value: 'missed_suspended' },
					{ name: 'Missed: Platform Busy', value: 'missed_platform' },
					{ name: 'Missed: Quota Exhausted', value: 'missed_quota' },
					{ name: 'Not Answered', value: 'not_answered' },
				],
			},
		],
	},
];
