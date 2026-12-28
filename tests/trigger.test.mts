import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import { VoxaiTrigger } from '../dist/nodes/VoxaiTrigger/VoxaiTrigger.node.js';
import type { Answer } from './helpers.mts';
import { fakeContext } from './helpers.mts';

const URL_N8N = 'https://n8n.example.com/webhook/abc/webhook';
const methods = new VoxaiTrigger().webhookMethods.default;
const hook = (o: {
	answer?: Answer;
	staticData?: Record<string, string>;
	events?: string[];
	options?: object;
}) =>
	fakeContext({
		answer: o.answer,
		staticData: o.staticData,
		parameters: { events: o.events ?? ['call.analyzed'], options: o.options ?? {} },
		extra: { getNodeWebhookUrl: () => URL_N8N },
	});
const endpoint = (over: object = {}) => ({
	id: 'e-1',
	url: URL_N8N,
	events: ['call.analyzed'],
	include_transcript: false,
	status: 'active',
	...over,
});
const list = (data: object[]) => ({
	statusCode: 200,
	body: { data, has_more: false, next_cursor: null },
});

test('create removes leftovers with the same address, then stores id and secret', async () => {
	const f = hook({
		options: { includeTranscript: true },
		answer: (r) =>
			r.method === 'GET'
				? list([endpoint({ id: 'old' }), endpoint({ id: 'other', url: 'https://x.example.com' })])
				: r.method === 'DELETE'
					? { statusCode: 204, body: '' }
					: { statusCode: 201, body: { id: 'e-2', secret: 'whsec_a', simulated: false } },
	});
	assert.equal(await methods.create.call(f.context as never), true);
	assert.deepEqual(
		f.sent.map((r) => `${r.method} ${r.url}`),
		[
			'GET https://api.example.com/v1/webhook-endpoints',
			'DELETE https://api.example.com/v1/webhook-endpoints/old',
			'POST https://api.example.com/v1/webhook-endpoints',
		],
	);
	assert.deepEqual(f.sent[2].body, {
		url: URL_N8N,
		events: ['call.analyzed'],
		description: 'n8n',
		include_transcript: true,
	});
	assert.match(f.sent[2].headers['Idempotency-Key'], /^[A-Za-z0-9_-]{16,64}$/);
	assert.deepEqual(f.staticData, { endpointId: 'e-2', secret: 'whsec_a' });
});

test('create never asks for the transcript when no chosen event carries it', async () => {
	const f = hook({
		events: ['call.missed'],
		options: { includeTranscript: true },
		answer: (r) =>
			r.method === 'GET'
				? list([])
				: { statusCode: 201, body: { id: 'e', secret: 's', simulated: false } },
	});
	await methods.create.call(f.context as never);
	assert.equal(f.sent[1].body?.include_transcript, false);
});

test('create with a test key fails with a clear message and stores nothing', async () => {
	const f = hook({
		answer: (r) =>
			r.method === 'GET'
				? list([])
				: { statusCode: 201, body: { id: 'e', secret: null, simulated: true } },
	});
	await assert.rejects(methods.create.call(f.context as never), /test API key/);
	assert.deepEqual(f.staticData, {});
});

test('an API error keeps its message, code and request id', async () => {
	const f = hook({
		answer: () => ({
			statusCode: 403,
			body: { error: 'Missing scope.', code: 'insufficient_scope', requestId: 'r-1' },
		}),
	});
	await assert.rejects(methods.create.call(f.context as never), (error: never) => {
		const e = error as { message: string; description: string; context: { voxai: object } };
		assert.match(e.message, /Missing scope/);
		assert.match(e.description, /scopes.*r-1/);
		assert.deepEqual(e.context.voxai, { code: 'insufficient_scope', status: 403 });
		return true;
	});
});

test('checkExists: nothing stored, endpoint gone, address changed', async () => {
	const none = hook({});
	assert.equal(await methods.checkExists.call(none.context as never), false);
	assert.equal(none.sent.length, 0);
	for (const answer of [
		() => ({ statusCode: 404, body: { error: 'x', code: 'not_found' } }),
		() => ({ statusCode: 200, body: endpoint({ url: 'https://old.example.com' }) }),
	]) {
		const f = hook({ answer, staticData: { endpointId: 'e-1', secret: 's' } });
		assert.equal(await methods.checkExists.call(f.context as never), false);
	}
});

test('checkExists: unchanged writes nothing; paused, other events or transcript are put right', async () => {
	const same = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		answer: () => ({ statusCode: 200, body: endpoint() }),
	});
	assert.equal(await methods.checkExists.call(same.context as never), true);
	assert.equal(same.sent.length, 1);
	const changed = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		events: ['call.missed', 'call.analyzed'],
		options: { includeTranscript: true },
		answer: () => ({ statusCode: 200, body: endpoint({ status: 'paused' }) }),
	});
	assert.equal(await methods.checkExists.call(changed.context as never), true);
	assert.equal(changed.sent[1].method, 'PATCH');
	assert.deepEqual(changed.sent[1].body, {
		events: ['call.analyzed', 'call.missed'],
		include_transcript: true,
		status: 'active',
	});
});

test('checkExists: after a rotation in the app the node gets its own secret and keeps the webhook', async () => {
	const secret_rotation = { previous_expires_at: '2026-12-30T00:00:00.000Z' };
	const f = hook({
		staticData: { endpointId: 'e-1', secret: 'old' },
		answer: (r) =>
			r.method === 'GET'
				? { statusCode: 200, body: endpoint({ secret_rotation }) }
				: { statusCode: 201, body: endpoint({ secret: 'whsec_new', simulated: false }) },
	});
	assert.equal(await methods.checkExists.call(f.context as never), true);
	assert.deepEqual(
		f.sent.map((r) => `${r.method} ${r.url.split('/v1')[1]}`),
		['GET /webhook-endpoints/e-1', 'POST /webhook-endpoints/e-1/rotate-secret'],
	);
	assert.deepEqual(f.sent[1].body, { overlap_hours: 1 });
	assert.deepEqual(f.staticData, { endpointId: 'e-1', secret: 'whsec_new' });
});

test('checkExists with a test key fails instead of looking active', async () => {
	const f = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		events: ['call.missed'],
		answer: (r) => ({ statusCode: 200, body: endpoint({ simulated: r.method === 'PATCH' }) }),
	});
	await assert.rejects(methods.checkExists.call(f.context as never), /test API key/);
});

test('a webhook that VOXAI disabled is neither deleted nor replaced', async () => {
	const off = endpoint({ status: 'disabled', disabled_reason: 'platform' });
	const removed = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		answer: () => ({ statusCode: 200, body: off }),
	});
	await methods.delete.call(removed.context as never);
	const created = hook({ answer: () => list([off]) });
	await assert.rejects(methods.create.call(created.context as never), /disabled this webhook/);
	assert.deepEqual(
		[...removed.sent, ...created.sent].map((r) => r.method),
		['GET', 'GET'],
	);
});

test('delete: 404 counts as removed, any other error is shown and keeps the data', async () => {
	const gone = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		answer: () => ({ statusCode: 404, body: {} }),
	});
	assert.equal(await methods.delete.call(gone.context as never), true);
	assert.deepEqual(gone.staticData, {});
	const broken = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		answer: () => ({ statusCode: 500, body: '' }),
	});
	await assert.rejects(methods.delete.call(broken.context as never));
	assert.deepEqual(broken.staticData, { endpointId: 'e-1', secret: 's' });
});

test('delete removes the webhook of this address and never the one of another instance', async () => {
	const own = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		answer: (r) =>
			r.method === 'GET' ? { statusCode: 200, body: endpoint() } : { statusCode: 204, body: '' },
	});
	assert.equal(await methods.delete.call(own.context as never), true);
	assert.deepEqual(
		own.sent.map((r) => r.method),
		['GET', 'DELETE'],
	);
	const copy = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		answer: () => ({ statusCode: 200, body: endpoint({ url: 'https://production.example.com' }) }),
	});
	assert.equal(await methods.delete.call(copy.context as never), true);
	assert.deepEqual(
		copy.sent.map((r) => r.method),
		['GET'],
	);
	assert.deepEqual(copy.staticData, {});
});

test('delete with a test key says that the webhook is still there and keeps the data', async () => {
	const f = hook({
		staticData: { endpointId: 'e-1', secret: 's' },
		answer: (r) =>
			r.method === 'GET'
				? { statusCode: 200, body: endpoint() }
				: { statusCode: 200, body: { simulated: true } },
	});
	await assert.rejects(methods.delete.call(f.context as never), /was not removed/);
	assert.deepEqual(f.staticData, { endpointId: 'e-1', secret: 's' });
});

function delivery(o: { type?: string; secret?: string; raw?: Buffer | null; header?: string }) {
	const event = { id: 'ev-1', type: o.type ?? 'call.analyzed', data: { object: { id: 'c-1' } } };
	const raw = Buffer.from(JSON.stringify(event));
	const t = Math.floor(Date.now() / 1000);
	const header =
		o.header ??
		`t=${t},v1=${createHmac('sha256', 'whsec_a').update(`${t}.`).update(raw).digest('hex')}`;
	const response: { status?: number } = {};
	const res = {
		status(code: number) {
			response.status = code;
			return res;
		},
		send: () => res,
		end: () => res,
	};
	const f = fakeContext({
		parameters: { events: ['call.analyzed'] },
		staticData: o.secret === '' ? {} : { secret: o.secret ?? 'whsec_a' },
		extra: {
			getRequestObject: () => ({ rawBody: o.raw === null ? undefined : (o.raw ?? raw) }),
			getResponseObject: () => res,
			getHeaderData: () => ({ 'voxai-signature': header }),
			getBodyData: () => event,
		},
	});
	return { run: async () => await new VoxaiTrigger().webhook.call(f.context as never), response, event };
}

test('webhook: a signed event starts the workflow', async () => {
	const d = delivery({});
	assert.deepEqual(await d.run(), { workflowData: [[{ json: d.event }]] });
	assert.equal(d.response.status, undefined);
});

test('webhook: 401 and no run without a valid signature, a secret or the raw body', async () => {
	for (const over of [
		{ secret: 'whsec_b' },
		{ secret: '' },
		{ raw: null },
		{ raw: Buffer.from('{}') },
		{ header: '' },
		{ header: 't=1,v1=00' },
	]) {
		const d = delivery(over);
		assert.deepEqual(await d.run(), { noWebhookResponse: true }, JSON.stringify(over));
		assert.equal(d.response.status, 401);
	}
});

test('webhook: the test event is accepted but starts nothing', async () => {
	const d = delivery({ type: 'webhook.test' });
	assert.deepEqual(await d.run(), { webhookResponse: 'OK' });
});
