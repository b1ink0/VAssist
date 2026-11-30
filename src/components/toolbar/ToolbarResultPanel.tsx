/**
 * ToolbarResultPanel Component
 *
 * Result panel for AI Toolbar that displays:
 * - Action results (summary, translation, image analysis)
 * - Error messages
 * - Action controls (regenerate, copy, speak, language selector)
 * - Streaming indicator
 */

import { forwardRef, useRef, useEffect, type ReactNode } from "react";
import { cn } from "../../utils/cn";
import { Icon } from "../icons";
import { TranslationLanguages } from "../../config/aiConfig";
import MarkdownText from "../common/StreamdownMarkdown";
import Button from "../ui/Button";
import { SettingsThemeContext } from "../settings/SettingsThemeContext";
import { Select } from "../ui";
import SettingsScrollArea from "../settings/shared/SettingsScrollArea";

interface ToolbarResultPanelProps {
  result: string;
  error: string;
  notice?: string;
  isLoading: boolean;
  action: string | null;
  position: { x: number; y: number };
  showAbove?: boolean;
  inline?: boolean;
  title?: string;
  titleIcon?: string;
  footer?: ReactNode;
  isLightBackground?: boolean;
  animationClass?: string;
  detectedLanguageName?: string | null;
  selectedTargetLanguage?: string | null;
  onTargetLanguageChange?: (lang: string) => void;
  resultOptions?: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  }[];
  onLanguageMenuOpenChange?: (open: boolean) => void;
  aiConfig?: any;
  isRegenerating?: boolean;
  onRegenerateClick?: (() => void) | undefined;
  copySuccess?: boolean;
  onCopyClick?: (() => void) | undefined;
  isSpeaking?: boolean;
  isTTSGenerating?: boolean;
  onSpeakerClick?: () => void;
  ttsConfig?: any;
  onClose: () => void;
}

const ToolbarResultPanel = forwardRef<HTMLDivElement, ToolbarResultPanelProps>(
  (
    {
      result,
      error,
      notice,
      isLoading,
      action,
      position,
      inline = false,
      title,
      titleIcon,
      footer,
      showAbove = false, // Whether to show panel above toolbar
      isLightBackground = false,
      animationClass = "", // Animation class to apply (for fade-in/fade-out)
      detectedLanguageName = null,
      selectedTargetLanguage = null,
      onTargetLanguageChange,
      resultOptions,
      onLanguageMenuOpenChange,
      aiConfig,
      isRegenerating = false,
      onRegenerateClick,
      copySuccess = false,
      onCopyClick,
      isSpeaking = false,
      isTTSGenerating = false,
      onSpeakerClick,
      ttsConfig,
      onClose,
    },
    ref,
  ) => {
    const contentRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      if (contentRef.current && isLoading) {
        contentRef.current.scrollTop = contentRef.current.scrollHeight;
      }
    }, [result, isLoading]);

    const getActionInfo = () => {
      if (action?.startsWith("summarize-"))
        return { icon: "note", label: "Summary" };
      if (action === "translate")
        return { icon: "globe", label: "Translation" };
      if (action === "detect-language")
        return { icon: "search", label: "Language Detection" };
      if (action === "dictation")
        return { icon: "microphone", label: "Dictation" };
      if (action === "write") return { icon: "toolbar-write", label: "Writer" };
      if (action?.startsWith("rewrite-"))
        return { icon: "toolbar-rewrite", label: "Rewrite" };
      if (action === "image-describe")
        return { icon: "image", label: "Description" };
      if (action === "image-extract-text")
        return { icon: "document", label: "Extracted Text" };
      if (action === "image-identify-objects")
        return { icon: "tag", label: "Objects" };
      if (action === "dictionary-define")
        return { icon: "book", label: "Definition" };
      if (action === "dictionary-synonyms")
        return { icon: "refresh", label: "Synonyms" };
      if (action === "dictionary-antonyms")
        return { icon: "bidirectional", label: "Antonyms" };
      if (action === "dictionary-pronunciation")
        return { icon: "speaker", label: "Pronunciation" };
      if (action === "dictionary-examples")
        return { icon: "idea", label: "Examples" };
      if (action === "improve-grammar")
        return { icon: "check", label: "Grammar" };
      if (action === "improve-spelling")
        return { icon: "check", label: "Spelling" };
      if (action === "improve-professional")
        return { icon: "briefcase", label: "Professional" };
      if (action === "improve-formal")
        return { icon: "formal", label: "Formal" };
      if (action === "improve-simplify")
        return { icon: "book", label: "Simplified" };
      if (action === "improve-expand")
        return { icon: "note", label: "Expanded" };
      if (action === "improve-concise")
        return { icon: "lightning", label: "Concise" };
      return { icon: "question", label: "Result" };
    };

    const actionInfo = getActionInfo();

    return (
      <div
        ref={ref}
        data-electron-interactive="true"
        data-ai-toolbar-result="true"
        data-testid="ai-toolbar-result-panel"
        className={cn(
          inline
            ? "w-full p-3 rounded-xl"
            : "fixed top-0 left-0 w-[380px] p-3 rounded-xl",
          "border shadow-[0_4px_20px_rgba(0,0,0,0.25)] backdrop-blur-xl",
          "will-change-transform transition-all duration-300 ease-in-out",
          "glass-container",
          isLightBackground && "glass-container-dark",
          animationClass,
        )}
        style={
          inline
            ? undefined
            : {
                transform: showAbove
                  ? `translate(${position.x}px, ${position.y - 310}px)`
                  : `translate(${position.x}px, ${position.y + 48}px)`,
                zIndex: 999999,
              }
        }
      >
        {/* Header with title and controls */}
        <div className="flex justify-between items-center gap-2 mb-2">
          <div className="flex items-center gap-2 flex-1 min-w-0 flex-wrap">
            {/* Action title with icon */}
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase opacity-70 text-white">
              <Icon name={titleIcon || actionInfo.icon} size={14} />
              <span>{title ?? actionInfo.label}</span>
            </div>

            {/* Show detected source language for translation with arrow to target (only when not loading) */}
            {action === "translate" && detectedLanguageName && !isLoading && (
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-white/90 font-medium">
                  {detectedLanguageName}
                </span>
                <span className="text-white/60">
                  <Icon name="arrow-right" size={16} />
                </span>
              </div>
            )}

            {/* Language selector for translation */}
            {!isLoading &&
              resultOptions?.map((option) => (
                <SettingsThemeContext.Provider
                  key={option.label}
                  value={isLightBackground ? "dark" : "light"}
                >
                  <Select
                    compact
                    modal={false}
                    positionMethod="fixed"
                    collisionBoundary={[]}
                    popupClassName="toolbar-language-popup"
                    positionerClassName="z-[1000001]"
                    variant={isLightBackground ? "ghost-dark" : "ghost"}
                    aria-label={option.label}
                    value={option.value}
                    options={option.options}
                    onChange={(event) => option.onChange(event.target.value)}
                  />
                </SettingsThemeContext.Provider>
              ))}
            {action === "translate" && !isLoading && onTargetLanguageChange && (
              <SettingsThemeContext.Provider
                value={isLightBackground ? "dark" : "light"}
              >
                <Select
                  compact
                  onOpenChange={(open) => onLanguageMenuOpenChange?.(open)}
                  modal={false}
                  positionMethod="fixed"
                  collisionBoundary={[]}
                  popupClassName="toolbar-language-popup"
                  positionerClassName="z-[1000001]"
                  align="start"
                  sideOffset={4}
                  listClassName="min-w-36 max-w-52 h-[min(16rem,calc(100dvh-6rem))] max-h-[min(16rem,calc(100dvh-6rem))]"
                  variant={isLightBackground ? "ghost-dark" : "ghost"}
                  aria-label="Translation language"
                  data-testid="ai-toolbar-translate-target-select"
                  value={
                    selectedTargetLanguage ||
                    aiConfig?.aiFeatures?.translator?.defaultTargetLanguage ||
                    "en"
                  }
                  options={TranslationLanguages.map((lang) => ({
                    value: lang.code,
                    label: lang.name,
                  }))}
                  onChange={(event) =>
                    onTargetLanguageChange(event.target.value)
                  }
                  className="max-w-32"
                />
              </SettingsThemeContext.Provider>
            )}

            {/* Regenerate button */}
            {!isLoading && !error && result && onRegenerateClick && (
              <Button
                variant="unstyled"
                size="icon"
                type="button"
                data-testid="ai-toolbar-result-regenerate"
                onClick={onRegenerateClick}
                disabled={isRegenerating}
                className="p-0 w-5 h-5 flex items-center justify-center text-xs rounded-lg border-none bg-transparent opacity-60 cursor-pointer transition-all duration-200 hover:bg-white/10 hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed text-white"
                title="Regenerate"
              >
                <Icon
                  name={isRegenerating ? "spinner" : "refresh"}
                  className={isRegenerating ? "animate-spin" : ""}
                  size={16}
                />
              </Button>
            )}

            {/* Copy button */}
            {!isLoading && (!error || inline) && result && onCopyClick && (
              <Button
                variant="unstyled"
                size="icon"
                type="button"
                data-testid="ai-toolbar-result-copy"
                onClick={onCopyClick}
                className="p-0 w-5 h-5 flex items-center justify-center text-xs rounded-lg border-none bg-transparent opacity-60 cursor-pointer transition-all duration-200 hover:bg-white/10 hover:opacity-100 text-white"
                title="Copy to clipboard"
              >
                <Icon name={copySuccess ? "check" : "clipboard"} size={16} />
              </Button>
            )}

            {/* Speaker button - for summarizer, image analysis, text improvements, dictionary, and dictation */}
            {!isLoading &&
              !error &&
              result &&
              (action?.startsWith("summarize-") ||
                action?.startsWith("image-") ||
                action?.startsWith("improve-") ||
                action?.startsWith("dictionary-") ||
                action?.startsWith("rewrite-") ||
                action === "write" ||
                action === "translate" ||
                action === "dictation") &&
              ttsConfig?.enabled &&
              onSpeakerClick && (
                <Button
                  variant="unstyled"
                  size="icon"
                  type="button"
                  data-testid="ai-toolbar-result-speaker"
                  onClick={onSpeakerClick}
                  disabled={false}
                  className="p-0 w-5 h-5 flex items-center justify-center text-xs rounded-lg border-none bg-transparent opacity-60 cursor-pointer transition-all duration-200 hover:bg-white/10 hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed text-white"
                  title={
                    isTTSGenerating
                      ? "Cancel TTS generation"
                      : isSpeaking
                        ? "Stop speaking"
                        : "Speak text"
                  }
                >
                  <Icon
                    name={
                      isTTSGenerating
                        ? "hourglass"
                        : isSpeaking
                          ? "pause"
                          : "speaker"
                    }
                    className={isTTSGenerating ? "animate-spin" : ""}
                    size={16}
                  />
                </Button>
              )}
          </div>

          {/* Close button */}
          <Button
            variant="unstyled"
            size="icon"
            type="button"
            data-testid="ai-toolbar-result-close"
            onClick={onClose}
            className="p-0 w-5 h-5 flex items-center justify-center text-xs rounded-xl border-none bg-transparent opacity-60 cursor-pointer transition-all duration-200 hover:bg-white/10 hover:opacity-100 text-white"
          >
            <Icon name="close" size={16} />
          </Button>
        </div>

        {notice && !isLoading && (
          <div
            role="status"
            className="flex items-start gap-2 text-[13px] leading-6 text-white/70"
          >
            <Icon name="info" size={14} className="mt-1 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {error && !isLoading && (
          <div
            role="alert"
            className="flex items-start gap-2 text-[13px] leading-6 text-amber-200/85"
          >
            <Icon name="info" size={14} className="mt-1 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Show loading/blinking state when waiting for first chunk */}
        {isLoading && !result && !error && (
          <div className="flex items-center gap-2 py-3">
            <Icon
              name="spinner"
              size={14}
              className="animate-spin text-white/70"
            />
            <span className="text-[13px] opacity-70 animate-pulse text-white">
              Generating...
            </span>
          </div>
        )}

        {/* Show result with streaming indicator */}
        {result && (
          <SettingsScrollArea
            ref={contentRef}
            className={inline ? "max-h-[180px]" : "max-h-[400px]"}
            contentClassName="min-w-0 pr-2"
          >
            <div>
              <div>
                <div className="text-[13px] leading-6 opacity-90 max-w-full overflow-hidden text-white">
                  <MarkdownText text={result} isStreaming={isLoading} />
                </div>
              </div>
            </div>
          </SettingsScrollArea>
        )}
        {/* Show streaming indicator while loading */}
        {isLoading && !!result && (
          <div className="flex items-center gap-1 mt-2 text-white/50">
            <Icon name="spinner" size={12} className="animate-spin" />
            <span className="text-[11px]">streaming...</span>
          </div>
        )}
        {footer}
      </div>
    );
  },
);

ToolbarResultPanel.displayName = "ToolbarResultPanel";

export default ToolbarResultPanel;
