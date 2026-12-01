import { escapeKeys, unescapeKeys } from "@opengroow/agent-templates/key-codec";

// A Technical Recipe crosses Convex (stored, passed to a function, returned by a query, scheduled) in its wire form:
// its keys escaped, because Convex refuses a field name starting with `$` or `_` and a Technical Recipe holds markers
// such as `$generate` (ADR-094). The wire form of a recipe with no such key is the recipe itself. OpenGroow never reads
// inside a Technical Recipe, so only the code that hands it to someone who does (the production MCP, the Agent, an
// editor) decodes it, and only the code that receives it from outside (a package, an Agent, an editor) encodes it.

type TechnicalRecipe = Record<string, unknown>;

/** Where a Technical Recipe enters Convex: a Template package, an Agent's proposal, an editor. Apply exactly once. */
export const toWireRecipe = (recipe: TechnicalRecipe): TechnicalRecipe => escapeKeys(recipe) as TechnicalRecipe;

/** Where a stored Technical Recipe is read as the recipe it is: sent to the production MCP, shown, compared. */
export const fromWireRecipe = (recipe: TechnicalRecipe): TechnicalRecipe => unescapeKeys(recipe) as TechnicalRecipe;
