/**
 * Background Storage Service
 */

import storage from "../proxies/StorageServiceProxy";
import Logger from "../common/LoggerService";

type BackgroundData = {
  name: string;
  imageData: Blob;
  mimeType: string;
  isActive: boolean;
  metadata: Record<string, unknown>;
};

class BackgroundStorageService {
  private CATEGORY: string;
  private MAX_FILE_SIZE: number;
  private ALLOWED_TYPES: string[];

  constructor() {
    this.CATEGORY = "background";
    this.MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB max
    this.ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  }

  /**
   * Generate unique background ID
   */
  generateId(): string {
    return `bg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Validate image file
   */
  validateImage(file: File | null): { valid: boolean; error?: string } {
    if (!file) {
      return { valid: false, error: "No file provided" };
    }

    if (!this.ALLOWED_TYPES.includes(file.type)) {
      return {
        valid: false,
        error: "Invalid file type. Allowed: JPEG, PNG, WebP, GIF",
      };
    }

    if (file.size > this.MAX_FILE_SIZE) {
      return { valid: false, error: "File too large. Maximum size: 10MB" };
    }

    return { valid: true };
  }

  /**
   * Save a background image
   * @param {File} file - Image file
   * @param {string} name - Optional name for the background
   * @returns {Promise<string>} Background ID
   */
  async saveBackground(
    file: File,
    name: string | null = null,
  ): Promise<string> {
    try {
      const validation = this.validateImage(file);
      if (!validation.valid) {
        throw new Error(validation.error);
      }

      const id = this.generateId();
      const displayName = name || file.name.replace(/\.[^/.]+$/, "");

      // Read file as blob
      const imageBlob = file.slice(0, file.size, file.type);

      const data = {
        name: displayName,
        imageData: imageBlob,
        mimeType: file.type,
        isActive: false,
        metadata: {
          originalFileName: file.name,
          fileSize: file.size,
          uploadedAt: Date.now(),
        },
      };

      await storage.fileSave(id, data, this.CATEGORY);

      Logger.log(
        "BackgroundStorage",
        `Background saved: ${id} (${displayName})`,
      );
      return id;
    } catch (error) {
      Logger.error("BackgroundStorage", "Failed to save background:", error);
      throw error;
    }
  }

  /**
   * Get all backgrounds
   * @returns {Promise<Array>} List of backgrounds with metadata
   */
  async getBackgroundsList(): Promise<
    Array<{
      id: string;
      name: string;
      isActive: boolean;
      mimeType: string | undefined;
      metadata: Record<string, unknown>;
      previewUrl: string | null;
    }>
  > {
    try {
      const backgroundsObj = (await storage.filesGetByCategory(
        this.CATEGORY,
      )) as Record<string, Partial<BackgroundData>>;

      const backgrounds = Object.entries(backgroundsObj).map(
        ([fileId, data]) => ({
          id: fileId,
          name: data?.name || "Unnamed",
          isActive: data?.isActive || false,
          mimeType: data?.mimeType,
          metadata: data?.metadata || {},
          // Create object URL for preview
          previewUrl: data?.imageData
            ? URL.createObjectURL(data.imageData)
            : null,
        }),
      );

      Logger.log(
        "BackgroundStorage",
        `Found ${backgrounds.length} backgrounds`,
      );
      return backgrounds;
    } catch (error) {
      Logger.error(
        "BackgroundStorage",
        "Failed to get backgrounds list:",
        error,
      );
      return [];
    }
  }

  /**
   * Get a single background by ID
   * @param {string} id - Background ID
   * @returns {Promise<Object|null>} Background data
   */
  async getBackground(id: string): Promise<{
    id: string;
    name: string | undefined;
    isActive: boolean;
    mimeType: string | undefined;
    imageData: Blob | undefined;
    metadata: Record<string, unknown>;
  } | null> {
    try {
      const bg = (await storage.fileLoad(id)) as BackgroundData | null;
      if (!bg) return null;

      return {
        id,
        name: bg.name,
        isActive: bg.isActive || false,
        mimeType: bg.mimeType,
        imageData: bg.imageData,
        metadata: bg.metadata || {},
      };
    } catch (error) {
      Logger.error("BackgroundStorage", "Failed to get background:", error);
      return null;
    }
  }

  /**
   * Get the active background
   * @returns {Promise<Object|null>} Active background data with URL
   */
  async getActiveBackground(): Promise<{
    id: string;
    name: string | undefined;
    mimeType: string | undefined;
    imageUrl: string | null;
  } | null> {
    try {
      const entries = (await storage.filesGetMetadataByCategory(
        this.CATEGORY,
      )) as Record<string, { value?: Partial<BackgroundData> }>;
      const fileId = Object.keys(entries).find(
        (key) => entries[key]?.value?.isActive,
      );
      if (!fileId) return null;
      const data = await this.getBackground(fileId);
      if (!data) return null;
      return {
        id: fileId,
        name: data?.name,
        mimeType: data?.mimeType,
        imageUrl: data?.imageData ? URL.createObjectURL(data.imageData) : null,
      };
    } catch (error) {
      Logger.error(
        "BackgroundStorage",
        "Failed to get active background:",
        error,
      );
      return null;
    }
  }

  /**
   * Set a background as active (and deactivate others)
   * @param {string} id - Background ID to activate (null to clear)
   */
  async setActiveBackground(id: string | null): Promise<void> {
    try {
      const entries = (await storage.filesGetMetadataByCategory(
        this.CATEGORY,
      )) as Record<string, { value?: Partial<BackgroundData> }>;
      for (const [fileId, entry] of Object.entries(entries)) {
        const newIsActive = fileId === id;
        if (Boolean(entry.value?.isActive) !== newIsActive) {
          const data = (await storage.fileLoad(
            fileId,
          )) as BackgroundData | null;
          if (!data) continue;
          await storage.fileSave(
            fileId,
            {
              ...data,
              isActive: newIsActive,
            },
            this.CATEGORY,
          );
        }
      }

      Logger.log("BackgroundStorage", `Active background set: ${id || "none"}`);
    } catch (error) {
      Logger.error(
        "BackgroundStorage",
        "Failed to set active background:",
        error,
      );
      throw error;
    }
  }

  /**
   * Clear active background
   */
  async clearActiveBackground(): Promise<void> {
    await this.setActiveBackground(null);
  }

  /**
   * Delete a background
   * @param {string} id - Background ID
   */
  async deleteBackground(id: string): Promise<void> {
    try {
      await storage.fileRemove(id);
      Logger.log("BackgroundStorage", `Background deleted: ${id}`);
    } catch (error) {
      Logger.error("BackgroundStorage", "Failed to delete background:", error);
      throw error;
    }
  }

  /**
   * Update background name
   * @param {string} id - Background ID
   * @param {string} newName - New name
   */
  async updateBackgroundName(id: string, newName: string): Promise<void> {
    try {
      const bg = (await storage.fileLoad(id)) as BackgroundData | null;
      if (!bg) throw new Error("Background not found");

      await storage.fileSave(
        id,
        {
          ...bg,
          name: newName,
        },
        this.CATEGORY,
      );

      Logger.log(
        "BackgroundStorage",
        `Background renamed: ${id} -> ${newName}`,
      );
    } catch (error) {
      Logger.error(
        "BackgroundStorage",
        "Failed to update background name:",
        error,
      );
      throw error;
    }
  }
}

export const backgroundStorageService = new BackgroundStorageService();
export default backgroundStorageService;
