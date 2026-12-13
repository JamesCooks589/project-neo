import type { AgentActivity } from '@project-neo/mcp-server';

const done: Record<string, string> = {
  get_flow_format: 'Read how to write workflows',
  list_projects: 'Listed the projects',
  get_project: 'Looked at',
  get_flow: 'Read',
  check_flow: 'Checked',
  save_flow: 'Saved',
  run_flow: 'Ran',
  list_runs: 'Listed runs',
  get_run: 'Read run',
};
const failed: Record<string, string> = {
  get_project: 'Could not look at',
  get_flow: 'Could not read',
  check_flow: 'Found issues in',
  save_flow: 'Could not save',
  run_flow: 'Could not run',
  get_run: 'Could not read run',
};

/** One line of the activity list, such as "Saved Create an order". */
export function describeActivity(activity: AgentActivity): string {
  const { tool, subject, ok } = activity;
  const verb = (ok ? done[tool] : failed[tool]) ?? tool + (ok ? '' : ' failed');
  return subject === undefined ? verb : verb + ' ' + subject;
}
