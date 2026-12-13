type StorageRecord = Record<string, unknown>;
const blobFieldDescriptors = [
  {
    field: "data",
    blobTypeField: "_blobType",
    defaultType: "application/octet-stream",
  },
  {
    field: "motionData",
    blobTypeField: "_motionBlobType",
    defaultType: "application/octet-stream",
  },
  {
    field: "poseData",
    blobTypeField: "_poseBlobType",
    defaultType: "application/octet-stream",
  },
  {
    field: "audioData",
    blobTypeField: "_audioBlobType",
    defaultType: "audio/mpeg",
  },
  {
    field: "cameraData",
    blobTypeField: "_cameraBlobType",
    defaultType: "application/octet-stream",
  },
  {
    field: "modelData",
    blobTypeField: "_modelBlobType",
    defaultType: "application/octet-stream",
  },
  {
    field: "imageData",
    blobTypeField: "_imageBlobType",
    defaultType: "application/octet-stream",
  },
  {
    field: "stageData",
    blobTypeField: "_stageBlobType",
    defaultType: "application/octet-stream",
  },
] as const;

const isStorageRecord = (value: unknown): value is StorageRecord => {
  return !!value && typeof value === "object" && !Array.isArray(value);
};

export const deserializeBlobFields = <T>(value: T): T => {
  if (!isStorageRecord(value)) {
    return value;
  }

  const mutableValue = value as StorageRecord;

  for (const descriptor of blobFieldDescriptors) {
    const binaryValue = mutableValue[descriptor.field];
    if (!Array.isArray(binaryValue)) {
      continue;
    }

    const blobType =
      (mutableValue[descriptor.blobTypeField] as string | undefined) ??
      descriptor.defaultType;
    mutableValue[descriptor.field] = new Blob([new Uint8Array(binaryValue)], {
      type: blobType,
    });
    delete mutableValue[descriptor.blobTypeField];
  }

  return value;
};

export const deserializeBlobFieldMap = (value: unknown): unknown => {
  if (!isStorageRecord(value)) {
    return value;
  }

  for (const entryValue of Object.values(value)) {
    if (isStorageRecord(entryValue)) {
      deserializeBlobFields(entryValue);
    }
  }

  return value;
};

export const serializeBlobFields = async (value: unknown): Promise<unknown> => {
  if (!isStorageRecord(value)) {
    return value;
  }

  const serializedValue: StorageRecord = { ...value };

  for (const descriptor of blobFieldDescriptors) {
    const binaryValue = serializedValue[descriptor.field];
    if (!(binaryValue instanceof Blob)) {
      continue;
    }

    const buffer = await binaryValue.arrayBuffer();
    serializedValue[descriptor.field] = Array.from(new Uint8Array(buffer));
    serializedValue[descriptor.blobTypeField] =
      binaryValue.type || descriptor.defaultType;
  }

  return serializedValue;
};

export async function serializeBlobFieldMap(files: StorageRecord) {
  const result: StorageRecord = Object.create(null);
  for (const [id, value] of Object.entries(files))
    result[id] = await serializeBlobFields(value);
  return result;
}
