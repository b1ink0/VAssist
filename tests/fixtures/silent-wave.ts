export function silence() {
  const data = new ArrayBuffer(8044);
  const view = new DataView(data);
  for (const [offset, tag] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ] as const)
    new Uint8Array(data, offset, tag.length).set(new TextEncoder().encode(tag));
  for (const [offset, value] of [
    [4, 8036],
    [16, 16],
    [24, 8000],
    [28, 16000],
    [40, 8000],
  ] as const)
    view.setUint32(offset, value, true);
  for (const [offset, value] of [
    [20, 1],
    [22, 1],
    [32, 2],
    [34, 16],
  ] as const)
    view.setUint16(offset, value, true);
  return new Blob([data], { type: "audio/wav" });
}
