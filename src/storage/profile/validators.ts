type ConfigValidator = (data: unknown) => boolean;
export const CONFIG_VALIDATORS: Record<string, ConfigValidator> = {
  setupState: (data: unknown): boolean => {
    // setupState MUST have: setupCompleted, currentStep, completedSteps, setupData
    if (typeof data !== "object" || data === null) return false;

    const hasSetupFields =
      "setupCompleted" in data &&
      "currentStep" in data &&
      "completedSteps" in data;
    const hasUIConfigFields =
      "enableModelLoading" in data ||
      "enablePortraitMode" in data ||
      "theme" in data ||
      "position" in data ||
      "fpsLimit" in data;

    return hasSetupFields && !hasUIConfigFields;
  },

  uiConfig: (data: unknown): boolean => {
    // uiConfig MUST have: theme, position
    if (typeof data !== "object" || data === null) return false;

    const hasUIFields =
      "theme" in data || "position" in data || "enableModelLoading" in data;
    const hasSetupFields =
      "setupCompleted" in data ||
      "currentStep" in data ||
      "completedSteps" in data;

    return hasUIFields && !hasSetupFields;
  },

  aiConfig: (data: unknown): boolean => {
    // aiConfig MUST have: provider
    if (typeof data !== "object" || data === null) return false;

    const hasAIFields =
      "provider" in data ||
      "chromeAi" in data ||
      "openai" in data ||
      "ollama" in data;
    const hasSetupFields = "setupCompleted" in data || "currentStep" in data;
    const hasUIFields = "theme" in data || "position" in data;

    return hasAIFields && !hasSetupFields && !hasUIFields;
  },

  ttsConfig: (data: unknown): boolean => {
    // ttsConfig MUST have: enabled, provider
    if (typeof data !== "object" || data === null) return false;

    const hasTTSFields = "enabled" in data && "provider" in data;
    const hasSetupFields = "setupCompleted" in data || "currentStep" in data;

    return hasTTSFields && !hasSetupFields;
  },

  sttConfig: (data: unknown): boolean => {
    // sttConfig MUST have provider-specific fields
    if (typeof data !== "object" || data === null) return false;

    const hasSTTFields =
      "chromeAi" in data || "openai" in data || "recordingFormat" in data;
    const hasSetupFields = "setupCompleted" in data || "currentStep" in data;

    return hasSTTFields && !hasSetupFields;
  },
};
