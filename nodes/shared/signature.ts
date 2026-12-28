import { createHmac, timingSafeEqual } from 'crypto';

/** Maximum distance between the signature time and now, in seconds. */
export const TOLERANCE_SECONDS = 300;

/**
 * Checks the `VoxAI-Signature` header (`t=<unix seconds>,v1=<hex>[,v1=<hex>]`) against the raw body.
 * While a secret is being rotated there are two `v1` values: any of them may match.
 */
export function isValidSignature(
	rawBody: Buffer,
	header: string | undefined,
	secret: string,
	nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
	if (!header || !secret) return false;
	const parts = header.split(',').map((part) => part.trim());
	const times = parts.filter((part) => part.startsWith('t=')).map((part) => part.slice(2));
	if (times.length !== 1 || !/^\d{1,12}$/.test(times[0])) return false;
	if (Math.abs(nowSeconds - Number(times[0])) > TOLERANCE_SECONDS) return false;

	const expected = createHmac('sha256', secret).update(`${times[0]}.`).update(rawBody).digest();
	return parts
		.filter((part) => part.startsWith('v1='))
		.map((part) => part.slice(3))
		.some(
			(value) =>
				/^[0-9a-f]{64}$/.test(value) && timingSafeEqual(Buffer.from(value, 'hex'), expected),
		);
}
