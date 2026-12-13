import { expect, test } from "bun:test";
import {
  deserializeBlobFieldMap,
  deserializeBlobFields,
  serializeBlobFieldMap,
  serializeBlobFields,
} from "../../extension/shared/storageBlobs";

test("extension file and catalog messages round-trip every binary field through JSON", async () => {
  const fields = [
    "data",
    "audioData",
    "motionData",
    "cameraData",
    "poseData",
    "stageData",
    "modelData",
    "imageData",
  ];
  const item = Object.fromEntries(
    fields.map((key, i) => [
      key,
      new Blob([new Uint8Array([0, i, 255])], { type: "application/test" }),
    ]),
  );
  const single = deserializeBlobFields(
    JSON.parse(JSON.stringify(await serializeBlobFields(item))),
  );
  const batch = deserializeBlobFieldMap(
    JSON.parse(
      JSON.stringify(
        await serializeBlobFieldMap({ a: item, b: { cameraData: null } }),
      ),
    ),
  ) as Record<string, unknown>;
  expect(batch.b).toEqual({ cameraData: null });
  for (const result of [single, batch.a]) {
    expect(Object.keys(result)).toEqual(fields);
    for (const [i, key] of fields.entries()) {
      expect(result[key].type).toBe("application/test");
      expect(
        Array.from(new Uint8Array(await result[key].arrayBuffer())),
      ).toEqual([0, i, 255]);
    }
  }
});
