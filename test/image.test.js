const assert = require('node:assert/strict');
const { test } = require('node:test');

const { JPEG, ok, PNG, run } = require('./n8n');

const seedream = {
	resource: 'image',
	operation: 'generate',
	model: 'seedream-5-0',
	prompt: 'A red sneaker',
};
const gemini = { ...seedream, model: 'gemini-3.1-flash-image' };

const answerSeedream = () => ok({ data: [{ b64_json: PNG.toString('base64') }] });
const answerGemini = () =>
	ok({
		candidates: [
			{
				content: {
					parts: [{ text: 'Here it is' }, { inlineData: { data: JPEG.toString('base64') } }],
				},
			},
		],
	});

const orderOf = async (t, parameters, service = answerSeedream) => {
	const { items, requests } = await run(t, { parameters, service });
	assert.equal(requests.length, 1);
	return { item: items[0], url: requests[0].url, body: requests[0].body };
};
const refuses = async (t, parameters, message) =>
	await assert.rejects(run(t, { parameters, service: answerSeedream }), (error) => {
		assert.match(error.message, message);
		assert.equal(error.requests.length, 0);
		return true;
	});

test('Seedream makes an image without a mark and returns it as a file', async (t) => {
	const { item, url, body } = await orderOf(t, seedream);
	assert.equal(url, 'https://router.flatkey.ai/v1/images/generations');
	assert.deepEqual(body, {
		model: 'seedream-5-0',
		prompt: 'A red sneaker',
		size: '2K',
		response_format: 'b64_json',
		watermark: false,
	});
	assert.deepEqual(item.json, { model: 'seedream-5-0', resolution: '2K', mimeType: 'image/png' });
	assert.deepEqual(item.binary.data, { data: PNG, fileName: 'image.png', mimeType: 'image/png' });
});

test('every size of every Seedream model is one the model makes', async (t) => {
	const models = {
		'seedream-4-5': { resolutions: ['2K', '4K'], pixels: [3_686_400, 16_777_216] },
		'seedream-5-0': { resolutions: ['2K', '3K', '4K'], pixels: [3_686_400, 16_777_216] },
		'seedream-5-0-pro': { resolutions: ['1K', '1.5K', '2K'], pixels: [921_600, 4_624_220] },
	};
	const ratios = ['1:1', '16:9', '2:3', '21:9', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16'];
	for (const [model, { resolutions, pixels }] of Object.entries(models)) {
		for (const resolution of resolutions) {
			for (const aspectRatio of ratios) {
				const options = { resolution, aspectRatio };
				const { body } = await orderOf(t, { ...seedream, model, options });
				const [width, height] = body.size.split('x').map(Number);
				const [across, down] = aspectRatio.split(':').map(Number);
				const what = `${model} ${resolution} ${aspectRatio}: ${body.size}`;
				assert.ok(width * height >= pixels[0] && width * height <= pixels[1], what);
				assert.ok(Math.abs(width / height / (across / down) - 1) < 0.02, what);
			}
		}
	}
});

test('Seedream takes a file format', async (t) => {
	const { body } = await orderOf(t, { ...seedream, options: { fileFormat: 'jpeg' } });
	assert.equal(body.output_format, 'jpeg');
});

test('every model returns a link when asked, and the link leads to the storage of Flatkey', async (t) => {
	const cases = [
		[seedream, answerSeedream, PNG, 'image/png'],
		[gemini, answerGemini, JPEG, 'image/jpeg'],
	];
	for (const [model, answer, file, mimeType] of cases) {
		const { items, requests } = await run(t, {
			parameters: { ...model, options: { returnLink: true } },
			service: (request) =>
				request.url.includes('/temp-media/')
					? ok({ data: { signed_url: 'https://storage.example.com/1' } })
					: answer(request),
		});
		assert.deepEqual(
			items[0].json,
			{
				model: model.model,
				resolution: model === seedream ? '2K' : '1K',
				mimeType,
				url: 'https://storage.example.com/1',
			},
			model.model,
		);
		assert.equal(items[0].binary, undefined);
		assert.equal(requests.length, 2);
		assert.equal(requests[1].url, 'https://router.flatkey.ai/v1/temp-media/images');
		assert.ok(requests[1].body.includes(file));
	}
});

test('without a link the image is not lost', async (t) => {
	const large = Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]);
	const refused = () => ok({ success: false, message: 'Uploads are closed' });
	const lost = () => {
		throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
	};
	const cases = [
		[PNG, refused, /^The image was not accepted, so there is no link/, 1],
		[PNG, lost, /^No answer from Flatkey, so there is no link/, 4],
		[large, refused, /^The image is larger than 20 MB, so there is no link/, 0],
	];
	for (const [file, upload, message, uploads] of cases) {
		const { items, requests } = await run(t, {
			parameters: { ...seedream, options: { returnLink: true, outputField: 'ad' } },
			service: ({ url }) =>
				url.includes('/temp-media/')
					? upload()
					: ok({ data: [{ b64_json: file.toString('base64') }] }),
		});
		assert.match(items[0].json.linkError, message);
		assert.match(items[0].json.linkError, /The field "ad" holds the image/);
		assert.equal(items[0].json.url, undefined);
		assert.ok(items[0].binary.ad.data.equals(file));
		assert.equal(requests.length, 1 + uploads, 'the image is ordered once');
	}
});

test('Gemini gets its own request and the file type comes from the file', async (t) => {
	const options = {
		aspectRatio: '4:5',
		references: 'https://example.com/shoe.webp',
		outputField: 'ad',
	};
	const { item, url, body } = await orderOf(t, { ...gemini, options }, answerGemini);
	assert.equal(
		url,
		'https://router.flatkey.ai/v1beta/models/gemini-3.1-flash-image:generateContent',
	);
	assert.deepEqual(body.contents[0].parts, [
		{ text: 'A red sneaker' },
		{ fileData: { mimeType: 'image/webp', fileUri: 'https://example.com/shoe.webp' } },
	]);
	assert.deepEqual(body.generationConfig.imageConfig, { imageSize: '1K', aspectRatio: '4:5' });
	assert.equal(item.json.mimeType, 'image/jpeg');
	assert.equal(item.binary.ad.fileName, 'image.jpeg');
});

test('when Gemini answers with words only, people see the words', async (t) => {
	const service = () =>
		ok({ candidates: [{ content: { parts: [{ text: 'I cannot draw this.' }] } }] });
	await assert.rejects(run(t, { parameters: gemini, service }), {
		message: 'The model returned no image',
		description: 'The model says: I cannot draw this.',
	});
});

test('what a model does not take is refused before anything is ordered', async (t) => {
	const many = Array.from({ length: 11 }, (_, n) => `https://example.com/${n}.png`).join(', ');
	const cases = [
		[{ ...seedream, options: { resolution: '1K' } }, /Seedream 5\.0 does not make images in 1K/],
		[{ ...gemini, options: { resolution: '3K' } }, /does not make images in 3K/],
		[{ ...gemini, options: { fileFormat: 'png' } }, /does not let you choose the file format/],
		[
			{ ...seedream, model: 'seedream-5-0-pro', options: { references: many } },
			/at most 10 reference/,
		],
		[{ ...seedream, options: { references: 'https://example.com/clip.mp4' } }, /take images only/],
		[{ ...seedream, model: 'dall-e-3' }, /no image model "dall-e-3"/],
	];
	for (const [parameters, message] of cases) await refuses(t, parameters, message);
});
