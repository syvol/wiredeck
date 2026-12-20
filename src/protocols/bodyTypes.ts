export const BODY_TYPES = [
  ["none", "none"],
  ["form-data", "form-data"],
  ["x-www-form-urlencoded", "x-www-form-urlencoded"],
  ["json", "JSON"],
  ["xml", "XML"],
  ["text", "Text"],
  ["binary", "Binary"],
  ["graphql", "GraphQL"],
  ["msgpack", "msgpack"],
] as const;

export type BodyType = typeof BODY_TYPES[number][0];

export function bodyType(value?: string): BodyType {
  const key = value?.toLowerCase();
  if (key === "form" || key === "urlencoded") return "x-www-form-urlencoded";
  if (key === "formdata") return "form-data";
  return BODY_TYPES.find(([type]) => type === key)?.[0] ?? "json";
}
