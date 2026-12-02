/**
 * Mission type `kind`, `production` and Bundled Recipes of a schemaVersion 2
 * and 3 Template (ADR-091, ADR-092). Two pure halves, both without I/O so they run in Convex and in
 * the hub CI:
 * - `missionTypeContractProblem` checks the manifest declaration (kind,
 *   `production`, and the `recipes` list of a creative type);
 * - `readBundledRecipes` reads the declared files out of the package.
 */
import { parseDocument } from "yaml";
import { GENERIC_PRODUCTION_SCHEMA_VERSION } from "./schema-version";
import { productionDeclarationProblem, productionVersionProblem } from "./production-contract";
import { technicalRecipeKeyProblem } from "./technical-recipe-keys";
import type { BundledRecipe } from "./types";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const RECIPES_DIR = "recipes/";
const RECIPE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RECIPE_FILE_KEYS = ["name", "description", "prompt", "technicalRecipe", "schemaVersion", "instructions", "constraints"];
/** First profile schema version with `production`, a Technical Recipe per recipe and no Default Recipe (ADR-092). */
const PRODUCTION_SCHEMA_VERSION = 3;

/** A `.yml` file inside the package's `recipes/` folder, with no way out of it. */
function isSafeRecipePath(path: unknown): path is string {
  if (typeof path !== "string" || !path.startsWith(RECIPES_DIR) || !path.endsWith(".yml")) return false;
  if (path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/**
 * Why the Mission types of a manifest break the kind and recipes contract, or
 * `undefined`. From schemaVersion 2 every Mission type declares `kind` and a
 * creative one declares its Bundled Recipes; before it, neither key exists.
 */
export function missionTypeContractProblem(
  missionTypes: readonly Record<string, unknown>[],
  schemaVersion: number,
  recipeProvider?: unknown,
): string | undefined {
  const providerProblem = recipeProviderProblem(missionTypes, schemaVersion, recipeProvider);
  if (providerProblem) return providerProblem;
  const provided = recipeProvider === true;
  for (const missionType of missionTypes) {
    const at = `missionTypes[${JSON.stringify(missionType.type)}]`;
    if (schemaVersion < 2) {
      const key = missionType.kind !== undefined ? "kind" : missionType.recipes !== undefined ? "recipes" : undefined;
      if (key) return `${at}.${key} needs schemaVersion 2: set "schemaVersion: 2" in the profile`;
      if (missionType.production !== undefined) return productionVersionProblem(at);
      continue;
    }
    if (missionType.production !== undefined && schemaVersion < PRODUCTION_SCHEMA_VERSION) return productionVersionProblem(at);
    const { kind, recipes } = missionType;
    const scheduleRecipe = isRecord(missionType.defaultSchedule) ? missionType.defaultSchedule.recipe : undefined;
    if (scheduleRecipe !== undefined && kind !== "creative") {
      return `${at}.defaultSchedule.recipe is only for a creative Mission type: ${kind === "operational" ? "this one is operational" : "declare kind: creative"}`;
    }
    if (kind === undefined) return `${at}.kind is required from schemaVersion 2: declare "creative" or "operational"`;
    if (kind !== "creative" && kind !== "operational") {
      return `${at}.kind ${JSON.stringify(kind)} is not valid: declare "creative" or "operational"`;
    }
    if (kind === "operational") {
      if (missionType.production !== undefined) {
        return `${at} is operational: it cannot declare production, only a creative Mission type is produced by OpenGroow`;
      }
      if (recipes !== undefined) {
        return `${at} is operational: it cannot declare recipes, only a creative Mission type has Bundled Recipes`;
      }
      continue;
    }
    const productionProblem = productionDeclarationProblem(missionType.production, at, schemaVersion);
    if (productionProblem) return productionProblem;
    // A Recipe Provider's production Mission type takes its recipes from the MCP (ADR-093): no Bundled Recipe needed.
    const providedHere = provided && missionType.production !== undefined && recipes === undefined;
    const problem = providedHere ? undefined : recipesProblem(recipes, at, schemaVersion);
    if (problem) return problem;
    const scheduleProblem = defaultScheduleRecipeProblem(missionType.defaultSchedule, recipes, at, schemaVersion);
    if (scheduleProblem) return scheduleProblem;
  }
  return undefined;
}

/** A default Schedule of a creative Mission type names one of its recipes by id (from version 3 it must, ADR-092). */
function defaultScheduleRecipeProblem(schedule: unknown, recipes: unknown, at: string, schemaVersion: number): string | undefined {
  if (!isRecord(schedule)) return undefined;
  const where = `${at}.defaultSchedule.recipe`;
  const ids = Array.isArray(recipes) ? recipes.flatMap((r) => (isRecord(r) && typeof r.id === "string" ? [r.id] : [])) : [];
  if (schedule.recipe === undefined) {
    return schemaVersion >= PRODUCTION_SCHEMA_VERSION ? `${where} is required: a creative Mission type's default Schedule names one of its recipes (${ids.join(", ")})` : undefined;
  }
  return ids.includes(schedule.recipe as string) ? undefined : `${where} ${JSON.stringify(schedule.recipe)} is not a recipe of this Mission type (declared: ${ids.join(", ")})`;
}

/** The only production Mission type of a Recipe Provider Template (ADR-093). */
const PROVIDER_MISSION_TYPE = "produce_video";

/**
 * `recipeProvider: true` (ADR-093) says the server named by `production`
 * exposes `list_recipes`. From schemaVersion 3 only; the Template then declares
 * one production Mission type, `produce_video`, whose only input is the
 * Mission Brief (no payload field).
 */
function recipeProviderProblem(
  missionTypes: readonly Record<string, unknown>[],
  schemaVersion: number,
  recipeProvider: unknown,
): string | undefined {
  if (recipeProvider === undefined) return undefined;
  if (recipeProvider !== true) return `recipeProvider must be true (omit it for a Template that is not a Recipe Provider)`;
  if (schemaVersion < PRODUCTION_SCHEMA_VERSION) return `recipeProvider needs schemaVersion 3: set "schemaVersion: 3" in the profile`;
  const produced = missionTypes.filter((missionType) => missionType.production !== undefined);
  if (produced.length === 0) {
    return `recipeProvider needs a creative Mission type that declares production ({ server, produceTool }): the server it names exposes list_recipes`;
  }
  if (produced.length > 1) {
    return `recipeProvider allows one production Mission type (${JSON.stringify(PROVIDER_MISSION_TYPE)}), found ${produced.length}: ${produced.map((m) => JSON.stringify(m.type)).join(", ")}`;
  }
  const [only] = produced;
  const at = `missionTypes[${JSON.stringify(only!.type)}]`;
  if (only!.type !== PROVIDER_MISSION_TYPE) return `${at}: the production Mission type of a Recipe Provider Template is named ${JSON.stringify(PROVIDER_MISSION_TYPE)}`;
  if (only!.fields !== undefined) {
    return `${at}.fields is not accepted on a Recipe Provider Template: the Mission Brief is the only input, the recipe fixes the structure`;
  }
  return undefined;
}

function recipesProblem(recipes: unknown, at: string, schemaVersion: number): string | undefined {
  const versionThree = schemaVersion >= PRODUCTION_SCHEMA_VERSION;
  if (!Array.isArray(recipes) || recipes.length === 0) {
    return versionThree
      ? `${at} is creative: declare recipes, a list of complete Bundled Recipes ({ id, path }), or declare recipeProvider: true on a Template whose production server lists its recipes`
      : `${at} is creative: declare recipes, a list of Bundled Recipes ({ id, path }) with exactly one \`default: true\``;
  }
  const seen = new Set<string>();
  let defaults = 0;
  for (const [index, recipe] of recipes.entries()) {
    if (!isRecord(recipe) || typeof recipe.id !== "string" || !RECIPE_ID.test(recipe.id)) {
      return `${at}.recipes[${index}].id must be a lowercase id (letters, digits, ".", "_" or "-", up to 64 characters)`;
    }
    const where = `${at}.recipes[${JSON.stringify(recipe.id)}]`;
    if (seen.has(recipe.id)) return `${at}.recipes has a duplicate recipe id ${JSON.stringify(recipe.id)}`;
    seen.add(recipe.id);
    if (!isSafeRecipePath(recipe.path)) {
      return `${where}.path must be a safe relative path to a .yml file inside the recipes/ folder (for example recipes/<mission type>/${recipe.id}.yml)`;
    }
    if (versionThree && recipe.default !== undefined) {
      return `${where}.default is not accepted from schemaVersion 3: there is no Default Recipe, a Schedule names its recipe by id`;
    }
    if (recipe.default !== undefined && typeof recipe.default !== "boolean") {
      return `${where}.default must be true or false`;
    }
    if (recipe.default === true) defaults += 1;
  }
  if (!versionThree && defaults !== 1) {
    return `${at}.recipes must declare exactly one \`default: true\` (the Default Recipe), found ${defaults}`;
  }
  return undefined;
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

type RecipeFileRules = { schemaVersion: number; production: boolean };

function readRecipeFile(
  path: string,
  source: string,
  at: string,
  rules: RecipeFileRules,
): Read<Omit<BundledRecipe, "missionType" | "id" | "default">> {
  const doc = parseDocument(source, { uniqueKeys: true });
  const error = doc.errors[0];
  if (error) return fail(`${at}: ${path} is not valid YAML: ${error.message}`);
  const data: unknown = doc.toJS();
  if (!isRecord(data)) return fail(`${at}: ${path} must be a mapping with name, description, instructions and constraints`);
  const unknown = Object.keys(data).find((key) => !RECIPE_FILE_KEYS.includes(key));
  if (unknown !== undefined) {
    return fail(`${at}: ${path} has an unknown key "${unknown}" — expected ${RECIPE_FILE_KEYS.join(", ")}`);
  }
  for (const key of ["name", "description", "instructions"]) {
    const value = data[key];
    if (typeof value !== "string" || value.trim().length === 0) return fail(`${at}: ${path} is missing "${key}" (a non-empty string)`);
  }
  const versionThree = rules.schemaVersion >= PRODUCTION_SCHEMA_VERSION;
  if (versionThree && data.prompt !== undefined) {
    return fail(`${at}: ${path} "prompt" is not accepted from schemaVersion 3: a permanent prompt belongs in "technicalRecipe", guidance in "instructions"`);
  }
  if (!versionThree) {
    for (const key of ["technicalRecipe", "schemaVersion"]) {
      if (data[key] !== undefined) return fail(`${at}: ${path} "${key}" needs schemaVersion 3`);
    }
  }
  const { technicalRecipe, schemaVersion: recipeSchemaVersion } = data;
  if (versionThree && !rules.production) {
    for (const key of ["technicalRecipe", "schemaVersion"]) {
      if (data[key] !== undefined) {
        return fail(`${at}: ${path} "${key}" is only for a Mission type that declares production: this one keeps Creative Instructions only`);
      }
    }
  }
  if (rules.schemaVersion >= GENERIC_PRODUCTION_SCHEMA_VERSION && rules.production) {
    if (!isRecord(technicalRecipe)) {
      return fail(`${at}: ${path} is missing "technicalRecipe" (an object: the complete technical configuration, as the produce tool's input schema defines it)`);
    }
    if (recipeSchemaVersion !== undefined) {
      return fail(`${at}: ${path} "schemaVersion" is not accepted from schemaVersion 4: the tool's own schema versions the Technical Recipe, remove it`);
    }
  } else if (versionThree && rules.production) {
    if (!isRecord(technicalRecipe)) {
      return fail(`${at}: ${path} is missing "technicalRecipe" (an object: the complete technical configuration, as the production Recipe Schema defines it)`);
    }
    if (typeof recipeSchemaVersion === "number") {
      return fail(`${at}: ${path} "schemaVersion" is a number: the Recipe Schema version is an opaque string, quote it (schemaVersion: "${recipeSchemaVersion}")`);
    }
    if (typeof recipeSchemaVersion !== "string" || recipeSchemaVersion.trim() === "") {
      return fail(`${at}: ${path} is missing "schemaVersion" (a non-empty string: the Recipe Schema version "technicalRecipe" is written for, such as "2")`);
    }
  }
  // A key Convex cannot store (`$`/`_` first character, empty, non printable ASCII) is refused here, for versions 3 and 4
  // alike, so the validation command, the hub CLI and every install path say the same thing. For version 3 it only
  // refuses a recipe Convex could never have stored.
  const keyProblem = isRecord(technicalRecipe) ? technicalRecipeKeyProblem(technicalRecipe) : undefined;
  if (keyProblem) return fail(`${at}: ${path} ${keyProblem}`);
  if (data.prompt !== undefined && (typeof data.prompt !== "string" || data.prompt.trim().length === 0)) {
    return fail(`${at}: ${path} "prompt" must be a non-empty string when present`);
  }
  const { constraints } = data;
  if (!Array.isArray(constraints) || !constraints.every((c) => typeof c === "string" && c.trim().length > 0)) {
    return fail(`${at}: ${path} is missing "constraints" (a list of non-empty strings, possibly empty)`);
  }
  return {
    ok: true,
    value: {
      name: data.name as string,
      description: data.description as string,
      ...(typeof data.prompt === "string" ? { prompt: data.prompt } : {}),
      ...(isRecord(technicalRecipe) ? { technicalRecipe } : {}),
      ...(typeof recipeSchemaVersion === "string" ? { schemaVersion: recipeSchemaVersion } : {}),
      instructions: data.instructions as string,
      constraints: constraints as string[],
    },
  };
}

/**
 * Reads the recipe files the manifest declares, in manifest order. The
 * manifest is already validated: this only adds what needs the package.
 */
export function readBundledRecipes(
  missionTypes: ReadonlyArray<{
    type: string;
    production?: unknown;
    recipes?: ReadonlyArray<{ id: string; path: string; default?: boolean }>;
  }>,
  files: Readonly<Record<string, string>>,
  schemaVersion: number,
): Read<BundledRecipe[]> {
  const recipes: BundledRecipe[] = [];
  for (const missionType of missionTypes) {
    for (const declared of missionType.recipes ?? []) {
      const at = `missionTypes[${JSON.stringify(missionType.type)}].recipes[${JSON.stringify(declared.id)}]`;
      const source = files[declared.path];
      if (source === undefined) return fail(`${at}: the package has no ${declared.path}`);
      const file = readRecipeFile(declared.path, source, at, { schemaVersion, production: missionType.production !== undefined });
      if (!file.ok) return file;
      recipes.push({ missionType: missionType.type, id: declared.id, ...file.value });
    }
  }
  return { ok: true, value: recipes };
}
