import { useEffect, useRef, useState } from "react";
import { ToolbarSurface } from "./ToolbarSurface";
import ToolbarButton from "./ToolbarButton";
import ToolbarResultPanel from "./ToolbarResultPanel";
import { Button, Input } from "../ui";
import { cn } from "../../utils/cn";
import { Icon } from "../icons";
import { TranslationLanguages } from "../../config/aiConfig";
import {
  customToolbarToolId,
  toolbarSummaryOptions,
  toolbarRewriteOptions,
  type ToolbarSelection,
} from "../../config/toolbarConfig";

import { useDesktopApi } from "../../hooks/useDesktopStore";

function translationInstruction(code: string) {
  const name =
    TranslationLanguages.find((language) => language.code === code)?.name ||
    code;
  return `Translate the selected text into ${name}. Return only the translation.`;
}

export default function DesktopSelectionToolbar() {
  const api = useDesktopApi();
  const bridge = api?.selectionToolbar;
  const [speech, setSpeech] = useState("idle");
  const [theme, setTheme] = useState<"adaptive" | "light" | "dark">("adaptive");
  const isLightBackground = theme === "light";
  const [selection, setSelection] = useState<ToolbarSelection | null>(null);
  const [language, setLanguage] = useState("en");
  const [summary, setSummary] = useState({
    type: "tldr",
    length: "medium",
    format: "plain-text",
  });
  const [selectedOption, setSelectedOption] = useState("");
  const [lastInstruction, setLastInstruction] = useState<string | undefined>();
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [unchanged, setUnchanged] = useState(false);
  const [copied, setCopied] = useState(false);
  const [toolId, setToolId] = useState<string | null>(null);
  const [history, setHistory] = useState<"original" | "applied" | "undone">(
    "original",
  );
  const [canApply, setCanApply] = useState(false);
  const [historyDiverged, setHistoryDiverged] = useState(false);
  const [command, setCommand] = useState("");
  const [editingCommand, setEditingCommand] = useState(false);
  const commandInput = useRef<HTMLInputElement>(null);
  const surface = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ipc = api?.ipc;
    if (!ipc) return;
    const unsubscribe = ipc.on("state:uiThemeMode", (mode) => {
      if (mode === "adaptive" || mode === "light" || mode === "dark")
        setTheme(mode);
    });
    ipc.send("state:uiThemeReady");
    return unsubscribe;
  }, [api]);

  useEffect(() => {
    void bridge
      ?.selection()
      .then((value) => {
        setSelection(value);
        setLanguage(value?.translationLanguage || "en");
        setSummary({
          type: value?.summaryType || "tldr",
          length: value?.summaryLength || "medium",
          format: value?.summaryFormat || "plain-text",
        });
        setCanApply(value?.editable === true);
      })
      .catch(() => setError("This selection expired. Reopen the toolbar."));
  }, [bridge]);

  useEffect(
    () => bridge?.onChunk((chunk) => setResult((result) => result + chunk)),
    [bridge],
  );

  useEffect(() => {
    if (
      !selection?.nativeHistory ||
      !bridge ||
      typeof bridge.history !== "function" ||
      !canApply ||
      busy ||
      history === "original"
    )
      return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const state = await bridge.history(selection.id);
        if (!cancelled && state.checked) {
          setHistory(state.history);
          setHistoryDiverged(state.changed);
          if (!state.changed)
            setNotice((message) =>
              message ===
              "The text changed. Use the app's Undo until the toolbar's edit is restored."
                ? ""
                : message,
            );
        }
      } catch {
        // The selection may have closed while the check was in flight.
      } finally {
        if (!cancelled) timer = setTimeout(poll, 1200);
      }
    };
    timer = setTimeout(poll, 1200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selection, bridge, canApply, busy, history]);

  useEffect(() => {
    const element = surface.current;
    if (!element || !selection || !bridge) return;
    const observer = new ResizeObserver(() => {
      void bridge
        .resize(selection.id, element.offsetHeight + 8)
        .catch(() => {});
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [selection, bridge]);

  useEffect(
    () =>
      bridge?.onSpeechState((state) => {
        setSpeech(state.status);
        if (state.error) setError(state.error);
      }),
    [bridge],
  );

  useEffect(() => {
    if (
      !bridge ||
      !selection ||
      (toolId !== "builtin-translate" &&
        toolId !== "builtin-summarize" &&
        toolId !== "builtin-rewrite" &&
        !selection.tools.find((tool) => tool.id === toolId)?.options?.length)
    )
      return;
    void bridge
      .setCommandFocus(selection.id, true)
      .catch(() => setError("Could not focus translation controls."));
  }, [bridge, selection, toolId]);

  async function run(action: string, instruction?: string) {
    if (!bridge || !selection || busy) return;
    setBusy(action);
    setError("");
    setNotice("");
    try {
      if (
        (instruction && action === customToolbarToolId) ||
        history !== "original"
      ) {
        await bridge.setCommandFocus(selection.id, false);
      }
      if (history !== "original") {
        const next = await bridge.rebase(selection.id);
        if (next.status !== "ready") {
          const message =
            next.status === "focus"
              ? "Return to the original app and try again."
              : next.status === "changed"
                ? "Select text in the original field and try again."
                : "Select the text again to start another action.";
          if (editingCommand) setError(message);
          else setNotice(message);
          return;
        }
        setHistory("original");
        setHistoryDiverged(false);
      }
      if (instruction && action === customToolbarToolId)
        setEditingCommand(false);
      setLastInstruction(instruction);
      setToolId(action);
      setResult("");
      setCopied(false);
      setUnchanged(false);
      setResult(
        await bridge.rewrite(
          selection.id,
          action,
          action === "builtin-translate"
            ? instruction || translationInstruction(language)
            : instruction,
        ),
      );
    } catch (failure) {
      setResult("");
      setError(
        failure instanceof Error
          ? failure.message.replace(
              /^Error invoking remote method '[^']+': Error: /,
              "",
            )
          : "Rewrite failed.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function apply(action: "insert" | "undo" | "redo") {
    if (!bridge || !selection || busy) return;
    setBusy("apply");
    setError("");
    setNotice("");
    try {
      await bridge.setCommandFocus(selection.id, false);
      const outcome = await bridge.apply(selection.id, action);
      if (outcome.status !== "applied") {
        if (outcome.status === "unchanged") {
          setUnchanged(true);
          setNotice("The selected text is already the same.");
        } else if (outcome.status === "focus")
          setNotice("Return to the original app and try again.");
        else if (outcome.status === "clipboard" && outcome.clipboardRestored)
          setNotice("The clipboard cannot be safely preserved for this paste.");
        else if (outcome.status === "clipboard")
          setError(
            "The previous clipboard could not be restored; no text was pasted.",
          );
        else if (outcome.status === "changed") {
          if (history === "original")
            setNotice(
              "The selection changed. Select the text again and retry.",
            );
          else {
            setHistoryDiverged(true);
            setNotice(
              "The text changed. Use the app's Undo until the toolbar's edit is restored.",
            );
          }
        } else if (outcome.status === "unverified") {
          setCanApply(false);
          setError(
            outcome.clipboardRestored
              ? "Check the field; the edit could not be verified. Use the app's Undo if needed."
              : "Check the field and clipboard; the edit could not be verified and the clipboard could not be restored.",
          );
        } else
          setNotice(
            "This edit is no longer available. Select the text again to retry.",
          );
        return;
      }
      setCanApply(outcome.canContinue);
      if (!outcome.clipboardRestored)
        setError(
          "The edit was applied, but the previous clipboard could not be restored.",
        );
      else if (!outcome.canContinue)
        setError(
          "The edit was applied, but this field could not preserve the selection for undo or redo.",
        );
      setHistory(action === "undo" ? "undone" : "applied");
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "";
      if (message.includes("already matches"))
        setError("The selected text already matches the result.");
      else if (message.includes("Return to the original app"))
        setError("Return to the original app and try again.");
      else if (message.includes("clipboard cannot be safely preserved"))
        setError(
          "The current clipboard cannot be safely preserved for this paste.",
        );
      else if (message.includes("previous clipboard could not be restored"))
        setError(
          "The previous clipboard could not be restored; no text was pasted.",
        );
      else if (message.includes("edit could not be verified")) {
        setCanApply(false);
        setError(
          message.replace(/^Error invoking remote method '[^']+': Error: /, ""),
        );
      } else if (message.includes("The selection changed")) {
        setHistoryDiverged(true);
        setError(
          "The text changed. Use the app's Undo until the toolbar's edit is restored.",
        );
      } else {
        setCanApply(false);
        setError(
          "The edit could not be applied. Copy the result to paste it yourself.",
        );
      }
    } finally {
      setBusy(null);
    }
  }

  function closeCommand() {
    if (!selection) return;
    setEditingCommand(false);
    void bridge?.setCommandFocus(selection.id, false).catch(() => {});
  }

  if (!selection) return null;
  const tools = selection.tools.map(({ id, label, icon, hoverColor }) => ({
    label,
    icon,
    hoverColor,
    disabled: !!busy || editingCommand,
    isLoading: busy === id,
    actionType: id === "grammar" ? "rewrite-grammar" : "rewrite-clarity",
    onClick: () => void run(id),
  }));
  const activeTool = selection.tools.find((tool) => tool.id === toolId);
  const summaryInstruction = (value: typeof summary) =>
    `Summarize the selected text. Summary style: ${value.type}. Length: ${value.length}. Format: ${value.format}. Return only the summary.`;
  const resultOptions =
    toolId === "builtin-summarize"
      ? (["type", "length", "format"] as const).map((key) => ({
          label:
            key === "type"
              ? "Summary style"
              : key === "length"
                ? "Summary length"
                : "Summary format",
          value: summary[key],
          options: toolbarSummaryOptions[key],
          onChange: (value: string) => {
            const next = { ...summary, [key]: value };
            setSummary(next);
            void run("builtin-summarize", summaryInstruction(next));
          },
        }))
      : toolId === "builtin-rewrite"
        ? [
            {
              label: "Rewrite style",
              value: selectedOption || "grammar",
              options: toolbarRewriteOptions,
              onChange: (value: string) => {
                const option = toolbarRewriteOptions.find(
                  (item) => item.value === value,
                );
                if (option) {
                  setSelectedOption(value);
                  void run("builtin-rewrite", option.instruction);
                }
              },
            },
          ]
        : activeTool?.options?.length
          ? [
              {
                label: `${activeTool.label} option`,
                value: selectedOption,
                options: [
                  { value: "", label: "Default" },
                  ...activeTool.options.map((option) => ({
                    value: option.id,
                    label: option.label,
                  })),
                ],
                onChange: (value: string) => {
                  setSelectedOption(value);
                  const option = activeTool.options?.find(
                    (item) => item.id === value,
                  );
                  void run(
                    activeTool.id,
                    [activeTool.instruction, option?.instruction]
                      .filter(Boolean)
                      .join("\n\n"),
                  );
                },
              },
            ]
          : undefined;

  return (
    <div className="p-1">
      <div
        ref={surface}
        className={cn(
          "flex gap-1 text-sm text-white",
          selection.showAbove ? "flex-col-reverse" : "flex-col",
        )}
        style={{
          minHeight:
            toolId === "builtin-translate" ||
            toolId === "builtin-summarize" ||
            toolId === "builtin-rewrite" ||
            activeTool?.options?.length
              ? 412
              : undefined,
        }}
      >
        <ToolbarSurface
          className={isLightBackground ? "glass-container-dark" : undefined}
        >
          {tools.map((tool, index) => (
            <ToolbarButton
              key={selection.tools[index]!.id}
              {...tool}
              style={{
                order:
                  selection.order?.indexOf(selection.tools[index]!.id) ?? index,
              }}
              onClick={() => {
                setSelectedOption("");
                tool.onClick();
              }}
            />
          ))}
          {selection.canAddToChat && (
            <ToolbarButton
              icon={selection.chatIcon || "message-circle"}
              style={{ order: selection.order?.indexOf("builtin-chat") ?? 999 }}
              label="Add to chat"
              disabled={!!busy || editingCommand}
              onClick={() => {
                void (async () => {
                  if (!bridge) return;
                  if (history !== "original") {
                    await bridge.setCommandFocus(selection.id, false);
                    const next = await bridge.rebase(selection.id);
                    if (next.status !== "ready") {
                      setNotice(
                        next.status === "focus"
                          ? "Return to the original app and try again."
                          : "Select text in the original field and try again.",
                      );
                      return;
                    }
                    setHistory("original");
                    setHistoryDiverged(false);
                  }
                  await bridge.addToChat(selection.id);
                })().catch(() => setError("Could not open chat."));
              }}
            />
          )}
          {selection.canUsePrompt && (
            <ToolbarButton
              icon={selection.promptIcon || "prompt"}
              style={{
                order: selection.order?.indexOf("builtin-prompt") ?? 999,
              }}
              label="Custom command"
              title="Tell AI what to do with the selection"
              disabled={!!busy || editingCommand}
              onClick={() => {
                setToolId(null);
                setEditingCommand(true);
                void bridge
                  ?.setCommandFocus(selection.id, true)
                  .then(() => commandInput.current?.focus())
                  .catch(() => setEditingCommand(false));
              }}
            />
          )}
          {result &&
            (canApply ||
              (history === "original" && selection.editableContext)) && (
              <span
                aria-hidden="true"
                className="mx-1 h-5 w-px shrink-0 bg-white/25"
                style={{ order: 995 }}
              />
            )}
          {result &&
            (canApply || selection.editableContext) &&
            history === "original" && (
              <ToolbarButton
                icon="download"
                label="Insert"
                alwaysShowLabel
                title={
                  unchanged
                    ? "The selected text is already the same"
                    : canApply
                      ? "Replace selected text"
                      : "This field does not expose a supported replacement method"
                }
                style={{ order: 996 }}
                disabled={!!busy || !canApply || unchanged}
                onClick={() => void apply("insert")}
              />
            )}
          {result && canApply && history === "applied" && (
            <ToolbarButton
              icon="undo"
              label="Undo"
              alwaysShowLabel
              title={
                historyDiverged
                  ? "Use the app's Undo until the toolbar edit is restored"
                  : "Undo insertion"
              }
              style={{ order: 997 }}
              disabled={!!busy || historyDiverged}
              onClick={() => void apply("undo")}
            />
          )}
          {result && canApply && history === "undone" && (
            <ToolbarButton
              icon="redo"
              label="Redo"
              alwaysShowLabel
              title={
                historyDiverged
                  ? "Use the app's Undo until the toolbar edit is restored"
                  : "Redo insertion"
              }
              style={{ order: 998 }}
              disabled={!!busy || historyDiverged}
              onClick={() => void apply("redo")}
            />
          )}
          <ToolbarButton
            icon="close"
            style={{ order: 1000 }}
            label="Close"
            title="Close"
            onClick={() => {
              void bridge?.dismiss(selection.id).catch(() => {});
            }}
          />
        </ToolbarSurface>
        {editingCommand && (
          <form
            className={cn(
              "glass-container flex items-center gap-2 rounded-xl p-2",
              isLightBackground && "glass-container-dark",
            )}
            onSubmit={(event) => {
              event.preventDefault();
              if (command.trim()) void run(customToolbarToolId, command.trim());
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                closeCommand();
              }
            }}
          >
            <Input
              variant={isLightBackground ? "dark" : "default"}
              ref={commandInput}
              disableDebounce
              aria-label="Custom command"
              placeholder="What should AI do with this text?"
              maxLength={2000}
              value={command}
              onChange={(event) => setCommand(event.target.value)}
            />
            <Button
              type="submit"
              size="icon"
              variant="ghost"
              title="Run command"
              aria-label="Run command"
              disabled={!command.trim() || !!busy}
            >
              <Icon name="send" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="Cancel command"
              aria-label="Cancel command"
              onClick={closeCommand}
            >
              <Icon name="close" />
            </Button>
          </form>
        )}
        {editingCommand && error && (
          <div role="status" className="px-2 text-xs text-white/70">
            {error}
          </div>
        )}
        {toolId && !editingCommand && (
          <ToolbarResultPanel
            inline
            isLightBackground={isLightBackground}
            position={{ x: 0, y: 0 }}
            titleIcon={
              selection.tools.find(({ id }) => id === toolId)?.icon ||
              selection.promptIcon ||
              "prompt"
            }
            title={
              toolId === customToolbarToolId
                ? "Custom command"
                : (selection.tools.find(({ id }) => id === toolId)?.label ??
                  "Rewrite")
            }
            action={
              toolId === "builtin-translate"
                ? "translate"
                : toolId === "builtin-summarize"
                  ? "summarize-tldr"
                  : toolId === "builtin-dictionary"
                    ? "dictionary-define"
                    : toolId === "builtin-write"
                      ? "write"
                      : "rewrite-clarity"
            }
            selectedTargetLanguage={language}
            {...(resultOptions ? { resultOptions } : {})}
            onTargetLanguageChange={(lang) => {
              setLanguage(lang);
              void run("builtin-translate", translationInstruction(lang));
            }}
            onRegenerateClick={() => void run(toolId, lastInstruction)}
            result={result}
            error={error}
            notice={notice}
            isLoading={busy !== null && busy !== "apply"}
            ttsConfig={{ enabled: selection.ttsEnabled }}
            isSpeaking={speech === "playing"}
            isTTSGenerating={speech === "generating"}
            onSpeakerClick={() => {
              void bridge
                ?.speak(selection.id)
                .catch(() => setError("Could not start speech."));
            }}
            copySuccess={copied}
            onCopyClick={
              !busy && result
                ? () => {
                    void bridge
                      ?.copy(selection.id)
                      .then(() => setCopied(true))
                      .catch(() => setError("Could not copy the result."));
                  }
                : undefined
            }
            onClose={() => {
              if (busy) void bridge?.dismiss(selection.id).catch(() => {});
              else if (history === "original") setToolId(null);
              else void bridge?.dismiss(selection.id).catch(() => {});
            }}
          />
        )}
      </div>
    </div>
  );
}
