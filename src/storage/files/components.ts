/** Binary fields owned by the asset services. */
const roles = {
  general: ["data"],
  stage: ["stageData"],
  motion: ["motionData"],
  pose: ["poseData"],
  background: ["imageData"],
  voice: ["audioData"],
  image: ["data"],
  audio: ["data"],
  model: ["modelData"],
  emote: ["audioData", "motionData", "cameraData"],
} as const;

export type AssetKind = keyof typeof roles;
export type AssetRole = (typeof roles)[AssetKind][number];
export type AssetComponent = {
  role: AssetRole;
  hash: string;
  size: number;
  mime: string;
};
export type AssetEntry = {
  id: string;
  kind: string;
  fields: Record<string, unknown>;
  components: AssetComponent[];
};

export function splitAsset(category: string, value: Record<string, unknown>) {
  const fields = { ...value };
  const files = new Map<AssetRole, Blob>();
  const kind = category.split(":").pop() as AssetKind;
  if (!Object.prototype.hasOwnProperty.call(roles, kind))
    throw Error("Unsupported asset kind");
  for (const role of roles[kind]) {
    const blob = fields[role];
    if (kind === "general" && !(blob instanceof Blob)) continue;
    if (role === "cameraData" && blob == null) continue;
    if (role === "data" && typeof blob === "string") continue;
    delete fields[role];
    if (!(blob instanceof Blob) || !blob.size)
      throw Error("Missing asset component: " + role);
    files.set(role, blob);
  }
  delete fields.blobURL;
  if (
    kind !== "general" &&
    kind !== "image" &&
    kind !== "audio" &&
    (typeof fields.name !== "string" || !fields.name.trim())
  )
    throw Error("Missing asset name");
  // Reject binary or lossy metadata instead of silently storing an empty object.
  const metadata = JSON.stringify(fields, (_, item: unknown) => {
    if (item === undefined) return undefined;
    if (
      item === null ||
      typeof item === "boolean" ||
      typeof item === "string" ||
      (typeof item === "number" && Number.isFinite(item)) ||
      Array.isArray(item) ||
      (typeof item === "object" &&
        [Object.prototype, null].includes(Object.getPrototypeOf(item)))
    )
      return item;
    throw Error("Invalid asset metadata");
  });
  return { metadata, files };
}
