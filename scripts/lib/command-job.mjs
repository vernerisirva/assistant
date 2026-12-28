/**
 * A job in the live scheduler that runs one command, without a model, and announces what it prints to the user: the
 * contract watch, the stock monitor and the monthly clean-up. Each of them says what its job is, as `{ name, description,
 * argv, cwd, schedule: { expr, tz }, timeoutSeconds, delivery: { channel, to, accountId } }`. This sets it up and proves it.
 * With `delivery: null` nobody gets what it prints, as with a check that isn't allowed to write to the user yet.
 */
import { changedJobs, publicCronJob } from "./live-cron.mjs";

/** `openclaw cron add|edit` arguments. Delivery is not best-effort: a failed delivery fails the run, so the next run sees it. */
export function commandJobArgs(job, { edit = false } = {}) {
  const { delivery } = job;
  return [
    "--name",
    job.name,
    "--description",
    job.description,
    "--cron",
    job.schedule.expr,
    "--tz",
    job.schedule.tz,
    "--exact",
    "--timeout-seconds",
    String(job.timeoutSeconds),
    ...(delivery ? ["--announce", "--channel", delivery.channel, "--to", delivery.to, "--account", delivery.accountId] : ["--no-deliver"]),
    ...(edit && delivery ? ["--no-best-effort-deliver"] : []),
    ...(edit ? ["--enable"] : []),
    "--command-argv",
    JSON.stringify(job.argv),
    "--command-cwd",
    job.cwd,
  ];
}

/** How a live job differs from the one this repo installs; an empty list means it matches. */
export function commandJobMismatches(live, job) {
  const mismatches = [];
  if (!live.enabled) mismatches.push("enabled");
  if (live.payload?.kind !== "command") mismatches.push("payload.kind");
  if (JSON.stringify(live.payload?.argv ?? null) !== JSON.stringify(job.argv)) mismatches.push("payload.argv");
  if (live.payload?.cwd !== job.cwd) mismatches.push("payload.cwd");
  if (live.payload?.timeoutSeconds !== job.timeoutSeconds) mismatches.push("payload.timeoutSeconds");
  if (live.schedule?.kind !== "cron" || live.schedule.expr !== job.schedule.expr || live.schedule.timezone !== job.schedule.tz) mismatches.push("schedule");
  if (!job.delivery) return live.delivery?.mode === "none" ? mismatches : [...mismatches, "delivery"];
  if (live.delivery?.mode !== "announce" || live.delivery.channel !== job.delivery.channel || live.delivery.to !== job.delivery.to || live.delivery.accountId !== job.delivery.accountId) mismatches.push("delivery");
  if (live.delivery?.bestEffort) mismatches.push("delivery.bestEffort");
  return mismatches;
}

/** Add, update or leave the job; more than one job with its name is refused, never guessed at. */
export function planCommandJobInstall(existingJobs, job) {
  const matches = existingJobs.filter((candidate) => candidate.name === job.name);
  if (matches.length > 1) return { action: "refuse", problem: `${matches.length} live jobs are named ${job.name}; remove the extra ones first.` };
  if (matches.length === 0) return { action: "add", args: commandJobArgs(job) };
  const [live] = matches;
  const mismatches = commandJobMismatches(live, job);
  return mismatches.length === 0 ? { action: "unchanged", jobId: live.id } : { action: "edit", jobId: live.id, mismatches, args: commandJobArgs(job, { edit: true }) };
}

/**
 * Adds or updates the one job, then reads the scheduler back and proves that
 * the job matches and that no other job changed.
 */
export async function installCommandJob(cron, job, { dryRun = false } = {}) {
  const before = await cron.list();
  const plan = planCommandJobInstall(before, job);
  const preview = {
    action: plan.action,
    job: { name: job.name, schedule: job.schedule, argv: job.argv, cwd: job.cwd, timeoutSeconds: job.timeoutSeconds, delivery: job.delivery && { channel: job.delivery.channel, to: "<the allowlisted Telegram user>", bestEffort: false } },
    mismatches: plan.mismatches ?? [],
  };
  if (plan.action === "refuse") return { ok: false, ...preview, problem: plan.problem };
  if (dryRun || plan.action === "unchanged") return { ok: true, dryRun, ...preview };
  if (plan.action === "add") await cron.add(plan.args);
  else await cron.edit(plan.jobId, plan.args);
  let after = await cron.list();
  let live = after.filter((candidate) => candidate.name === job.name);
  // `cron add` has no --no-best-effort-deliver; its default is a delivery that fails the run. Should a new job
  // come back best-effort anyway, the edit that does take the flag corrects it, and the result is read again.
  if (plan.action === "add" && job.delivery && live.length === 1 && live[0].delivery?.bestEffort) {
    await cron.edit(live[0].id, ["--no-best-effort-deliver"]);
    after = await cron.list();
    live = after.filter((candidate) => candidate.name === job.name);
  }
  const installed = live.length === 1 ? live[0] : null;
  const mismatches = installed ? commandJobMismatches(installed, job) : ["missing"];
  const unrelated = changedJobs(before, after, { exceptIds: installed ? [installed.id] : [] });
  return {
    ok: Boolean(installed) && mismatches.length === 0 && unrelated.length === 0,
    action: plan.action,
    job: installed ? publicCronJob(installed, { redact: cron.redact }) : null,
    mismatches,
    unrelatedJobsChanged: unrelated,
  };
}
