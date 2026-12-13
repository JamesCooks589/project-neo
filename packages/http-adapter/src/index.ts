import { Agent, request } from 'undici';
import {
  executionError,
  jsonValueSchema,
  type HttpTransport,
  type JsonValue,
} from '@project-neo/workflow-core';

export interface TransportOptions {
  maxResponseBytes?: number;
  maxJsonBytes?: number;
  maxPreviewBytes?: number;
}

const closed =
  'The API closed the connection before it finished replying. It may have restarted or crashed; its own log should say.';
const unanswered =
  'The API did not accept a connection in time. Check that it is running and that the address is right.';
/** What went wrong with the connection, as far as its error code tells. */
const connectionProblems: Record<string, string> = {
  ECONNRESET: closed,
  EPIPE: closed,
  UND_ERR_SOCKET: closed,
  ECONNREFUSED:
    'Nothing is running at that address. Check that the API is started and that the address is right.',
  ENOTFOUND: 'No server has that address. Check it for typing mistakes.',
  EAI_AGAIN: 'The address could not be looked up. Check your connection.',
  ETIMEDOUT: unanswered,
  UND_ERR_CONNECT_TIMEOUT: unanswered,
};

/** Trying several addresses at once can wrap their errors in another. */
function connectionCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  if ('code' in error && typeof error.code === 'string') return error.code;
  return 'errors' in error && Array.isArray(error.errors)
    ? connectionCode(error.errors[0])
    : undefined;
}

/** Raw, bounded responses; HTTP error status codes are ordinary responses. */
export function createUndiciTransport(
  options: TransportOptions = {},
): HttpTransport & { close(): Promise<void> } {
  const maxResponseBytes = options.maxResponseBytes ?? 1_048_576;
  const maxJsonBytes = options.maxJsonBytes ?? 1_048_576;
  const maxPreviewBytes = options.maxPreviewBytes ?? 8_192;
  for (const [name, value] of Object.entries({
    maxResponseBytes,
    maxJsonBytes,
    maxPreviewBytes,
  })) {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Error(name + ' must be a non-negative safe integer.');
  }
  const agent = new Agent({ connect: { timeout: 10_000 } });
  return {
    async execute(prepared, signal) {
      const started = performance.now();
      try {
        const response = await request(prepared.url, {
          dispatcher: agent,
          method: prepared.method,
          headers: prepared.headers.flatMap((header) => [
            header.name,
            header.value,
          ]),
          ...(prepared.body === undefined ? {} : { body: prepared.body }),
          signal,
          // The runner owns the request deadline, including body consumption.
          headersTimeout: 0,
          bodyTimeout: 0,
          // No redirect or retry interceptor is installed on this agent.
        });
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of response.body) {
          const buffer = Buffer.from(chunk);
          bytes += buffer.length;
          if (bytes > maxResponseBytes) {
            response.body.destroy();
            throw executionError(
              'RESPONSE_TOO_LARGE',
              'Response exceeded the configured byte limit.',
              [],
              { maxResponseBytes },
            );
          }
          chunks.push(buffer);
        }
        const body = Buffer.concat(chunks);
        const headers = Object.entries(response.headers).flatMap(
          ([name, values]) =>
            values === undefined
              ? []
              : (Array.isArray(values) ? values : [values]).map((value) => ({
                  name,
                  value,
                })),
        );
        const contentType =
          headers
            .find((header) => header.name === 'content-type')
            ?.value.toLowerCase() ?? '';
        let parsed: JsonValue | undefined;
        let jsonParse:
          'parsed' | 'not-json' | 'invalid-json' | 'limit-exceeded' =
          'not-json';
        if (
          contentType.split(';')[0]!.trim() === 'application/json' ||
          /\+json(?:;|$)/.test(contentType)
        ) {
          if (body.length > maxJsonBytes) jsonParse = 'limit-exceeded';
          else {
            try {
              parsed = jsonValueSchema.parse(JSON.parse(body.toString('utf8')));
              jsonParse = 'parsed';
            } catch {
              jsonParse = 'invalid-json';
            }
          }
        }
        return {
          status: response.statusCode,
          headers,
          body: {
            encoding: 'base64',
            data: body.toString('base64'),
            byteLength: body.length,
            preview: body.subarray(0, maxPreviewBytes).toString('utf8'),
            previewTruncated: body.length > maxPreviewBytes,
            jsonParse,
          },
          ...(parsed === undefined ? {} : { json: parsed }),
          durationMs: performance.now() - started,
        };
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof Error && 'issue' in error) throw error;
        const code = connectionCode(error);
        throw executionError(
          'TRANSPORT_ERROR',
          (code === undefined ? undefined : connectionProblems[code]) ??
            (error instanceof Error && error.message !== ''
              ? error.message
              : 'The request could not be sent.'),
          [],
          code === undefined ? undefined : { code },
        );
      }
    },
    close: () => agent.destroy(),
  };
}
