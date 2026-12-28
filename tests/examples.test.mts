import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const folder = new URL('../examples/', import.meta.url);

test('the examples carry no credentials, saved data or IDs of an account', () => {
	const files = readdirSync(folder).filter((file) => file.endsWith('.json'));
	assert.equal(files.length, 4);
	for (const file of files) {
		const text = readFileSync(new URL(file, folder), 'utf8');
		const { nodes, connections, pinData } = JSON.parse(text);
		const names = new Set(nodes.map((node: { name: string }) => node.name));
		assert.deepEqual(pinData, {}, file);
		assert.doesNotMatch(text, /"credentials"|vx_(live|test)_|whsec_|Bearer /, file);
		assert.ok(nodes.some((node: { type: string }) => node.type.startsWith('n8n-nodes-voxai.')), file);
		for (const [from, { main }] of Object.entries(connections) as Array<[string, { main: Array<Array<{ node: string }>> }]>) {
			assert.ok(names.has(from), `${file}: ${from}`);
			for (const target of main.flat()) assert.ok(names.has(target.node), `${file}: ${target.node}`);
		}
	}
});
