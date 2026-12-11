/**
 * Why Run Now cannot start the Job right now, in the words the server refuses with; null when it can. A paused Job
 * can still be run once (it stays paused).
 */
export function runNowRefusal(job: { running: boolean }): string | null {
  return job.running ? "This job is already running." : null;
}
