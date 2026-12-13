import type { ConfigNamespace } from "../StorageManager";
import {
  isProfileKey,
  profileKeys,
  ProfileClient,
  type ProfileBridge,
} from "./settings";

export function bindProfileSettings(
  other: ConfigNamespace,
  bridge: ProfileBridge,
): ConfigNamespace {
  const client = new ProfileClient(bridge);
  return {
    async loadMultiple(keys) {
      if (!keys.some(isProfileKey)) return other.loadMultiple(keys);
      const values = await client.read();
      const rest = keys.filter((key) => !isProfileKey(key));
      const result = rest.length ? await other.loadMultiple(rest) : {};
      for (const key of keys) if (isProfileKey(key)) result[key] = values[key];
      return result;
    },
    async load(key, fallback = null) {
      if (isProfileKey(key)) {
        const values = await client.read();
        return values[key] === undefined ? fallback : values[key];
      }
      return other.load(key, fallback);
    },
    async exists(key) {
      if (isProfileKey(key)) {
        const values = await client.read();
        return Object.hasOwn(values, key);
      }
      return other.exists(key);
    },
    async save(key, value) {
      if (isProfileKey(key)) {
        if (value === undefined) throw Error("Missing profile value");
        return client.write(key, value);
      }
      return other.save(key, value);
    },
    async remove(key) {
      if (isProfileKey(key)) return client.write(key);
      return other.remove(key);
    },
    async getAll() {
      const values = await client.read();
      const result = await other.getAll();
      for (const key of profileKeys) delete result[key];
      return Object.assign(result, values);
    },
    async clear() {
      await client.write();
      return other.clear();
    },
  };
}
