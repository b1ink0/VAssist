import {
  getSettingsGlassTheme,
  SettingsThemeContext,
} from "../settings/SettingsThemeContext";
import { useUIConfig } from "../../hooks/config/useConfigUI";
import { isAndroid, isDesktop } from "../../utils/PlatformUtils";
import { useRef } from "react";
import { Menu } from "@base-ui/react/menu";
import { Button } from "../ui";
import { Icon } from "../icons";
import { cn } from "../../utils/cn";

export default function ChatHistoryActions({
  chatId,
  title,
  details,
  sourceUrl,
  portalContainer,
  isLightBackground,
  onRename,
  onDelete,
}: {
  chatId: string;
  title: string;
  details: string;
  sourceUrl?: string | undefined;
  portalContainer: HTMLElement | ShadowRoot | null | undefined;
  isLightBackground: boolean;
  onRename: () => void;
  onDelete: () => void;
}) {
  const actionSelected = useRef(false);
  const selectAction = (action: () => void) => {
    actionSelected.current = true;
    action();
  };
  const { desktopMode } = useUIConfig();
  const theme = getSettingsGlassTheme(
    isLightBackground,
    isDesktop && desktopMode.mode === "floating-app",
  );
  const menu = (
    <Menu.Root
      onOpenChange={(open) => {
        if (open) actionSelected.current = false;
      }}
    >
      <Menu.Trigger
        render={<Button variant="ghost" size="icon" />}
        aria-label={`Options for ${title}`}
        data-testid={`chat-history-options-${chatId}`}
        className="h-8 w-8 shrink-0"
      >
        <Icon name="more-horizontal" size={18} />
      </Menu.Trigger>
      <Menu.Portal container={portalContainer}>
        <Menu.Positioner
          side="bottom"
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-[10040]"
        >
          <Menu.Popup
            finalFocus={() => !actionSelected.current}
            data-electron-interactive="true"
            className={cn(
              "composer-menu settings-glass w-52 max-w-[calc(100vw-24px)] rounded-xl border p-1 shadow-xl outline-none",
              "settings-" + theme,
              isAndroid && "settings-android",
            )}
          >
            <div className="px-3 py-2 text-xs vassist-text-muted">
              <div>{details}</div>
              {sourceUrl && <div className="mt-1 truncate">{sourceUrl}</div>}
            </div>
            <Menu.Item
              onClick={() => selectAction(onRename)}
              data-testid={`chat-history-edit-${chatId}`}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-current/10"
            >
              <Icon name="pencil" size={16} /> Rename
            </Menu.Item>
            <Menu.Item
              onClick={() => selectAction(onDelete)}
              data-testid={`chat-history-delete-${chatId}`}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-current/10"
            >
              <Icon name="delete" size={16} /> Delete
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
  return (
    <SettingsThemeContext.Provider value={theme}>
      {menu}
    </SettingsThemeContext.Provider>
  );
}
