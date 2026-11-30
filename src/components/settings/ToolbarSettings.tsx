import { useEffect, useRef, useState, type DragEvent } from "react";
import { Icon } from "../icons";
import { Button, Input, Select, SettingsRow, ColorPicker } from "../ui";
import Toggle from "../common/Toggle";
import { ShortcutInput } from "../common/ShortcutsConfig";
import { isToolbarShortcutRegistered } from "../../services/desktop/DesktopToolbarHost";
import SettingsScrollArea from "./shared/SettingsScrollArea";
import { useConfigStore } from "../../stores/useConfigStore";
import {
  isWindows,
  isDesktop,
  isExtension,
  isDev,
} from "../../utils/PlatformUtils";
import { AIProviders, TranslationLanguages } from "../../config/aiConfig";
import { cn } from "../../utils/cn";
import {
  defaultToolbarSettings,
  toolbarDefaultColors,
  toolbarIcons,
  toolbarGroups,
  toolbarBuiltinIcons,
  toolbarShortcut,
  getToolbarOrder,
  type ToolbarContext,
  type ToolbarTool,
  type ToolbarIcon,
} from "../../config/toolbarConfig";

const limit = 12;
const icons = Object.entries(toolbarIcons) as [ToolbarIcon, string][];

function CustomOptionsEditor({
  tool,
  onChange,
}: {
  tool: ToolbarTool;
  onChange: (tool: ToolbarTool) => void;
}) {
  const options = tool.options || [];
  return (
    <SettingsRow
      className="settings-control-row settings-toolbar-editor-field"
      layout="stacked"
      label="Result options"
      description="Each option adds instructions to the tool's main instructions."
    >
      <div className="flex flex-col gap-2">
        {options.map((option, index) => (
          <div key={option.id} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Input
                aria-label={`Option ${index + 1} name`}
                placeholder="Option name"
                disableDebounce
                maxLength={40}
                value={option.label}
                onChange={(event) =>
                  onChange({
                    ...tool,
                    options: options.map((item) =>
                      item.id === option.id
                        ? { ...item, label: event.target.value }
                        : item,
                    ),
                  })
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove option ${index + 1}`}
                onClick={() =>
                  onChange({
                    ...tool,
                    options: options.filter((item) => item.id !== option.id),
                  })
                }
              >
                <Icon name="trash" />
              </Button>
            </div>
            <textarea
              className="glass-input w-full"
              aria-label={`Option ${index + 1} instructions`}
              placeholder="Additional instructions"
              maxLength={2000}
              value={option.instruction}
              onChange={(event) =>
                onChange({
                  ...tool,
                  options: options.map((item) =>
                    item.id === option.id
                      ? { ...item, instruction: event.target.value }
                      : item,
                  ),
                })
              }
            />
          </div>
        ))}
        <Button
          type="button"
          variant="ghost"
          disabled={options.length >= 12}
          onClick={() =>
            onChange({
              ...tool,
              options: [
                ...options,
                { id: crypto.randomUUID(), label: "", instruction: "" },
              ],
            })
          }
        >
          Add option
        </Button>
      </div>
    </SettingsRow>
  );
}

export default function ToolbarSettings({
  isLightBackground = false,
}: {
  isLightBackground?: boolean;
}) {
  const settings = useConfigStore((state) => state.uiConfig.toolbar);
  const update = useConfigStore((state) => state.updateUIConfig);
  const profiles = useConfigStore((state) => state.aiConfig.remoteProfiles);
  const [editingBuiltin, setEditingBuiltin] = useState<string | null>(null);
  const [iconGroup, setIconGroup] = useState<string | null>(null);
  const [draft, setDraft] = useState<ToolbarTool | null>(null);
  const [showIcons, setShowIcons] = useState(false);
  const dragging = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const tools = settings.tools;
  const [context, setContext] = useState<ToolbarContext>("selection");
  const [shortcutError, setShortcutError] = useState(
    () => !isToolbarShortcutRegistered(),
  );
  useEffect(() => {
    const onStatus = (event: Event) =>
      setShortcutError(
        (event as CustomEvent<{ shortcutRegistered: boolean }>).detail
          ?.shortcutRegistered === false,
      );
    window.addEventListener("toolbar-shortcut-status", onStatus);
    return () =>
      window.removeEventListener("toolbar-shortcut-status", onStatus);
  }, []);
  const supportsImages = isDev || isExtension;
  const backends = profiles.filter(
    ({ provider }) => provider !== AIProviders.ANDROID_LOCAL,
  );
  const backendOptions = [
    { value: "", label: "Current LLM backend" },
    ...backends.map(({ id, name }) => ({ value: id, label: name })),
  ];
  if (
    settings.backendProfileId &&
    !backends.some(({ id }) => id === settings.backendProfileId)
  ) {
    backendOptions.push({
      value: settings.backendProfileId,
      label: "Saved backend unavailable",
    });
  }

  const variant = isLightBackground ? "ghost-dark" : "ghost";
  const save = (next: ToolbarTool[]) => update("toolbar.tools", next);
  const edit = (tool: ToolbarTool | null) => {
    setDraft(tool);
    setShowIcons(false);
  };
  function move(id: string, target: string, after: boolean) {
    if (id === target) return;
    const next = getToolbarOrder(settings, context).filter(
      (item) => item !== id,
    );
    const index = next.indexOf(target);
    if (index < 0) return;
    next.splice(index + Number(after), 0, id);
    update("toolbar.order", { ...settings.order, [context]: next });
  }
  function handleDragOver(event: DragEvent<HTMLElement>, id: string) {
    if (!dragging.current || dragging.current === id) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    setDrop({ id, after: event.clientY > bounds.top + bounds.height / 2 });
  }
  function handleDrop(event: DragEvent<HTMLElement>, id: string) {
    if (!dragging.current) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    move(dragging.current, id, event.clientY > bounds.top + bounds.height / 2);
    dragging.current = null;
    setDrop(null);
  }
  function reorderHandle(id: string, label: string) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="cursor-grab active:cursor-grabbing"
        draggable
        title="Drag to reorder or use arrow keys"
        aria-label={`Reorder ${label}`}
        onDragStart={(event) => {
          dragging.current = id;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", id);
        }}
        onDragEnd={() => {
          dragging.current = null;
          setDrop(null);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const order = getToolbarOrder(settings, context).filter(
            (item) =>
              !isDesktop ||
              !item.startsWith("builtin-") ||
              toolbarGroups.find((group) => `builtin-${group.id}` === item)
                ?.desktop,
          );
          const down = event.key === "ArrowDown";
          const target = order[order.indexOf(id) + (down ? 1 : -1)];
          if (target) move(id, target, down);
        }}
      >
        <Icon name="drag-handle" />
      </Button>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <SettingsRow
        label="Translation language"
        className="settings-control-row"
      >
        <Select
          aria-label="Translation language"
          variant={variant}
          value={settings.translationLanguage || "en"}
          options={TranslationLanguages.map(({ code, name }) => ({
            value: code,
            label: name,
          }))}
          onChange={(event) =>
            update("toolbar.translationLanguage", event.target.value)
          }
        />
      </SettingsRow>
      <section
        className="settings-control-group"
        aria-label="Toolbar preferences"
      >
        <SettingsRow className="settings-control-row" label="Appearance delay">
          <Select
            aria-label="Appearance delay"
            variant={variant}
            value={String(settings.appearanceDelayMs ?? 180)}
            options={[
              { value: "0", label: "Immediately" },
              { value: "180", label: "Short" },
              { value: "500", label: "Half a second" },
              { value: "1000", label: "1 second" },
              { value: "2000", label: "2 seconds" },
            ]}
            onChange={(event) =>
              update("toolbar.appearanceDelayMs", Number(event.target.value))
            }
          />
        </SettingsRow>
        <SettingsRow className="settings-control-row" label="Toolbar position">
          <Select
            aria-label="Toolbar position"
            variant={variant}
            value={settings.position || "auto"}
            options={[
              { value: "auto", label: "Automatic" },
              { value: "above", label: "Above selection" },
              { value: "below", label: "Below selection" },
            ]}
            onChange={(event) => update("toolbar.position", event.target.value)}
          />
        </SettingsRow>
        <SettingsRow className="settings-control-row" label="Enable toolbar">
          <Toggle
            checked={settings.enabled}
            aria-label="Enable toolbar"
            isLightBackground={isLightBackground}
            onChange={(value) => update("toolbar.enabled", value)}
          />
        </SettingsRow>
        {isDesktop && (
          <SettingsRow
            className="settings-control-row"
            label="Toolbar shortcut"
            description={
              shortcutError
                ? "This shortcut could not be registered. Choose another."
                : "Click to record a shortcut."
            }
          >
            <ShortcutInput
              value={settings.shortcut || toolbarShortcut}
              onChange={(value) =>
                update("toolbar.shortcut", value || toolbarShortcut)
              }
              placeholder="Record shortcut"
              disabled={!settings.enabled}
              isLightBackground={isLightBackground}
              testId="toolbar-shortcut"
            />
          </SettingsRow>
        )}
        {isWindows && (
          <SettingsRow
            className="settings-control-row"
            label="Show on selection"
          >
            <Toggle
              checked={settings.automatic}
              aria-label="Show on selection"
              isLightBackground={isLightBackground}
              onChange={(value) => update("toolbar.automatic", value)}
            />
          </SettingsRow>
        )}
        {supportsImages && (
          <>
            <SettingsRow
              className="settings-control-row"
              label="Show on input focus"
            >
              <Toggle
                checked={settings.showOnInputFocus}
                onChange={(value) => update("toolbar.showOnInputFocus", value)}
              />
            </SettingsRow>
            <SettingsRow
              className="settings-control-row"
              label="Show on image hover"
            >
              <Toggle
                checked={settings.showOnImageHover}
                onChange={(value) => update("toolbar.showOnImageHover", value)}
              />
            </SettingsRow>
          </>
        )}
        {isDesktop && (
          <SettingsRow className="settings-control-row" label="LLM backend">
            <Select
              className="max-w-44"
              aria-label="LLM backend"
              variant={variant}
              value={settings.backendProfileId}
              options={backendOptions}
              onChange={(event) =>
                update("toolbar.backendProfileId", event.target.value)
              }
            />
          </SettingsRow>
        )}
      </section>
      <section className="flex min-w-0 flex-col gap-2">
        <div
          role="group"
          aria-label="Selection context"
          className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-current/15 p-1"
        >
          {(
            [
              { value: "selection", label: "Read-only text" },
              { value: "editable", label: "Editable text" },
              ...(supportsImages ? [{ value: "image", label: "Images" }] : []),
            ] as { value: ToolbarContext; label: string }[]
          ).map((item) => (
            <Button
              key={item.value}
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={context === item.value}
              className={cn(context === item.value && "bg-current/15")}
              onClick={() => setContext(item.value)}
            >
              {item.label}
            </Button>
          ))}
        </div>
        <h3 className="settings-group-heading">Tools</h3>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs vassist-text-muted">
            Drag tools to reorder
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Restore default tools"
              aria-label="Restore default tools"
              onClick={() => {
                edit(null);
                save(defaultToolbarSettings.tools);
              }}
            >
              <Icon name="refresh" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Add tool"
              aria-label="Add tool"
              disabled={context === "image" || tools.length >= limit || !!draft}
              onClick={() =>
                edit({
                  id: crypto.randomUUID(),
                  label: "",
                  instruction: "",
                  icon: "sparkles",
                  enabled: true,
                  contexts: context === "image" ? ["selection"] : [context],
                })
              }
            >
              <Icon name="plus" />
            </Button>
          </div>
        </div>
        <SettingsScrollArea
          className="max-h-[65vh]"
          contentClassName="flex flex-col gap-1 pr-2"
          aria-label="Toolbar tools"
        >
          {[
            ...toolbarGroups
              .filter(
                (group) =>
                  group.contexts.includes(context) &&
                  (!isDesktop || group.desktop),
              )
              .map((group) => (
                <div
                  key={`builtin-${group.id}`}
                  onDragOver={(event) =>
                    handleDragOver(event, `builtin-${group.id}`)
                  }
                  onDrop={(event) => handleDrop(event, `builtin-${group.id}`)}
                >
                  <div
                    className={cn(
                      "settings-list-row settings-list-row-inline settings-toolbar-tool-row",
                      drop?.id === `builtin-${group.id}` &&
                        (drop.after
                          ? "settings-toolbar-drop-after"
                          : "settings-toolbar-drop-before"),
                    )}
                  >
                    {reorderHandle(`builtin-${group.id}`, group.label)}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      title={`Choose ${group.label} icon`}
                      aria-label={`Choose ${group.label} icon`}
                      aria-expanded={iconGroup === group.id}
                      onClick={() =>
                        setIconGroup(iconGroup === group.id ? null : group.id)
                      }
                    >
                      <Icon
                        name={
                          settings.builtinIcons?.[group.id] ||
                          toolbarBuiltinIcons[group.id]
                        }
                      />
                    </Button>
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {group.label}
                    </span>
                    <div className="flex items-center gap-2">
                      {(group.id === "summarize" ||
                        group.id === "translate") && (
                        <Button
                          variant="ghost"
                          size="icon"
                          title={`${editingBuiltin === group.id ? "Close" : "Edit"} ${group.label}`}
                          aria-expanded={editingBuiltin === group.id}
                          aria-controls={`toolbar-builtin-${group.id}`}
                          onClick={() =>
                            setEditingBuiltin(
                              editingBuiltin === group.id ? null : group.id,
                            )
                          }
                        >
                          <Icon
                            name={
                              editingBuiltin === group.id ? "close" : "edit"
                            }
                          />
                        </Button>
                      )}
                      <ColorPicker
                        aria-label={`${group.label} hover color`}
                        value={
                          settings.hoverColors?.[group.id] ||
                          toolbarDefaultColors[group.id] ||
                          "#3b82f6"
                        }
                        onChange={(color) =>
                          update("toolbar.hoverColors", {
                            ...settings.hoverColors,
                            [group.id]: color,
                          })
                        }
                      />
                      <Toggle
                        aria-label={group.label}
                        checked={settings.groups[context].includes(group.id)}
                        onChange={(enabled) =>
                          update(
                            "toolbar.groups." + context,
                            enabled
                              ? [...settings.groups[context], group.id]
                              : settings.groups[context].filter(
                                  (id) => id !== group.id,
                                ),
                          )
                        }
                      />
                    </div>
                  </div>
                  {iconGroup === group.id && (
                    <SettingsScrollArea
                      className="max-h-28"
                      aria-label={`Icons for ${group.label}`}
                    >
                      <div className="flex flex-wrap gap-2 p-2">
                        {icons.map(([icon, label]) => (
                          <Button
                            key={icon}
                            type="button"
                            variant="ghost"
                            size="icon"
                            title={label}
                            aria-label={label}
                            aria-pressed={
                              (settings.builtinIcons?.[group.id] ||
                                toolbarBuiltinIcons[group.id]) === icon
                            }
                            onClick={() => {
                              update("toolbar.builtinIcons", {
                                ...settings.builtinIcons,
                                [group.id]: icon,
                              });
                              setIconGroup(null);
                            }}
                          >
                            <Icon name={icon} size={16} />
                          </Button>
                        ))}
                      </div>
                    </SettingsScrollArea>
                  )}
                  {editingBuiltin === group.id && (
                    <div
                      id={`toolbar-builtin-${group.id}`}
                      className="settings-toolbar-builtin-editor flex w-full flex-col gap-0 px-3 py-1"
                    >
                      {group.id === "translate" && (
                        <SettingsRow label="Target language">
                          <Select
                            variant={variant}
                            value={settings.translationLanguage || "en"}
                            options={TranslationLanguages.map(
                              ({ code, name }) => ({
                                value: code,
                                label: name,
                              }),
                            )}
                            onChange={(event) =>
                              update(
                                "toolbar.translationLanguage",
                                event.target.value,
                              )
                            }
                          />
                        </SettingsRow>
                      )}
                      {group.id === "summarize" && (
                        <>
                          <SettingsRow label="Summary style">
                            <Select
                              variant={variant}
                              value={settings.summaryType || "tldr"}
                              options={[
                                { value: "tldr", label: "Overview" },
                                { value: "headline", label: "Headline" },
                                { value: "key-points", label: "Key points" },
                                { value: "teaser", label: "Teaser" },
                              ]}
                              onChange={(event) =>
                                update(
                                  "toolbar.summaryType",
                                  event.target.value,
                                )
                              }
                            />
                          </SettingsRow>
                          <SettingsRow label="Length">
                            <Select
                              variant={variant}
                              value={settings.summaryLength || "medium"}
                              options={[
                                { value: "short", label: "Short" },
                                { value: "medium", label: "Medium" },
                                { value: "long", label: "Long" },
                              ]}
                              onChange={(event) =>
                                update(
                                  "toolbar.summaryLength",
                                  event.target.value,
                                )
                              }
                            />
                          </SettingsRow>
                          <SettingsRow label="Format">
                            <Select
                              variant={variant}
                              value={settings.summaryFormat || "plain-text"}
                              options={[
                                { value: "plain-text", label: "Plain text" },
                                { value: "markdown", label: "Markdown" },
                              ]}
                              onChange={(event) =>
                                update(
                                  "toolbar.summaryFormat",
                                  event.target.value,
                                )
                              }
                            />
                          </SettingsRow>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )),
            ...(context !== "image"
              ? tools.map((tool, index) => (
                  <div key={tool.id}>
                    <div
                      className={cn(
                        "settings-list-row settings-list-row-inline settings-toolbar-tool-row",
                        draft?.id === tool.id && "settings-list-row-selected",
                        drop?.id === tool.id &&
                          (drop.after
                            ? "settings-toolbar-drop-after"
                            : "settings-toolbar-drop-before"),
                      )}
                      onDragOver={(event) => {
                        if (!dragging.current || dragging.current === tool.id)
                          return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        const bounds =
                          event.currentTarget.getBoundingClientRect();
                        setDrop({
                          id: tool.id,
                          after: event.clientY > bounds.top + bounds.height / 2,
                        });
                      }}
                      onDrop={(event) => {
                        if (!dragging.current) return;
                        event.preventDefault();
                        const bounds =
                          event.currentTarget.getBoundingClientRect();
                        move(
                          dragging.current,
                          tool.id,
                          event.clientY > bounds.top + bounds.height / 2,
                        );
                        dragging.current = null;
                        setDrop(null);
                      }}
                    >
                      {reorderHandle(tool.id, tool.label)}
                      <Icon name={tool.icon} className="shrink-0" />
                      <span
                        className="min-w-0 flex-1 truncate text-sm"
                        title={tool.label}
                      >
                        {tool.label}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        title={
                          draft?.id === tool.id ? "Close editor" : "Edit tool"
                        }
                        aria-label={`${draft?.id === tool.id ? "Close" : "Edit"} ${tool.label}`}
                        aria-expanded={draft?.id === tool.id}
                        onClick={() =>
                          edit(draft?.id === tool.id ? null : tool)
                        }
                      >
                        <Icon name={draft?.id === tool.id ? "close" : "edit"} />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        title="Duplicate tool"
                        aria-label={`Duplicate ${tool.label}`}
                        disabled={tools.length >= limit}
                        onClick={() => {
                          const copy = {
                            ...tool,
                            id: crypto.randomUUID(),
                            label: tool.label.slice(0, 33) + " (copy)",
                          };
                          save([
                            ...tools.slice(0, index + 1),
                            copy,
                            ...tools.slice(index + 1),
                          ]);
                        }}
                      >
                        <Icon name="copy" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        title="Remove tool"
                        aria-label={`Remove ${tool.label}`}
                        onClick={() => {
                          if (draft?.id === tool.id) edit(null);
                          save(tools.filter((item) => item.id !== tool.id));
                        }}
                      >
                        <Icon name="trash" />
                      </Button>
                      <Toggle
                        size="sm"
                        checked={
                          tool.enabled && tool.contexts.includes(context)
                        }
                        aria-label={`Show ${tool.label}`}
                        isLightBackground={isLightBackground}
                        onChange={(enabled) => {
                          const next = {
                            ...tool,
                            enabled: enabled ? true : tool.enabled,
                            contexts: enabled
                              ? [...new Set([...tool.contexts, context])]
                              : tool.contexts.filter(
                                  (item) => item !== context,
                                ),
                          };
                          if (draft?.id === tool.id)
                            setDraft({
                              ...draft,
                              enabled: next.enabled,
                              contexts: next.contexts,
                            });
                          save(
                            tools.map((item) =>
                              item.id === tool.id ? next : item,
                            ),
                          );
                        }}
                      />
                    </div>
                    {draft?.id === tool.id && (
                      <div className="flex w-full min-w-0 flex-col">
                        <form
                          className="settings-control-group flex min-w-0 flex-col"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const tool = {
                              ...draft,
                              label: draft.label.trim(),
                              instruction: draft.instruction.trim(),
                            };
                            if (
                              !tool.label ||
                              !tool.instruction ||
                              tool.options?.some(
                                (option) =>
                                  !option.label.trim() ||
                                  !option.instruction.trim(),
                              )
                            )
                              return;
                            save(
                              tools.some(({ id }) => id === tool.id)
                                ? tools.map((item) =>
                                    item.id === tool.id ? tool : item,
                                  )
                                : [...tools, tool],
                            );
                            edit(null);
                          }}
                        >
                          <SettingsRow
                            className="settings-control-row settings-toolbar-editor-field"
                            layout="stacked"
                            label="Tool name and icon"
                          >
                            <div className="flex min-w-0 flex-col gap-3">
                              <div className="flex min-w-0 items-center gap-2">
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  title="Choose icon"
                                  aria-label="Choose icon"
                                  aria-expanded={showIcons}
                                  onClick={() => setShowIcons(!showIcons)}
                                >
                                  <Icon name={draft.icon} size={16} />
                                </Button>
                                <Input
                                  aria-label="Tool name"
                                  placeholder="Name shown in the toolbar"
                                  disableDebounce
                                  maxLength={40}
                                  required
                                  value={draft.label}
                                  onChange={(event) =>
                                    setDraft({
                                      ...draft,
                                      label: event.target.value,
                                    })
                                  }
                                />
                              </div>
                              {showIcons && (
                                <SettingsScrollArea
                                  className="max-h-28"
                                  aria-label="Tool icons"
                                >
                                  <div
                                    role="group"
                                    aria-label="Choose tool icon"
                                    className="flex flex-wrap items-center gap-2 p-1"
                                  >
                                    {icons.map(([icon, label]) => (
                                      <Button
                                        key={icon}
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className={cn(
                                          "shrink-0 rounded-lg",
                                          icon === draft.icon &&
                                            "bg-current/15 outline outline-current/40",
                                        )}
                                        title={label}
                                        aria-label={label}
                                        aria-pressed={icon === draft.icon}
                                        onClick={() => {
                                          setDraft({ ...draft, icon });
                                          setShowIcons(false);
                                        }}
                                      >
                                        <Icon name={icon} size={16} />
                                      </Button>
                                    ))}
                                  </div>
                                </SettingsScrollArea>
                              )}
                            </div>
                          </SettingsRow>
                          <SettingsRow
                            className="settings-control-row settings-toolbar-editor-field"
                            layout="stacked"
                            label="Show for"
                          >
                            {(["selection", "editable"] as const).map(
                              (item) => (
                                <SettingsRow
                                  key={item}
                                  label={
                                    item === "selection"
                                      ? "Read-only text"
                                      : "Editable text"
                                  }
                                >
                                  <Toggle
                                    checked={draft.contexts.includes(item)}
                                    onChange={(enabled) =>
                                      setDraft({
                                        ...draft,
                                        contexts: enabled
                                          ? [...draft.contexts, item]
                                          : draft.contexts.filter(
                                              (value) => value !== item,
                                            ),
                                      })
                                    }
                                  />
                                </SettingsRow>
                              ),
                            )}
                          </SettingsRow>
                          <SettingsRow
                            className="settings-control-row settings-toolbar-editor-field"
                            layout="stacked"
                            label="Instructions"
                          >
                            <textarea
                              className={cn(
                                "glass-input block w-full min-w-0 resize-none [field-sizing:content] [scrollbar-width:none]",
                                isLightBackground && "glass-input-dark",
                              )}
                              aria-label="Tool instructions"
                              rows={3}
                              maxLength={2000}
                              required
                              value={draft.instruction}
                              onChange={(event) =>
                                setDraft({
                                  ...draft,
                                  instruction: event.target.value,
                                })
                              }
                            />
                          </SettingsRow>
                          <CustomOptionsEditor
                            tool={draft}
                            onChange={setDraft}
                          />
                          <SettingsRow
                            label="Hover color"
                            className="settings-control-row"
                          >
                            <ColorPicker
                              aria-label="Hover color"
                              value={draft.hoverColor || "#3b82f6"}
                              onChange={(color) =>
                                setDraft({ ...draft, hoverColor: color })
                              }
                            />
                          </SettingsRow>
                          <div className="flex justify-end gap-2 px-3 py-3">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              title="Cancel"
                              aria-label="Cancel"
                              onClick={() => edit(null)}
                            >
                              <Icon name="close" size={16} />
                            </Button>
                            <Button
                              type="submit"
                              variant="ghost"
                              size="icon"
                              title="Save tool"
                              aria-label="Save tool"
                              disabled={
                                !draft.label.trim() ||
                                !draft.instruction.trim() ||
                                !!draft.options?.some(
                                  (option) =>
                                    !option.label.trim() ||
                                    !option.instruction.trim(),
                                )
                              }
                            >
                              <Icon name="check" size={16} />
                            </Button>
                          </div>
                        </form>
                      </div>
                    )}
                  </div>
                ))
              : []),
          ].sort(
            (a, b) =>
              getToolbarOrder(settings, context).indexOf(String(a.key)) -
              getToolbarOrder(settings, context).indexOf(String(b.key)),
          )}
        </SettingsScrollArea>
        {draft && !tools.some((tool) => tool.id === draft.id) && (
          <div className="flex w-full min-w-0 flex-col">
            <form
              className="settings-control-group flex min-w-0 flex-col"
              onSubmit={(event) => {
                event.preventDefault();
                const tool = {
                  ...draft,
                  label: draft.label.trim(),
                  instruction: draft.instruction.trim(),
                };
                if (
                  !tool.label ||
                  !tool.instruction ||
                  tool.options?.some(
                    (option) =>
                      !option.label.trim() || !option.instruction.trim(),
                  )
                )
                  return;
                save(
                  tools.some(({ id }) => id === tool.id)
                    ? tools.map((item) => (item.id === tool.id ? tool : item))
                    : [...tools, tool],
                );
                edit(null);
              }}
            >
              <SettingsRow
                className="settings-control-row settings-toolbar-editor-field"
                layout="stacked"
                label="Tool name and icon"
              >
                <div className="flex min-w-0 flex-col gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title="Choose icon"
                      aria-label="Choose icon"
                      aria-expanded={showIcons}
                      onClick={() => setShowIcons(!showIcons)}
                    >
                      <Icon name={draft.icon} size={16} />
                    </Button>
                    <Input
                      aria-label="Tool name"
                      placeholder="Name shown in the toolbar"
                      disableDebounce
                      maxLength={40}
                      required
                      value={draft.label}
                      onChange={(event) =>
                        setDraft({ ...draft, label: event.target.value })
                      }
                    />
                  </div>
                  {showIcons && (
                    <SettingsScrollArea
                      className="max-h-28"
                      aria-label="Tool icons"
                    >
                      <div
                        role="group"
                        aria-label="Choose tool icon"
                        className="flex flex-wrap items-center gap-2 p-1"
                      >
                        {icons.map(([icon, label]) => (
                          <Button
                            key={icon}
                            type="button"
                            variant="ghost"
                            size="icon"
                            className={cn(
                              "shrink-0 rounded-lg",
                              icon === draft.icon &&
                                "bg-current/15 outline outline-current/40",
                            )}
                            title={label}
                            aria-label={label}
                            aria-pressed={icon === draft.icon}
                            onClick={() => {
                              setDraft({ ...draft, icon });
                              setShowIcons(false);
                            }}
                          >
                            <Icon name={icon} size={16} />
                          </Button>
                        ))}
                      </div>
                    </SettingsScrollArea>
                  )}
                </div>
              </SettingsRow>
              <SettingsRow
                className="settings-control-row settings-toolbar-editor-field"
                layout="stacked"
                label="Show for"
              >
                {(["selection", "editable"] as const).map((item) => (
                  <SettingsRow
                    key={item}
                    label={
                      item === "selection" ? "Read-only text" : "Editable text"
                    }
                  >
                    <Toggle
                      checked={draft.contexts.includes(item)}
                      onChange={(enabled) =>
                        setDraft({
                          ...draft,
                          contexts: enabled
                            ? [...draft.contexts, item]
                            : draft.contexts.filter((value) => value !== item),
                        })
                      }
                    />
                  </SettingsRow>
                ))}
              </SettingsRow>
              <SettingsRow
                className="settings-control-row settings-toolbar-editor-field"
                layout="stacked"
                label="Instructions"
              >
                <textarea
                  className={cn(
                    "glass-input block w-full min-w-0 resize-none [field-sizing:content] [scrollbar-width:none]",
                    isLightBackground && "glass-input-dark",
                  )}
                  aria-label="Tool instructions"
                  rows={3}
                  maxLength={2000}
                  required
                  value={draft.instruction}
                  onChange={(event) =>
                    setDraft({ ...draft, instruction: event.target.value })
                  }
                />
              </SettingsRow>
              <CustomOptionsEditor tool={draft} onChange={setDraft} />
              <SettingsRow label="Hover color" className="settings-control-row">
                <ColorPicker
                  aria-label="Hover color"
                  value={draft.hoverColor || "#3b82f6"}
                  onChange={(color) =>
                    setDraft({ ...draft, hoverColor: color })
                  }
                />
              </SettingsRow>
              <div className="flex justify-end gap-2 px-3 py-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="Cancel"
                  aria-label="Cancel"
                  onClick={() => edit(null)}
                >
                  <Icon name="close" size={16} />
                </Button>
                <Button
                  type="submit"
                  variant="ghost"
                  size="icon"
                  title="Save tool"
                  aria-label="Save tool"
                  disabled={
                    !draft.label.trim() ||
                    !draft.instruction.trim() ||
                    !!draft.options?.some(
                      (option) =>
                        !option.label.trim() || !option.instruction.trim(),
                    )
                  }
                >
                  <Icon name="check" size={16} />
                </Button>
              </div>
            </form>
          </div>
        )}
      </section>
    </div>
  );
}
