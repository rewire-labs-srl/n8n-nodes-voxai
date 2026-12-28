import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { Voxai } from '../dist/nodes/Voxai/Voxai.node.js';
import type { Answer } from './helpers.mts';
import { fakeContext, NODE } from './helpers.mts';

// The ESM build of n8n-workflow does not load in Node: this is the build that the node itself uses.
const { NodeApiError } = createRequire(import.meta.url)(
	'n8n-workflow',
) as typeof import('n8n-workflow');

function run(
	parameters: Record<string, unknown>,
	answer?: Answer,
	extra: Record<string, unknown> = {},
	baseUrl?: string,
) {
	const f = fakeContext({
		answer,
		parameters,
		baseUrl,
		extra: {
			getInputData: () => [{ json: {} }],
			continueOnFail: () => false,
			getExecutionId: () => '7',
			getInstanceId: () => 'inst',
			getWorkflow: () => ({ id: 'wf' }),
			getWorkflowDataProxy: () => ({ $runIndex: 0 }),
			...extra,
		},
	});
	return { ...f, result: async () => await new Voxai().execute.call(f.context as never) };
}
const START = {
	resource: 'call',
	operation: 'start',
	agentId: 'ag-1',
	to: '+39 333 123 4567',
	basis: 'callback_request',
	purpose: 'service',
};
const accepted: Answer = () => ({ statusCode: 201, body: { id: 'o-1', status: 'dialing' } });

test('start sends the declared origin and a key that a retry repeats', async () => {
	const parameters = {
		...START,
		additionalFields: {
			reference: 12,
			oppositionRegisterCheckedOn: '2026-12-01T00:00:00',
			variables: { variable: [{ name: 'nome', value: 'Ada' }, { name: '', value: 'x' }] },
		},
	};
	const first = run(parameters, accepted);
	assert.deepEqual(await first.result(), [
		[{ json: { id: 'o-1', status: 'dialing' }, pairedItem: { item: 0 } }],
	]);
	assert.equal(first.sent[0].url, 'https://api.example.com/v1/calls');
	assert.deepEqual(first.sent[0].body, {
		agent_id: 'ag-1',
		to: '+393331234567',
		contact_origin: {
			basis: 'callback_request',
			purpose: 'service',
			reference: '12',
			opposition_register_checked_on: '2026-12-01',
		},
		variables: { nome: 'Ada' },
	});
	const retry = run(parameters, accepted);
	await retry.result();
	assert.equal(retry.sent[0].headers['Idempotency-Key'], first.sent[0].headers['Idempotency-Key']);
	const loop = run(parameters, accepted, { getWorkflowDataProxy: () => ({ $runIndex: 1 }) });
	await loop.result();
	assert.notEqual(loop.sent[0].headers['Idempotency-Key'], first.sent[0].headers['Idempotency-Key']);
});

test('start calls nobody without basis, purpose or an execution ID', async () => {
	for (const r of [
		run({ ...START, basis: '' }, accepted),
		run({ ...START, purpose: '' }, accepted),
		run(START, accepted, { getExecutionId: () => undefined }),
	]) {
		await assert.rejects(r.result());
		assert.equal(r.sent.length, 0);
	}
});

test('start: an uncertain outcome is returned as it is, with a single request', async () => {
	const r = run(START, () => ({ statusCode: 202, body: { id: 'o-1', status: 'uncertain' } }));
	const [[item]] = await r.result();
	assert.equal(item.json.status, 'uncertain');
	assert.equal(r.sent.length, 1);
});

test('a failed start is sent once, keeps its key and says what to do', async () => {
	const busy = () => ({
		statusCode: 429,
		headers: { 'retry-after': '30' },
		body: { error: 'All lines are busy.', code: 'lines_busy' },
	});
	const first = run(START, busy, { continueOnFail: () => true });
	const [[item]] = await first.result();
	assert.deepEqual(item.json, {
		error: 'All lines are busy.',
		details: { code: 'lines_busy', status: 429, retry_after_seconds: 30 },
	});
	// n8n drops the details of an item that has "error" next to "json".
	assert.equal(item.error, undefined);
	assert.equal(first.sent.length, 1);
	const retry = run(START, () => ({
		statusCode: 409,
		body: { error: 'Unknown outcome.', code: 'idempotency_outcome_unknown' },
	}));
	await assert.rejects(retry.result(), (error: never) => {
		assert.match((error as { description: string }).description, /Read the calls/);
		return true;
	});
	assert.equal(retry.sent[0].headers['Idempotency-Key'], first.sent[0].headers['Idempotency-Key']);
});

test('a failed item always replaces the details of the previous pass of a loop', async () => {
	const reset = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
	const lost: Answer = () => {
		throw reset();
	};
	// The request helper of n8n throws an error of this class.
	const wrapped: Answer = () => {
		throw new NodeApiError(NODE, reset() as never);
	};
	const page: Answer = () => ({ statusCode: 200, body: '<html></html>' });
	for (const [parameters, answer, code] of [
		[START, lost, 'no_api_response'],
		[START, wrapped, 'no_api_response'],
		[START, page, 'no_api_response'],
		[{ ...START, basis: '' }, accepted, 'node_error'],
	] as const) {
		const r = run(parameters, answer, { continueOnFail: () => true });
		const [[item]] = await r.result();
		assert.deepEqual(item.json.details, { code });
		assert.deepEqual(Object.keys(item.json), ['error', 'details']);
		assert.doesNotMatch(String(item.json.error), /retry/i);
	}
	const down: Answer = () => ({ statusCode: 503, body: { error: 'Down.', code: 'unavailable' } });
	for (const answer of [lost, wrapped]) {
		await assert.rejects(run(START, answer).result(), (error: never) => {
			const { message, description } = error as { message: string; description: string };
			assert.equal(message, 'No answer from VOXAI');
			assert.match(description, /^The connection failed: socket hang up\./);
			return true;
		});
	}
	for (const answer of [lost, wrapped, page, down]) {
		await assert.rejects(run(START, answer).result(), (error: never) => {
			assert.match((error as { description: string }).description, /This call may have started/);
			return true;
		});
	}
});

test('a list that stops halfway says which calls were already requested', async () => {
	let count = 0;
	const answer: Answer = () =>
		++count < 3
			? { statusCode: 201, body: { id: `o-${count}`, status: 'dialing' } }
			: { statusCode: 429, body: { error: 'All lines are busy.', code: 'lines_busy' } };
	const items = { getInputData: () => [{ json: {} }, { json: {} }, { json: {} }, { json: {} }] };
	const stopped = run(START, answer, items);
	await assert.rejects(stopped.result(), (error: never) => {
		const { message, description } = error as { message: string; description: string };
		assert.equal(message, 'All lines are busy.');
		assert.match(description, /only the items that did not start/);
		assert.match(description, /the 2 items before this one .*calls the same people again/);
		assert.match(description, /IDs: o-1, o-2$/);
		assert.doesNotMatch(description, /may have started/);
		return true;
	});
	assert.equal(stopped.sent.length, 3);
	const read = run({ resource: 'call', operation: 'get', callId: 'x' }, answer, items);
	await assert.rejects(read.result(), (error: never) => {
		assert.doesNotMatch((error as { description: string }).description, /already been requested/);
		return true;
	});
});

test('the key never travels over http and an answer that is not from the API is an error', async () => {
	for (const baseUrl of [
		'http://api.example.com',
		'http://localhost.example.com',
		'http://localhost:x@example',
		'api.example.com',
	]) {
		const r = run(START, accepted, {}, baseUrl);
		await assert.rejects(r.result(), /must use https/);
		assert.equal(r.sent.length, 0);
	}
	const spaces = run(START, accepted, {}, ' https://api.example.com/ ');
	await spaces.result();
	assert.equal(spaces.sent[0].url, 'https://api.example.com/v1/calls');
	const local = run(START, accepted, {}, 'http://localhost:8080');
	await local.result();
	assert.equal(local.sent.length, 1);
	const page = run(START, () => ({ statusCode: 200, body: '<html></html>' }));
	await assert.rejects(page.result(), /does not come from the VOXAI API/);
});

test('continue on fail exposes code and details, for example when calls start again', async () => {
	const details = { next_window_start: '2026-12-30T07:00:00.000Z' };
	const r = run(
		START,
		() => ({
			statusCode: 422,
			body: { error: 'Outside calling hours.', code: 'outside_calling_hours', details },
		}),
		{ continueOnFail: () => true },
	);
	const [[item]] = await r.result();
	assert.deepEqual(item.json, {
		error: 'Outside calling hours.',
		details: { ...details, code: 'outside_calling_hours', status: 422 },
	});
	assert.deepEqual(item.pairedItem, { item: 0 });
});

test('get many follows the cursor and stops at the limit', async () => {
	const pages: Answer = (request) => ({
		statusCode: 200,
		body: {
			data: Array.from({ length: Number(request.qs?.limit) }, (_, i) => ({ id: i })),
			has_more: true,
			next_cursor: 'next',
		},
	});
	const r = run(
		{
			resource: 'call',
			operation: 'getAll',
			returnAll: false,
			limit: 130,
			filters: { status: ['completed', 'failed'], period: '30d' },
			'filters.agentId': 'ag-1',
		},
		pages,
	);
	const [items] = await r.result();
	assert.equal(items.length, 130);
	assert.deepEqual(
		r.sent.map((s) => s.qs),
		[
			{ agent_id: 'ag-1', period: '30d', status: 'completed,failed', limit: 100 },
			{ agent_id: 'ag-1', period: '30d', status: 'completed,failed', limit: 30, cursor: 'next' },
		],
	);
});

test('get many never passes off a partial list as complete', async () => {
	for (const [next_cursor, requests] of [
		['same', 2],
		[null, 1],
	]) {
		const r = run({ resource: 'agent', operation: 'getAll', returnAll: true }, () => ({
			statusCode: 200,
			body: { data: [{ id: 1 }], has_more: true, next_cursor },
		}));
		await assert.rejects(r.result(), /next page/);
		assert.equal(r.sent.length, requests);
	}
});

test('as a tool of an AI agent a new run keeps the key, another number changes it', async () => {
	const key = async (type: string, $runIndex: number, to = START.to) => {
		const r = run({ ...START, to }, accepted, {
			getNode: () => ({ ...NODE, type }),
			getWorkflowDataProxy: () => ({ $runIndex }),
		});
		await r.result();
		return r.sent[0].headers['Idempotency-Key'];
	};
	const tool = 'n8n-nodes-voxai.voxaiTool';
	assert.equal(await key(tool, 0), await key(tool, 1));
	assert.notEqual(await key(tool, 0), await key(tool, 0, '+390000000000'));
	assert.notEqual(await key(NODE.type, 0), await key(NODE.type, 1));
});

test('read operations use the documented paths and escape the ID', async () => {
	const cases: Array<[Record<string, unknown>, string]> = [
		[{ resource: 'call', operation: 'get', callId: 'a:b/c' }, '/calls/a%3Ab%2Fc'],
		[{ resource: 'call', operation: 'getTranscript', callId: 'c' }, '/calls/c/transcript'],
		[{ resource: 'call', operation: 'getOutbound', outboundCallId: 'o' }, '/outbound-calls/o'],
		[{ resource: 'usage', operation: 'get' }, '/usage'],
	];
	for (const [parameters, path] of cases) {
		const r = run(parameters);
		await r.result();
		assert.equal(r.sent[0].url, `https://api.example.com/v1${path}`);
		assert.equal(r.sent[0].method, 'GET');
	}
});
