/** Choose installed-host services once. Independent clients can inject their own bindings. */
import { isAndroid } from "../utils/PlatformUtils";
import { androidProfileBridge } from "./android/profileBridge";
import { androidCatalogBridge } from "./android/catalogBridge";
import { SqliteStorageAdapter } from "./adapters/SqliteStorageAdapter";
import type { StorageBindings } from "./StorageManager";

export function hostStorage(host: Window) {
  const catalog = isAndroid
    ? androidCatalogBridge(host.VAssistCatalog)
    : host.electron?.profileCatalog;
  const profile = isAndroid
    ? androidProfileBridge(host.VAssistProfile)
    : host.electron?.profileSettings;
  const bindings: StorageBindings = {};
  if (profile) bindings.profile = profile;
  const adapter = catalog ? new SqliteStorageAdapter(catalog) : undefined;
  if (adapter) {
    bindings.ownsAttachments = true;
    bindings.incrementalChat = true;
    bindings.files = adapter.files;
    bindings.history = adapter.chats.history.bind(adapter.chats);
  }
  return { adapter, bindings };
}
