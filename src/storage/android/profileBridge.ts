import { Requests } from "./Requests";
import { encode, decode } from "../sqlite/codec";
import { CONFIG_VALIDATORS } from "../profile/validators";
import {
  isProfileKey,
  type ProfileBridge,
  type ProfileReply,
  type ProfileCommand,
} from "../profile/settings";

export interface ProfilePort {
  addEventListener(
    type: "message",
    callback: (event: MessageEvent<string>) => void,
  ): void;
  postMessage(data: string): void;
}
declare global {
  interface Window {
    VAssistProfile?: ProfilePort;
  }
}

function request(command: ProfileCommand) {
  switch (command.op) {
    case "write": {
      const { key, value, previous } = command;
      if (value !== undefined && !CONFIG_VALIDATORS[key]?.(value))
        throw Error("Invalid " + key + " settings");
      return {
        ...command,
        value: value === undefined ? undefined : encode(value),
        previous: previous === undefined ? undefined : encode(previous),
      };
    }
    default:
      return command;
  }
}
function unpack(result: ProfileReply): ProfileReply {
  if (typeof result === "string") return result;
  const snapshot = result;
  if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0)
    throw Error("Invalid profile revision");
  for (const [key, value] of Object.entries(snapshot.values)) {
    if (!isProfileKey(key) || typeof value !== "string")
      throw Error("Invalid profile response");
    snapshot.values[key] = decode(JSON.parse(value));
  }
  return result;
}

export function androidProfileBridge(
  port: ProfilePort | undefined,
): ProfileBridge {
  if (!port)
    return async () => {
      throw Error("Android profile bridge unavailable");
    };
  const requests = new Requests<ProfileReply>(15000, "profile");
  port.addEventListener("message", (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    requests.settle(data?.id, () => {
      if (data.error === "conflict")
        throw Error(
          "Settings changed in another window. Reopen before saving.",
        );
      if (data.error) throw Error("Android profile storage unavailable");
      return unpack(data.result);
    });
  });
  return (command) =>
    requests.send((id) =>
      port.postMessage(JSON.stringify({ id, ...request(command) })),
    );
}
