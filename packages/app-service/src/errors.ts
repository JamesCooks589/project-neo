import type { JsonValue, ValidationIssue } from '@project-neo/workflow-core';

export type ServiceErrorCode =
  | 'NOT_FOUND'
  | 'ALREADY_EXISTS'
  | 'REVISION_CONFLICT'
  | 'INVALID_DEFINITION'
  | 'IN_USE'
  | 'NOT_RUNNABLE'
  | 'SERVICE_CLOSED';

/**
 * Every expected failure from the service. Callers such as the desktop UI or an
 * MCP adapter can branch on code and show issues without parsing messages.
 */
export class ServiceError extends Error {
  constructor(
    readonly code: ServiceErrorCode,
    message: string,
    readonly issues: ValidationIssue[] = [],
    readonly details: Record<string, JsonValue> = {},
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}
