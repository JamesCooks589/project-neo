import { z } from 'zod';
import {
  jsonValueSchema,
  requestDefinitionSchema,
  type ValidationIssue,
  type WorkflowGraph,
  type Workflow,
  workflowSchema,
} from '@project-neo/workflow-core';
import { ServiceError } from './errors';

/** A named set of non-secret values for environment references. */
export const environmentSchema = z.strictObject({
  id: requestDefinitionSchema.shape.id,
  revision: z.number().int().positive(),
  name: z.string().min(1),
  values: z.record(requestDefinitionSchema.shape.id, jsonValueSchema),
});
export type Environment = z.infer<typeof environmentSchema>;

export type DefinitionKind = 'request' | 'workflow' | 'environment';

export const definitionSchemas = {
  request: requestDefinitionSchema,
  workflow: workflowSchema,
  environment: environmentSchema,
} as const;

function schemaIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    code: 'SCHEMA_ERROR',
    message: issue.message,
    path: issue.path.map((part) =>
      typeof part === 'number' ? part : String(part),
    ),
  }));
}

/**
 * Structural parsing only. Saved workflows may be unfinished drafts, so graph
 * and reference checks happen when a workflow is validated or run.
 */
export function parseDefinition<K extends DefinitionKind>(
  kind: K,
  input: unknown,
  revision: number,
): z.infer<(typeof definitionSchemas)[K]> {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new ServiceError(
      'INVALID_DEFINITION',
      'A ' + kind + ' definition must be a JSON object.',
    );
  const parsed = definitionSchemas[kind].safeParse({ ...input, revision });
  if (!parsed.success)
    throw new ServiceError(
      'INVALID_DEFINITION',
      'The ' + kind + ' definition is not structurally valid.',
      schemaIssues(parsed.error),
    );
  return parsed.data as z.infer<(typeof definitionSchemas)[K]>;
}

/** Saved request IDs used anywhere in a workflow, including repeat bodies. */
export function referencedRequestIds(workflow: Workflow): Set<string> {
  const ids = new Set<string>();
  const visit = (graph: WorkflowGraph) => {
    for (const node of graph.nodes) {
      if (node.type === 'request') ids.add(node.requestRef.id);
      if (node.type === 'repeat') visit(node.body);
    }
  };
  visit(workflow);
  return ids;
}
