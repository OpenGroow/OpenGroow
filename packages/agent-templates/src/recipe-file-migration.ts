import { isMap, isScalar, parseDocument } from "yaml";

/** One-time storage migration; the package reader still rejects the retired property. */
export function renameStoredRecipeParameters(source: string): string {
  const document = parseDocument(source, { uniqueKeys: true });
  if (document.errors.length || !isMap(document.contents)) return source;
  const pair = document.contents.items.find((item) => isScalar(item.key) && item.key.value === "technicalRecipe");
  if (!pair) return source;
  if (document.has("parameters")) throw new Error("Stored Recipe has both parameters and technicalRecipe; resolve the conflict before migration");
  if (isScalar(pair.key)) pair.key.value = "parameters";
  return document.toString();
}
