import type {
	IBinaryData,
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	IN8nHttpFullResponse,
} from 'n8n-workflow';
import { jsonParse, NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';

export const BASE_URL = 'https://router.flatkey.ai';

/** Tells Flatkey that a request comes from n8n. */
export const CLIENT_HEADERS = { 'x-flatkey-client': 'n8n' };

const CONSOLE_URL = 'https://console.flatkey.ai';

/** The console keeps every finished image and video for 30 days. */
export const FINISHED_FILES_URL = `${CONSOLE_URL}/usage-logs/task`;

const CHECK_FIRST = `The order may have been accepted all the same. Look for the result at ${FINISHED_FILES_URL} before you run the node again.`;

/** Codes of a connection that never came about, so the request cannot have arrived. */
const NOT_CONNECTED = ['EAI_AGAIN', 'ECONNREFUSED', 'ENOTFOUND'];

/** Pauses before the same request is sent again. */
const RETRY_AFTER_MS = [2_000, 5_000, 10_000];
/**
 * Flatkey takes ten uploads and ten video downloads a minute from one address. Together these
 * pauses last longer than that minute, so a run with more files gets through.
 */
const RETRY_AFTER_429_MS = [...RETRY_AFTER_MS, 20_000, 30_000];

const REQUEST_TIMEOUT_MS = 2 * 60_000;
/** Large images and long videos can take several minutes. */
const ORDER_TIMEOUT_MS = 10 * 60_000;

export interface FlatkeyRequest {
	method?: IHttpRequestMethods;
	body?: IDataObject | Buffer;
	headers?: IDataObject;
	/** The model this request orders something from. Set it for every request that costs money. */
	order?: string;
}

/** Sends a request with the Flatkey credential and returns the JSON answer. */
export async function flatkeyRequest(
	this: IExecuteFunctions,
	itemIndex: number,
	path: string,
	{ order, headers, ...request }: FlatkeyRequest = {},
): Promise<IDataObject> {
	const options: IHttpRequestOptions = {
		...request,
		url: `${BASE_URL}${path}`,
		headers: { ...CLIENT_HEADERS, ...headers },
		json: true,
		timeout: order ? ORDER_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	const body = await send.call(
		this,
		itemIndex,
		async () => await this.helpers.httpRequestWithAuthentication.call(this, 'flatkeyApi', options),
		order,
	);
	return jsonOf(body);
}

/** Downloads a finished video. Its address needs no key and forwards to the storage. */
export async function downloadVideo(
	this: IExecuteFunctions,
	itemIndex: number,
	id: string,
): Promise<IBinaryData> {
	const options: IHttpRequestOptions = {
		url: videoUrl(id),
		encoding: 'arraybuffer',
		timeout: ORDER_TIMEOUT_MS,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	const file = await send.call(
		this,
		itemIndex,
		async () => await this.helpers.httpRequest(options),
	);
	return await this.helpers.prepareBinaryData(
		Buffer.from(file as Buffer),
		`${id}.mp4`,
		'video/mp4',
	);
}

export function videoUrl(id: string): string {
	return `${BASE_URL}/v1/videos/${encodeURIComponent(id)}/content`;
}

/**
 * Reading, uploading and downloading are free, so those requests are repeated when the connection
 * or the service has a bad moment. An order is repeated only when it is certain that it was not
 * accepted: it never reached Flatkey, or the answer was a 429. In any other case a second order
 * could be charged as well.
 */
async function send(
	this: IExecuteFunctions,
	itemIndex: number,
	request: () => Promise<IN8nHttpFullResponse>,
	order?: string,
): Promise<unknown> {
	for (let attempt = 0; ; attempt++) {
		// Once a run is stopped, nothing is sent any more.
		this.getExecutionCancelSignal()?.throwIfAborted();
		let response: IN8nHttpFullResponse;
		try {
			response = await request();
		} catch (error) {
			const { code, reason } = connectionFault(error);
			const maybeAccepted = order !== undefined && !NOT_CONNECTED.includes(code);
			const pause = RETRY_AFTER_MS[attempt];
			if (maybeAccepted || pause === undefined) {
				const advice = maybeAccepted
					? CHECK_FIRST
					: 'Check the internet connection of n8n and run the node again.';
				// An error of n8n that is passed on keeps its own text, which says to send the request again
				// at once. So the new error gets the reason only.
				throw new NodeApiError(
					this.getNode(),
					{ message: reason },
					{
						itemIndex,
						message: 'No answer from Flatkey',
						description: `${advice} n8n says: ${reason}`,
					},
				);
			}
			await sleep(pause);
			continue;
		}

		const { statusCode, body } = response;
		if (statusCode < 400) return body;
		const pause = (statusCode === 429 ? RETRY_AFTER_429_MS : RETRY_AFTER_MS)[attempt];
		if (pause !== undefined && (order ? statusCode === 429 : isTemporary(statusCode))) {
			await sleep(pause);
			continue;
		}
		const reason = reasonOf(body);
		throw new NodeApiError(
			this.getNode(),
			{ message: reason ?? '', statusCode },
			{ itemIndex, httpCode: String(statusCode), ...explain(statusCode, reason, order) },
		);
	}
}

/** Why there was no answer. n8n puts a text of its own in front of the reason its HTTP client gave. */
function connectionFault(error: unknown): { code: string; reason: string } {
	const { code, httpCode, message, messages } = error as Partial<NodeApiError> & { code?: string };
	const name = code ?? httpCode ?? '';
	return { code: name, reason: messages?.[0] || message || name };
}

/** What a failed item reports. An answer of Flatkey keeps its status, everything else gets the item it belongs to. */
export function asNodeError(
	context: IExecuteFunctions,
	error: unknown,
	itemIndex: number,
): NodeApiError | NodeOperationError {
	if (error instanceof NodeApiError) return error;
	return new NodeOperationError(context.getNode(), error as Error, { itemIndex });
}

/** Whether the same request can be answered a moment later. */
export function isTemporary(statusCode: number): boolean {
	return statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

export function isCancelled(context: IExecuteFunctions): boolean {
	return context.getExecutionCancelSignal()?.aborted === true;
}

/** The reason Flatkey gives in an answer. The shape of the answer depends on what refused the request. */
export function reasonOf(body: unknown): string | undefined {
	const { error, message } = jsonOf(body);
	const reason = (error as IDataObject | undefined)?.message ?? error ?? message;
	return typeof reason === 'string' && reason.trim() ? reason.trim() : undefined;
}

function jsonOf(body: unknown): IDataObject {
	const text = Buffer.isBuffer(body) ? body.toString() : body;
	if (typeof text !== 'string') return (text ?? {}) as IDataObject;
	return jsonParse<IDataObject>(text, { fallbackValue: {} });
}

function explain(
	statusCode: number,
	reason: string | undefined,
	order: string | undefined,
): { message: string; description: string } {
	const said = reason ? ` Flatkey says: ${reason}` : '';
	if (statusCode === 401) {
		return {
			message: 'Flatkey does not accept this API key',
			description: `Check the key in the credential. Your keys are at ${CONSOLE_URL}/keys.${said}`,
		};
	}
	if (statusCode === 402 || (statusCode === 403 && /quota|balance/i.test(reason ?? ''))) {
		return {
			message: 'The balance is too low for this request',
			description: `Add balance at ${CONSOLE_URL}/wallet, or raise the quota of the key at ${CONSOLE_URL}/keys.${said}`,
		};
	}
	if (statusCode === 403 && order) {
		return {
			message: `This API key may not use ${order}`,
			description: `Allow the model in the settings of the key at ${CONSOLE_URL}/keys, or choose another model.${said}`,
		};
	}
	if (reason === 'task_not_exist') {
		return {
			message: 'Flatkey has no video with this ID',
			description:
				'Check the ID. A video can only be read with a key of the account that ordered it.',
		};
	}
	if (statusCode === 410) {
		return {
			message: 'Flatkey no longer has this video',
			description: 'Flatkey keeps finished videos for 30 days. Generate the video again.',
		};
	}
	if (statusCode === 429) {
		return {
			message: 'Too many requests at once',
			description: `Wait a minute and run the node again, or send fewer items at a time.${said}`,
		};
	}
	if (statusCode >= 500) {
		// Without a reason the answer comes from a gateway on the way, which knows nothing about the order.
		const next = order
			? reason
				? 'Run the node again in a few minutes, or choose another model.'
				: CHECK_FIRST
			: 'Run the node again in a few minutes.';
		return { message: 'Flatkey could not complete the request', description: `${next}${said}` };
	}
	return {
		message: reason ?? `Flatkey refused the request with status ${statusCode}`,
		description: 'Check the values in the node and run it again.',
	};
}
