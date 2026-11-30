export const toolbarDefaultColors: Record<string, string> = {
  dictionary: "#06b6d4",
  summarize: "#3b82f6",
  translate: "#14b8a6",
  chat: "#f59e0b",
  rewrite: "#f43f5e",
  write: "#22c55e",
  image: "#8b5cf6",
  dictation: "#ef4444",
  grammar: "#f43f5e",
  prompt: "#8b5cf6",
};
export const toolbarShortcut = "CommandOrControl+Shift+F9";
export const toolbarSummaryOptions = {
  type: [
    { value: "tldr", label: "Overview" },
    { value: "headline", label: "Headline" },
    { value: "key-points", label: "Key points" },
    { value: "teaser", label: "Teaser" },
  ],
  length: [
    { value: "short", label: "Short" },
    { value: "medium", label: "Medium" },
    { value: "long", label: "Long" },
  ],
  format: [
    { value: "plain-text", label: "Plain text" },
    { value: "markdown", label: "Markdown" },
  ],
};
export const toolbarRewriteOptions = [
  {
    value: "grammar",
    label: "Grammar",
    instruction:
      "Correct spelling, grammar and punctuation while preserving meaning, tone and style.",
  },
  {
    value: "shorter",
    label: "Shorter",
    instruction:
      "Make the selected text shorter while preserving its key meaning.",
  },
  {
    value: "professional",
    label: "Professional",
    instruction:
      "Rewrite the selected text in a professional tone while preserving its meaning.",
  },
];
export const defaultRewriteTool = {
  icon: "toolbar-rewrite",
  label: "Rewrite",
} as const;
export const desktopToolbarWindowRole = "ai-toolbar";
export const toolbarIcons = {
  "toolbar-write": "Write",
  "toolbar-rewrite": "Rewrite",
  "grammar-fix": "Grammar",
  "message-circle": "Chat bubble",
  prompt: "Prompt",
  book: "Dictionary",
  image: "Image",
  microphone: "Microphone",
  camera: "Camera",
  music: "Music",
  heart: "Heart",
  star: "Star",
  write: "Rewrite pencil",
  check: "Check",
  edit: "Pencil",
  minus: "Minus",
  note: "Document",
  refresh: "Rewrite",
  globe: "Globe",
  sparkles: "Sparkles",
  "tool-bolt": "Bolt",
  "tool-book": "Open book",
  "tool-briefcase": "Briefcase",
  "tool-code": "Code",
  "tool-envelope": "Envelope",
  "tool-quote": "Quotation",
  "tool-list": "List",
  "tool-clipboard": "Clipboard",
  "tool-heart": "Heart",
  "tool-flag": "Flag",
  "tool-pencil": "Pencil and square",
  "tool-lightbulb": "Light bulb",
  "tool-megaphone": "Megaphone",
  "tool-chat": "Chat bubbles",
  "tool-academic": "Graduation cap",
  "tool-paperclip": "Paperclip",
  "tool-bookmark": "Bookmark",
  "tool-wand": "Magic wand",
} as const;

export type ToolbarContext = "editable" | "selection" | "image";
export type ToolbarGroup =
  | "dictionary"
  | "rewrite"
  | "write"
  | "summarize"
  | "translate"
  | "image"
  | "chat"
  | "dictation"
  | "grammar"
  | "prompt";
export const toolbarGroups: {
  id: ToolbarGroup;
  label: string;
  contexts: ToolbarContext[];
  desktop: boolean;
}[] = [
  {
    id: "dictionary",
    label: "Dictionary",
    contexts: ["selection", "editable"],
    desktop: true,
  },
  { id: "rewrite", label: "Rewrite", contexts: ["editable"], desktop: true },
  {
    id: "grammar",
    label: "Fix grammar",
    contexts: ["editable"],
    desktop: true,
  },
  {
    id: "prompt",
    label: "Custom command",
    contexts: ["selection", "editable"],
    desktop: true,
  },
  { id: "write", label: "Write", contexts: ["editable"], desktop: true },
  {
    id: "summarize",
    label: "Summarize",
    contexts: ["selection", "editable"],
    desktop: true,
  },
  {
    id: "translate",
    label: "Translate",
    contexts: ["selection", "editable"],
    desktop: true,
  },
  { id: "image", label: "Image analysis", contexts: ["image"], desktop: false },
  {
    id: "chat",
    label: "Add to chat",
    contexts: ["selection", "editable", "image"],
    desktop: true,
  },
  {
    id: "dictation",
    label: "Dictation",
    contexts: ["editable"],
    desktop: false,
  },
];
export type ToolbarIcon = keyof typeof toolbarIcons;
export const toolbarBuiltinIcons: Record<ToolbarGroup, ToolbarIcon> = {
  dictionary: "book",
  rewrite: "toolbar-rewrite",
  grammar: "grammar-fix",
  prompt: "prompt",
  write: "toolbar-write",
  summarize: "note",
  translate: "globe",
  image: "image",
  chat: "message-circle",
  dictation: "microphone",
};
export type ToolbarTool = {
  id: string;
  label: string;
  icon: ToolbarIcon;
  instruction: string;
  hoverColor?: string | undefined;
  enabled: boolean;
  contexts: ToolbarContext[];
  options?: { id: string; label: string; instruction: string }[];
};
export type ToolbarSettings = {
  enabled: boolean;
  automatic: boolean;
  shortcut?: string;
  schemaVersion?: number;
  builtinIcons?: Partial<Record<ToolbarGroup, ToolbarIcon>>;
  ttsEnabled?: boolean;
  summaryType?: string;
  summaryLength?: string;
  summaryFormat?: string;
  translationLanguage?: string;
  appearanceDelayMs?: number;
  position?: "auto" | "above" | "below";
  order?: Partial<Record<ToolbarContext, string[]>>;
  hoverColors?: Record<string, string>;
  backendProfileId: string;
  tools: ToolbarTool[];
  groups: Record<ToolbarContext, ToolbarGroup[]>;
  showOnInputFocus: boolean;
  showOnImageHover: boolean;
};

export function getToolbarOrder(
  settings: ToolbarSettings,
  context: ToolbarContext,
): string[] {
  const defaults = [
    ...toolbarGroups
      .filter((group) => group.contexts.includes(context))
      .map((group) => `builtin-${group.id}`),
    ...(context === "image" ? [] : settings.tools.map((tool) => tool.id)),
  ];
  const saved = settings.order?.[context] ?? [];
  return [
    ...new Set([...saved.filter((id) => defaults.includes(id)), ...defaults]),
  ];
}

export const defaultToolbarSettings: ToolbarSettings = {
  enabled: true,
  automatic: true,
  schemaVersion: 1,
  backendProfileId: "",
  showOnInputFocus: true,
  showOnImageHover: true,
  groups: {
    editable: [
      "rewrite",
      "grammar",
      "prompt",
      "write",
      "summarize",
      "translate",
      "dictionary",
      "dictation",
      "chat",
    ],
    selection: ["dictionary", "summarize", "translate", "chat", "prompt"],
    image: ["image", "chat"],
  },
  tools: [],
};

export type ToolbarSpeechState = {
  status: "idle" | "generating" | "playing";
  error?: string;
};
export interface ToolbarSelection {
  showAbove?: boolean;
  id: string;
  editable: boolean;
  editableContext?: boolean;
  nativeHistory?: boolean;
  canAddToChat?: boolean;
  canUsePrompt?: boolean;
  chatIcon?: ToolbarIcon;
  promptIcon?: ToolbarIcon;
  ttsEnabled?: boolean;
  translationLanguage?: string;
  summaryType?: string;
  summaryLength?: string;
  summaryFormat?: string;
  order?: string[];
  tools: Pick<
    ToolbarTool,
    "id" | "label" | "icon" | "hoverColor" | "instruction" | "options"
  >[];
}

export const customToolbarToolId = "custom-command";

export interface DesktopToolbarBridge {
  speak(id: string): Promise<void>;
  onSpeechState(callback: (state: ToolbarSpeechState) => void): () => void;
  addToChat(id: string): Promise<void>;
  selection(): Promise<ToolbarSelection | null>;
  rewrite(id: string, toolId: string, instruction?: string): Promise<string>;
  setCommandFocus(id: string, focused: boolean): Promise<void>;
  onChunk(callback: (chunk: string) => void): () => void;
  apply(
    id: string,
    action: "insert" | "undo" | "redo",
  ): Promise<{
    status:
      | "applied"
      | "unchanged"
      | "focus"
      | "clipboard"
      | "changed"
      | "unverified"
      | "unavailable";
    canContinue: boolean;
    clipboardRestored: boolean;
  }>;
  rebase(
    id: string,
  ): Promise<{ status: "ready" | "focus" | "changed" | "unavailable" }>;
  history(
    id: string,
  ): Promise<{
    history: "original" | "applied" | "undone";
    checked: boolean;
    changed: boolean;
  }>;
  copy(id: string): Promise<void>;
  resize(id: string, height: number): Promise<void>;
  dismiss(id: string): Promise<void>;
}

export type ToolbarRewriteRequest = {
  id: string;
  instruction: string;
  text: string;
  backendProfileId: string;
};
export type ToolbarRewriteEvent = {
  id: string;
  chunk?: string;
  result?: string;
  error?: string;
};
export interface DesktopToolbarHostBridge {
  sync(settings: ToolbarSettings): Promise<{ shortcutRegistered: boolean }>;
  onSpeech(
    callback: (request: { id: string; text: string; stop: boolean }) => void,
  ): () => void;
  publishSpeech(id: string, state: ToolbarSpeechState): void;
  onAddToChat(callback: (text: string) => void): () => void;
  onToggle(callback: () => void): () => void;
  onRewrite(callback: (request: ToolbarRewriteRequest) => void): () => void;
  onCancel(callback: (id: string) => void): () => void;
  publish(event: ToolbarRewriteEvent): void;
}

export function getToolbarContext(
  editable: boolean,
  image = false,
): ToolbarContext {
  return image ? "image" : editable ? "editable" : "selection";
}

export function getToolbarTools(
  settings: ToolbarSettings,
  context: ToolbarContext,
  desktop: boolean,
): ToolbarTool[] {
  const custom = settings.tools.filter(
    (tool) => tool.enabled && (tool.contexts ?? ["editable"]).includes(context),
  );
  if (!desktop) return custom;
  const builtins: Partial<Record<ToolbarGroup, ToolbarTool>> = {
    dictionary: {
      id: "builtin-dictionary",
      label: "Dictionary",
      icon: "book" as ToolbarIcon,
      instruction: "Define the selected text and give brief usage examples.",
      enabled: true,
      contexts: [context],
    },
    rewrite: {
      id: "builtin-rewrite",
      ...defaultRewriteTool,
      instruction:
        "Correct grammar, spelling and punctuation while preserving meaning.",
      enabled: true,
      contexts: [context],
    },
    grammar: {
      id: "builtin-grammar",
      label: "Fix grammar",
      icon: "grammar-fix",
      instruction:
        "Correct spelling, grammar and punctuation in the selected text. Preserve its meaning, tone and style. Return only the corrected text.",
      enabled: true,
      contexts: [context],
    },
    write: {
      id: "builtin-write",
      label: "Write",
      icon: "toolbar-write",
      instruction: "Continue the selected text naturally, preserving its tone.",
      enabled: true,
      contexts: [context],
    },
    summarize: {
      id: "builtin-summarize",
      label: "Summarize",
      icon: "note",
      instruction: `Summarize the selected text. Summary style: ${settings.summaryType || "tldr"}. Length: ${settings.summaryLength || "medium"}. Format: ${settings.summaryFormat || "plain-text"}.`,
      enabled: true,
      contexts: [context],
    },
    translate: {
      id: "builtin-translate",
      label: "Translate",
      icon: "globe",
      instruction: `Translate the selected text into ${settings.translationLanguage || "English"}. Return only the translation.`,
      enabled: true,
      contexts: [context],
    },
  };
  const result = [
    ...settings.groups[context].flatMap((group) =>
      builtins[group]
        ? [
            {
              ...builtins[group]!,
              icon:
                settings.builtinIcons?.[group] || toolbarBuiltinIcons[group],
              hoverColor: settings.hoverColors?.[group],
            },
          ]
        : [],
    ),
    ...custom,
  ];
  const order = getToolbarOrder(settings, context);
  return result.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}
