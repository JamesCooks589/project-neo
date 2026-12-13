import { describe, expect, test } from '@jest/globals';
import type { ValidationIssue } from '@project-neo/workflow-core';
import {
  groupIssues,
  issueField,
  issueNode,
  issueText,
} from '../src/shared/issues';
import { example } from './helpers';

const workflow = example().workflow;
const issue = (
  path: ValidationIssue['path'],
  extra: Partial<ValidationIssue> = {},
): ValidationIssue => ({ code: 'TEST', message: 'Test', path, ...extra });

const index = (id: string) =>
  workflow.nodes.findIndex((node) => node.id === id);

describe('issue text', () => {
  test('says what to do, using the names on the board', () => {
    const text = (code: string, message = 'Test') =>
      issueText(issue(['workflow', 'nodes', 0, 'x'], { code, message }));
    expect(text('MISSING_CONNECTION', 'Required port "false" is not…')).toBe(
      'Choose what comes next when false.',
    );
    expect(text('MISSING_CONNECTION', 'Required port "pass" is not…')).toBe(
      'Choose what comes next.',
    );
    expect(text('MISSING_INPUT', 'Required request input "jobId" has…')).toBe(
      'Give a value for jobId.',
    );
    // Others keep the engine's words, and where the problem is.
    expect(text('SOMETHING_ELSE')).toBe('Test (x)');
  });
});

describe('issue placement', () => {
  test('uses the issue’s node when it exists', () => {
    expect(issueNode(workflow, issue([], { nodeId: 'create_job' }))).toBe(
      'create_job',
    );
  });

  test('follows bundle paths into steps and repeat bodies', () => {
    const repeat = index('wait_for_job');
    expect(
      issueNode(
        workflow,
        issue(['workflow', 'nodes', index('passed'), 'outcome']),
      ),
    ).toBe('passed');
    expect(
      issueNode(
        workflow,
        issue(['workflow', 'nodes', repeat, 'body', 'nodes', 0, 'bindings']),
      ),
    ).toBe('poll_request');
    // A path that stops at the repeat belongs to the repeat.
    expect(
      issueNode(workflow, issue(['workflow', 'nodes', repeat, 'until'])),
    ).toBe('wait_for_job');
    // Paths without the workflow prefix are accepted too.
    expect(issueNode(workflow, issue(['nodes', index('passed')]))).toBe(
      'passed',
    );
  });

  test('puts connection issues on the step they leave', () => {
    const edge = workflow.edges.findIndex((item) => item.from === 'create_job');
    expect(issueNode(workflow, issue(['workflow', 'edges', edge, 'to']))).toBe(
      'create_job',
    );
    // A connection from a step that does not exist has no step.
    const dangling = {
      ...workflow,
      edges: [{ from: 'ghost', port: 'x', to: 'passed' }],
    };
    expect(
      issueNode(dangling, issue(['workflow', 'edges', 0])),
    ).toBeUndefined();
  });

  test('leaves workflow-level issues and unknown steps for the workflow', () => {
    const general = [
      issue(['workflow', 'limits']),
      issue(['workflow', 'nodes', 99]),
      issue(['workflow', 'edges']),
      issue([], { nodeId: 'ghost' }),
    ];
    for (const item of general)
      expect(issueNode(workflow, item)).toBeUndefined();

    const grouped = groupIssues(workflow, [
      ...general,
      issue([], { nodeId: 'passed' }),
      issue(['workflow', 'nodes', index('passed')]),
    ]);
    expect(grouped.general).toHaveLength(4);
    expect(grouped.byNode.get('passed')).toHaveLength(2);
  });
});

describe('issue fields', () => {
  test('names the field within the step or workflow', () => {
    expect(
      issueField(issue(['workflow', 'nodes', 2, 'until', 'args', 0, 'left'])),
    ).toBe('until.args.0.left');
    expect(
      issueField(
        issue(['workflow', 'nodes', 2, 'body', 'nodes', 0, 'bindings']),
      ),
    ).toBe('bindings');
    expect(issueField(issue(['workflow', 'edges', 1, 'to']))).toBe('to');
    expect(issueField(issue(['workflow', 'limits', 'maxRunDurationMs']))).toBe(
      'limits.maxRunDurationMs',
    );
    expect(issueField(issue(['workflow', 'nodes', 3]))).toBe('');
  });
});
