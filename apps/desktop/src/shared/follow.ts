import type { RunSummary, ServiceEvent } from '@project-neo/app-service';

/**
 * Lets only the newest of overlapping async loads apply its result, so a slow
 * response for an earlier selection cannot overwrite a later one.
 */
export function createLatest() {
  let newest = 0;
  return {
    /** Starts a load; the returned check is true until a newer one starts. */
    begin(): () => boolean {
      const ticket = ++newest;
      return () => ticket === newest;
    },
  };
}

export type FollowEffect =
  | { kind: 'show-live'; run: RunSummary }
  | { kind: 'load-record'; runId: string };

/**
 * Decides which run the screen follows. The followed run ID is kept outside
 * React state so a run that finishes before the next render is still
 * recognised as the one on screen.
 */
export function routeRunEvent(
  followedRunId: string | undefined,
  shown: { workflowId: string | undefined; environmentId: string | undefined },
  event: ServiceEvent,
): { followedRunId: string | undefined; effect?: FollowEffect } {
  if (
    event.type === 'run.started' &&
    event.run.workflowId === shown.workflowId &&
    event.run.environmentId === shown.environmentId
  )
    // Follow the newest run of the workflow and environment on screen.
    return {
      followedRunId: event.run.runId,
      effect: { kind: 'show-live', run: event.run },
    };
  if (event.type === 'run.finished' && event.run.runId === followedRunId)
    return {
      followedRunId,
      effect: { kind: 'load-record', runId: event.run.runId },
    };
  return { followedRunId };
}
