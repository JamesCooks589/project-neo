import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { type AgentToolsOptions, createAgentServer } from './tools';

export interface AgentServerOptions extends AgentToolsOptions {
  /** Use 0 for any free port. */
  port: number;
  /** Clients send it as a bearer token. */
  key: string;
  onProblem?(message: string): void;
}

export interface AgentServer {
  url: string;
  port: number;
  /** Stops listening and drops open connections. Runs already going continue. */
  close(): Promise<void>;
}

function digest(text: string) {
  return createHash('sha256').update(text).digest();
}

/** Compares digests, so neither timing nor length gives the key away. */
function hasKey(request: IncomingMessage, expected: Buffer) {
  const match = /^Bearer (.+)$/i.exec(request.headers.authorization ?? '');
  return match !== null && timingSafeEqual(digest(match[1]!), expected);
}

/**
 * Serves the agent tools over MCP's Streamable HTTP transport, on this
 * machine only. Other programs and web pages can reach a loopback port too,
 * so every request needs the key, and requests carrying another site's Host
 * or Origin are refused before that.
 */
export async function startAgentServer(
  options: AgentServerOptions,
): Promise<AgentServer> {
  const problem = (error: unknown) =>
    options.onProblem?.(error instanceof Error ? error.message : String(error));
  const handler = createMcpHandler(() => createAgentServer(options), {
    onerror: problem,
  });
  const handle = toNodeHandler(handler);
  const hostAllowed = localhostHostValidation();
  const originAllowed = localhostOriginValidation();
  const expected = digest(options.key);

  const http = createServer((request, response) => {
    if (!hostAllowed(request, response) || !originAllowed(request, response))
      return;
    const refuse = (status: number, message: string) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: message }));
    };
    if (request.url?.split('?')[0] !== '/mcp')
      return refuse(404, 'Project Neo serves MCP at /mcp.');
    if (!hasKey(request, expected))
      return refuse(
        401,
        'Missing or wrong key. Copy the connection details again from AI agents in Project Neo.',
      );
    // The adapter's types do not allow for exactOptionalPropertyTypes.
    const incoming = request as Parameters<typeof handle>[0];
    handle(incoming, response).catch((error: unknown) => {
      problem(error);
      if (response.headersSent) response.destroy();
      else refuse(500, 'The request failed.');
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port, '127.0.0.1', () => {
      http.off('error', reject);
      resolve();
    });
  });
  http.on('error', problem);
  const { port } = http.address() as AddressInfo;
  return {
    url: 'http://127.0.0.1:' + port + '/mcp',
    port,
    async close() {
      const closed = new Promise<void>((resolve) =>
        http.close(() => resolve()),
      );
      await handler.close();
      http.closeAllConnections();
      await closed;
    },
  };
}
