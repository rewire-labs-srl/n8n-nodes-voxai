import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import { idempotencyKeyFor } from '../dist/nodes/shared/idempotency.js';
import { isValidSignature, TOLERANCE_SECONDS } from '../dist/nodes/shared/signature.js';

const SECRET = 'whsec_test_only';
const NOW = 1791021600;
const BODY = Buffer.from('{"id":"e1","type":"call.analyzed","note":"perché"}', 'utf8');
const sign = (body: Buffer, secret: string, t: number | string) =>
	createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');

test('accepts the signature of the exact bytes', () => {
	assert.equal(isValidSignature(BODY, `t=${NOW},v1=${sign(BODY, SECRET, NOW)}`, SECRET, NOW), true);
});

test('accepts either signature while a secret is being rotated', () => {
	const old = sign(BODY, SECRET, NOW);
	const next = sign(BODY, 'whsec_next', NOW);
	assert.equal(isValidSignature(BODY, `t=${NOW},v1=${next},v1=${old}`, SECRET, NOW), true);
	assert.equal(isValidSignature(BODY, `t=${NOW}, v1=${old}, v1=${next}`, SECRET, NOW), true);
});

test('refuses a changed body, another secret and a time outside the tolerance', () => {
	const header = `t=${NOW},v1=${sign(BODY, SECRET, NOW)}`;
	assert.equal(isValidSignature(Buffer.concat([BODY, Buffer.from(' ')]), header, SECRET, NOW), false);
	assert.equal(isValidSignature(BODY, header, 'whsec_other', NOW), false);
	assert.equal(isValidSignature(BODY, header, SECRET, NOW + TOLERANCE_SECONDS), true);
	assert.equal(isValidSignature(BODY, header, SECRET, NOW + TOLERANCE_SECONDS + 1), false);
	assert.equal(isValidSignature(BODY, header, SECRET, NOW - TOLERANCE_SECONDS - 1), false);
});

test('refuses missing or malformed headers and an empty secret', () => {
	const hex = sign(BODY, SECRET, NOW);
	for (const header of [
		undefined,
		'',
		`v1=${hex}`,
		`t=${NOW}`,
		`t=${NOW},v1=`,
		`t=${NOW},v1=${hex.slice(2)}`,
		`t=${NOW},v1=${hex.toUpperCase()}`,
		`t=${NOW},t=${NOW},v1=${hex}`,
		`t=x,v1=${hex}`,
		`t=${NOW},v0=${hex}`,
	]) {
		assert.equal(isValidSignature(BODY, header, SECRET, NOW), false, String(header));
	}
	assert.equal(isValidSignature(BODY, `t=${NOW},v1=${sign(BODY, '', NOW)}`, '', NOW), false);
});

test('the idempotency key is stable for a retry and different for anything else', () => {
	const base = {
		instanceId: 'i',
		workflowId: 'w',
		executionId: '1',
		nodeId: 'n',
		runIndex: 0,
		itemIndex: 0,
	};
	const key = idempotencyKeyFor(base);
	assert.match(key, /^[A-Za-z0-9_-]{16,64}$/);
	assert.equal(idempotencyKeyFor({ ...base }), key);
	const others = [
		{ ...base, instanceId: 'j' },
		{ ...base, workflowId: 'x' },
		{ ...base, executionId: '2' },
		{ ...base, nodeId: 'm' },
		{ ...base, runIndex: 1 },
		{ ...base, itemIndex: 1 },
	].map(idempotencyKeyFor);
	assert.equal(new Set([key, ...others]).size, 7);
});
