import { createHash } from 'crypto';

export interface IdempotencyParts {
	instanceId: string;
	workflowId: string;
	executionId: string;
	nodeId: string;
	/** Set only when the node runs as a tool. */
	toolCall?: { agentId: string; to: string };
	runIndex: number;
	itemIndex: number;
}

/**
 * Same execution, node, run and item: same key. When n8n repeats a failed node ("Retry On Fail"),
 * VOXAI recognizes the request and does not place a second call. A failed attempt keeps its key too:
 * after a 5xx or a lost connection the call may have started, so a new key could call twice.
 *
 * As a tool of an AI agent a repeated attempt can get a new run index, so run and item cannot tell
 * two attempts apart: there the agent and the number do. One execution calls a person once.
 */
export function idempotencyKeyFor(parts: IdempotencyParts): string {
	const source = JSON.stringify([
		parts.instanceId,
		parts.workflowId,
		parts.executionId,
		parts.nodeId,
		...(parts.toolCall
			? ['tool', parts.toolCall.agentId, parts.toolCall.to]
			: [parts.runIndex, parts.itemIndex]),
	]);
	return createHash('sha256').update(source).digest('hex');
}
