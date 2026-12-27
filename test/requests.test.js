const assert = require('node:assert/strict');
const { test } = require('node:test');

const { ok, PNG, refusal, run } = require('./n8n');

const balance = { resource: 'account', operation: 'getBalance' };
const image = {
	resource: 'image',
	operation: 'generate',
	model: 'seedream-5-0',
	prompt: 'A red sneaker',
};
const picture = ok({ data: [{ b64_json: PNG.toString('base64') }] });

const broken = (code, message) => () => {
	throw Object.assign(new Error(message), { code });
};
const lostConnection = broken('ECONNRESET', 'socket hang up');
const noConnection = broken('ENOTFOUND', 'getaddrinfo ENOTFOUND router.flatkey.ai');

test('a request goes out with the credential and says that it comes from n8n', async (t) => {
	const { items, requests } = await run(t, {
		parameters: balance,
		service: () => ok({ remaining: 34.18, used: 185.13 }),
	});
	assert.deepEqual(items, [{ json: { remaining: 34.18, used: 185.13 }, pairedItem: { item: 0 } }]);
	assert.equal(requests[0].credential, 'flatkeyApi');
	assert.equal(requests[0].url, 'https://router.flatkey.ai/v1/credits');
	assert.equal(requests[0].headers['x-flatkey-client'], 'n8n');
});

test('a free request is sent again when the service or the connection has a bad moment', async (t) => {
	const answers = [() => refusal(503, 'try again'), lostConnection, () => ok({ remaining: 1 })];
	const { items, requests } = await run(t, {
		parameters: balance,
		service: (request, n) => answers[n - 1](),
	});
	assert.equal(requests.length, 3);
	assert.equal(items[0].json.remaining, 1);
});

test('an order is sent again only after "too many requests"', async (t) => {
	const { requests } = await run(t, {
		parameters: image,
		service: (request, n) => (n === 1 ? refusal(429, 'slow down') : picture),
	});
	assert.equal(requests.length, 2);

	for (const service of [
		lostConnection,
		() => refusal(500, 'broken'),
		() => refusal(503, 'down'),
	]) {
		await assert.rejects(run(t, { parameters: image, service }), (error) => {
			assert.equal(error.requests.length, 1);
			return true;
		});
	}
});

test('an order that never reached Flatkey is sent again', async (t) => {
	const { requests } = await run(t, {
		parameters: image,
		service: (request, n) => (n === 1 ? noConnection() : picture),
	});
	assert.equal(requests.length, 2);

	await assert.rejects(run(t, { parameters: image, service: noConnection }), (error) => {
		assert.equal(error.requests.length, 4);
		assert.equal(error.message, 'No answer from Flatkey');
		assert.match(error.description, /^Check the internet connection.*ENOTFOUND/);
		return true;
	});
});

test('after an order without a clear answer people are sent to their finished files first', async (t) => {
	const gateway = () => ({ statusCode: 524, body: '<html>A timeout occurred</html>' });
	const timeout = broken('ECONNABORTED', 'timeout of 600000ms exceeded');
	for (const service of [lostConnection, timeout, gateway]) {
		await assert.rejects(run(t, { parameters: image, service }), {
			message: /^(No answer from Flatkey|Flatkey could not complete the request)$/,
			description:
				/^The order may have been accepted.*console\.flatkey\.ai\/usage-logs\/task before/,
		});
	}
	await assert.rejects(
		run(t, { parameters: image, service: () => refusal(503, 'The model is not available') }),
		{ description: /^Run the node again in a few minutes.*The model is not available$/ },
	);
});

test('a refusal says what to do next', async (t) => {
	const cases = [
		[401, 'Invalid token', 'Flatkey does not accept this API key', /console\.flatkey\.ai\/keys/],
		[403, 'This token has insufficient quota', 'The balance is too low for this request', /wallet/],
		[402, 'Payment required', 'The balance is too low for this request', /wallet/],
		[403, 'No access', 'This API key may not use seedream-5-0', /settings of the key/],
		[400, 'The prompt is too long', 'The prompt is too long', /Check the values/],
	];
	for (const [status, said, message, description] of cases) {
		await assert.rejects(run(t, { parameters: image, service: () => refusal(status, said) }), {
			name: 'NodeApiError',
			httpCode: String(status),
			message,
			description,
		});
	}
});

test('a request waits longer than a minute while Flatkey says "too many requests"', async (t) => {
	const times = [];
	const service = () => {
		times.push(Date.now());
		return refusal(429, 'slow down');
	};
	for (const parameters of [balance, image]) {
		times.length = 0;
		await assert.rejects(run(t, { parameters, service }), { message: 'Too many requests at once' });
		assert.ok(times.at(-1) - times[0] > 60_000);
	}
});

test('once a run is stopped nothing is ordered any more', async (t) => {
	for (const answer of [picture, refusal(429, 'slow down')]) {
		const stop = new AbortController();
		const service = () => {
			stop.abort();
			return answer;
		};
		const { requests } = await run(t, {
			parameters: image,
			files: [{}, {}, {}],
			continueOnFail: true,
			service,
			stopped: stop.signal,
		});
		assert.equal(requests.length, 1);
	}
});

test('with "continue" a failed item does not stop the others', async (t) => {
	const { items } = await run(t, {
		parameters: image,
		files: [{}, {}],
		continueOnFail: true,
		service: (request, n) => (n === 1 ? refusal(400, 'The prompt is too long') : picture),
	});
	assert.deepEqual(items[0].json, { error: 'The prompt is too long' });
	assert.deepEqual(items[0].pairedItem, { item: 0 });
	assert.equal(items[1].binary.data.mimeType, 'image/png');
	assert.deepEqual(items[1].pairedItem, { item: 1 });
});
