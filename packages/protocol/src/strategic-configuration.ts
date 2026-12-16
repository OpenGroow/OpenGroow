// The strategic configuration of a Project's Marketing Loop (ADR-108, PRD strategic-cycles §1): the cycle
// duration, the Observation period and the Production targets per cycle. One pure validator, shared by the
// Convex mutation that stores it and the dashboard form that edits it.

export const CYCLE_DURATIONS = [7, 14, 30] as const;
export const OBSERVATION_PERIODS = [7, 14, 30] as const;
export const DEFAULT_CYCLE_DURATION_DAYS = 7;
export const DEFAULT_OBSERVATION_DAYS = 30;
/** The sum of the quantities of all targets; it also bounds one atomic write of a Content Plan. */
export const MAX_PLANNED_QUANTITY = 100;

export const COMPARABILITY_WARNING =
  "Cycles run with a different cycle duration or Observation period are not directly comparable with earlier ones.";
export const PRODUCTION_FREQUENCY_WARNING =
  "Production targets are per cycle: with a new cycle duration, the same targets are produced more or less often.";

export type ProductionTarget = { contentType: string; quantity: number; publishTargets: string[] };
export type StrategicConfiguration = { cycleDurationDays: number; observationDays: number; productionTargets: ProductionTarget[] };

/**
 * What the Project offers: the `publish.kind` (the Content Type) of the producible Mission types of its active Agents,
 * and its Publish target keys. `unavailable`: the formats whose Mission types cannot be produced, with why (issue #356).
 */
export type PlanningOptions = {
  formats: readonly string[];
  publishTargets: readonly string[];
  /** Targets that can publish each format, based on the Publisher capability data: a subset of `publishTargets`. */
  publishTargetsByFormat: Readonly<Record<string, readonly string[]>>;
  unavailable?: readonly { format: string; reasons: readonly string[] }[];
};

/** Why a format that is not offered is not, when one of the Project's Mission types declares it. */
function unavailableReason(options: PlanningOptions, format: string): string | undefined {
  return options.unavailable?.find((entry) => entry.format === format)?.reasons.join(" ");
}

const isRecord = (raw: unknown): raw is Record<string, unknown> => !!raw && typeof raw === "object" && !Array.isArray(raw);

export function isCycleDuration(value: unknown): value is number {
  return (CYCLE_DURATIONS as readonly unknown[]).includes(value);
}

export function isObservationPeriod(value: unknown): value is number {
  return (OBSERVATION_PERIODS as readonly unknown[]).includes(value);
}

/** The configuration a Project reads: the saved one, or the defaults when none was saved. */
export function strategicConfigurationOf(saved: StrategicConfiguration | undefined): StrategicConfiguration {
  return saved ?? { cycleDurationDays: DEFAULT_CYCLE_DURATION_DAYS, observationDays: DEFAULT_OBSERVATION_DAYS, productionTargets: [] };
}

/**
 * What saving `next` over `current` changes for the user: cycles become harder to compare when the duration or the
 * Observation period changes, and the production frequency changes with the duration (targets are per cycle).
 */
export function configurationChangeWarnings(current: StrategicConfiguration, next: StrategicConfiguration): string[] {
  const durationChanged = current.cycleDurationDays !== next.cycleDurationDays;
  const warnings: string[] = [];
  if (durationChanged || current.observationDays !== next.observationDays) warnings.push(COMPARABILITY_WARNING);
  if (durationChanged) warnings.push(PRODUCTION_FREQUENCY_WARNING);
  return warnings;
}

function readTarget(raw: unknown): ProductionTarget | undefined {
  if (!isRecord(raw) || typeof raw.contentType !== "string" || typeof raw.quantity !== "number" || !Array.isArray(raw.publishTargets)) return undefined;
  if (!raw.publishTargets.every((key) => typeof key === "string")) return undefined;
  return { contentType: raw.contentType, quantity: raw.quantity, publishTargets: [...new Set(raw.publishTargets as string[])] };
}

/** Validates a configuration to save; the errors are meant to be read by the user. */
export function validateStrategicConfiguration(
  raw: unknown,
  options: PlanningOptions,
): { ok: true; value: StrategicConfiguration } | { ok: false; errors: string[] } {
  if (!isRecord(raw)) return { ok: false, errors: ["The configuration must be an object."] };
  const errors: string[] = [];
  if (!isCycleDuration(raw.cycleDurationDays)) errors.push("The cycle duration must be 7, 14 or 30 days.");
  if (!isObservationPeriod(raw.observationDays)) errors.push("The Observation period must be 7, 14 or 30 days.");
  const targets: ProductionTarget[] = [];
  if (!Array.isArray(raw.productionTargets)) {
    errors.push("The production targets must be a list.");
  } else {
    const seen = new Set<string>();
    for (const entry of raw.productionTargets) {
      const target = readTarget(entry);
      if (!target) {
        errors.push("Each production target needs a format, a quantity and Publish targets.");
        continue;
      }
      if (!options.formats.includes(target.contentType)) {
        const why = unavailableReason(options, target.contentType);
        errors.push(why ? `The format "${target.contentType}" is unavailable. ${why}` : `Unknown format "${target.contentType}": no active Agent produces it.`);
      }
      if (seen.has(target.contentType)) errors.push(`The format "${target.contentType}" is listed twice.`);
      seen.add(target.contentType);
      if (!Number.isInteger(target.quantity) || target.quantity < 1) errors.push(`The quantity of "${target.contentType}" must be a whole number, at least 1.`);
      if (target.publishTargets.length === 0) errors.push(`Choose at least one Publish target for "${target.contentType}".`);
      for (const key of target.publishTargets) {
        if (!options.publishTargets.includes(key)) errors.push(`Unknown Publish target "${key}" for "${target.contentType}".`);
        else if (!options.publishTargetsByFormat[target.contentType]?.includes(key)) {
          errors.push(`Publish target "${key}" cannot publish "${target.contentType}".`);
        }
      }
      targets.push(target);
    }
    const total = targets.reduce((sum, target) => sum + (Number.isInteger(target.quantity) && target.quantity > 0 ? target.quantity : 0), 0);
    if (total > MAX_PLANNED_QUANTITY) errors.push(`The total quantity is ${total}; it may not exceed ${MAX_PLANNED_QUANTITY}.`);
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { cycleDurationDays: raw.cycleDurationDays as number, observationDays: raw.observationDays as number, productionTargets: targets } };
}

/**
 * The targets that can still be planned: their format is still produced by an active Agent and at
 * least one of their Publish targets still exists. What disappeared is reported, never stored back.
 */
export function usableTargets(
  targets: readonly ProductionTarget[],
  options: PlanningOptions,
): { usable: ProductionTarget[]; ignored: string[] } {
  const usable: ProductionTarget[] = [];
  const ignored: string[] = [];
  for (const target of targets) {
    if (!options.formats.includes(target.contentType)) {
      ignored.push(`${target.contentType}: ${unavailableReason(options, target.contentType) ?? "no active Agent produces this format any more"}`);
      continue;
    }
    const compatible = options.publishTargetsByFormat[target.contentType] ?? [];
    const kept = target.publishTargets.filter((key) => compatible.includes(key));
    const gone = target.publishTargets.filter((key) => !options.publishTargets.includes(key));
    const incompatible = target.publishTargets.filter((key) => options.publishTargets.includes(key) && !compatible.includes(key));
    if (gone.length > 0) ignored.push(`${target.contentType}: Publish target ${gone.join(", ")} no longer exists`);
    if (incompatible.length > 0) ignored.push(`${target.contentType}: Publish target ${incompatible.join(", ")} cannot publish this format any more`);
    if (kept.length > 0 && target.quantity > 0) usable.push({ ...target, publishTargets: kept });
  }
  return { usable, ignored };
}
