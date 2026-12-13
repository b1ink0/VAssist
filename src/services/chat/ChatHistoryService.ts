/**
 * Chat History Service
 *
 * Manages persistent chat history storage and retrieval.
 * Works seamlessly in both dev and extension modes via StorageServiceProxy.
 *
 * Features:
 * - Save and load chats with message tree structure
 * - Store associated media (images, audio files)
 * - Generate meaningful chat titles using LLM
 * - Search and filter chats
 * - Support for temporary chats (not saved)
 * - Paginated retrieval for infinite scroll
 */

import type { AttachmentWrite } from "../../storage/sqlite/protocol";
import { ChatConflict } from "../../storage/chat/Conflict";
import storageServiceProxy from "../proxies/StorageServiceProxy";
import type AIServiceProxy from "../proxies/AIServiceProxy";
import type { ChatService as ChatServiceInstance } from "./ChatService";
import Logger from "../common/LoggerService";

type AttachmentBatch = AttachmentWrite & { ids: string[] };

type ChatMessage = {
  id?: string;
  role?: string;
  content?: string;
  images?: Array<string | Blob>;
  audios?: Array<string | Blob>;
  imageFileIds?: string[];
  audioFileIds?: string[];
};

type TreeNode = {
  id?: string;
  images?: Array<string | Blob>;
  audios?: Array<string | Blob>;
  imageFileIds?: string[];
  audioFileIds?: string[];
  branches?: TreeNode[];
  content?: string | null;
};

type TreeData = {
  tree?: TreeNode;
  activePath?: string[];
  version?: number;
};

type ChatRecord = {
  chatId: string;
  title: string;
  chatService: TreeData | null;
  messages: ChatMessage[];
  messageCount: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  messageTree?: TreeData;
  chatServiceData?: TreeData;
  [key: string]: unknown;
};

type Capture = ReturnType<ChatServiceInstance["captureChanges"]>;
type WorkingTree = {
  record: ChatRecord;
  token: symbol;
  nodes: Map<string, TreeNode>;
};

type SaveChatInput = {
  deferTitle?: boolean;
  chatId?: string;
  chatService?: {
    captureChanges?: ChatServiceInstance["captureChanges"];
    exportTree: () => TreeData;
    getMessages: () => ChatMessage[];
  } | null;
  messages?: ChatMessage[];
  title?: string;
  isTemp?: boolean;
  metadata?: Record<string, unknown>;
};

interface ChatHistoryServiceDependencies {
  storageProxy?: typeof storageServiceProxy;
  aiService?: typeof AIServiceProxy;
  chatService?: ChatServiceInstance;
}

// Keep the persisted tree format, but avoid recursion and cloning the whole
// branch chain through the JS serializer. Blobs and strings are immutable.
function snapshotTree(data: TreeData): TreeData {
  const { tree, ...metadata } = data;
  const copy = structuredClone(metadata);
  if (!tree) return copy;
  const root: TreeNode = {};
  const pending = [{ source: tree, target: root }];
  const seen = new Set<TreeNode>();
  while (pending.length) {
    const { source, target } = pending.pop()!;
    if (seen.has(source)) throw new Error("Invalid repeated chat node");
    seen.add(source);
    const { branches, ...fields } = source;
    Object.assign(target, structuredClone(fields));
    if (branches) {
      target.branches = branches.map((child) => {
        const branch: TreeNode = {};
        pending.push({ source: child, target: branch });
        return branch;
      });
    }
  }
  return { ...copy, tree: root };
}

function* chatNodes(chat: ChatRecord): Generator<TreeNode> {
  const seen = new Set<TreeNode>();
  const pending: TreeNode[] = [...(chat.messages ?? [])];
  if (chat.chatService?.tree) pending.push(chat.chatService.tree);
  if (chat.messageTree?.tree) pending.push(chat.messageTree.tree);
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    yield node;
    for (const child of node.branches ?? []) pending.push(child);
  }
}

function mediaIds(chat: ChatRecord): Set<string> {
  const ids = new Set<string>();
  for (const node of chatNodes(chat)) {
    for (const id of node.imageFileIds ?? []) ids.add(id);
    for (const id of node.audioFileIds ?? []) ids.add(id);
  }
  return ids;
}

export class ChatHistoryService {
  private readonly saves = new Map<string, Promise<unknown>>();

  private async writeChat<T>(id: string, write: () => Promise<T>): Promise<T> {
    const previous = this.saves.get(id) ?? Promise.resolve();
    const task = previous.then(write, write);
    this.saves.set(id, task);
    try {
      return await task;
    } finally {
      if (this.saves.get(id) === task) this.saves.delete(id);
    }
  }
  private working: WorkingTree | undefined;

  private evict(chatId: string) {
    if (this.working?.record.chatId === chatId) this.working = undefined;
    this.cache.chats.delete(chatId);
  }
  private cache: {
    chats: Map<string, ChatRecord>;
  };
  private storageProxy: typeof storageServiceProxy;
  private aiService: typeof AIServiceProxy | undefined;

  constructor(dependencies: ChatHistoryServiceDependencies = {}) {
    this.cache = {
      chats: new Map(), // Cache for loaded chats
    };
    this.storageProxy = dependencies.storageProxy ?? storageServiceProxy;
    // Use proxy in extension mode, direct service in dev mode
    this.aiService = dependencies.aiService;
  }

  /**
   * Generate a unique chat ID
   */
  generateChatId(): string {
    return `chat_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Save a chat with all associated data
   * @param {Object} chatData - { chatId, chatService?, messages?, title?, isTemp?, metadata? }
   * @returns {Promise<string>} chatId
   */
  async saveChat(chatData: SaveChatInput): Promise<string> {
    const chatId = chatData.chatId ?? this.generateChatId();
    if (chatData.isTemp) return chatId;
    const service = chatData.chatService;
    const base =
      !this.saves.has(chatId) &&
      this.working?.record === this.cache.chats.get(chatId)
        ? this.working
        : undefined;
    const capture = service?.captureChanges?.(base?.token);
    const exported = service?.exportTree();
    const tree = exported
      ? capture?.changes && base
        ? {
            ...exported,
            tree: base.record.chatService!.tree!,
            activePath: [...(exported.activePath ?? [])],
          }
        : snapshotTree(exported)
      : null;
    const messages =
      tree && service
        ? capture
          ? capture.firstUser === undefined
            ? []
            : [{ role: "user", content: capture.firstUser }]
          : service.getMessages().map(({ role, content }) => ({
              role: role ?? "",
              content: content ?? "",
            }))
        : structuredClone(chatData.messages ?? []);
    return this.writeChat(chatId, () =>
      this.saveChatSnapshot({
        chatId,
        title: chatData.title,
        deferTitle: chatData.deferTitle === true,
        metadata: chatData.metadata ?? {},
        treeData: tree,
        finalMessages: messages,
        capture,
        base,
      }),
    );
  }

  private async saveChatSnapshot({
    chatId,
    title,
    deferTitle,
    metadata,
    treeData,
    finalMessages,
    capture,
    base,
  }: {
    chatId: string;
    title: string | undefined;
    deferTitle: boolean;
    metadata: Record<string, unknown>;
    treeData: TreeData | null;
    finalMessages: ChatMessage[];
    capture: Capture | undefined;
    base: WorkingTree | undefined;
  }): Promise<string> {
    const ids: string[] = [];
    const trackChanges =
      capture && (await this.storageProxy.chatSupportsChanges?.());
    try {
      // Generate title if not provided AND not already in cache
      let finalTitle = title;
      const cachedChat = this.cache.chats.get(chatId);

      if (
        cachedChat &&
        cachedChat.title &&
        cachedChat.title !== "Untitled Chat"
      ) {
        finalTitle = cachedChat.title;
      } else if (deferTitle) {
        finalTitle = title || "Untitled Chat";
      } else if (!finalTitle || finalTitle === "Untitled Chat") {
        Logger.log("ChatHistoryService", "Generating title for chat:", chatId);
        finalTitle = await this._generateTitleFromMessages(finalMessages);
      }

      const staged = { chat: chatId, operation: crypto.randomUUID(), ids };
      // Process and save media files (works with both tree nodes and flat messages)
      let processedTree = treeData;
      let changedNodes: TreeNode[] | undefined;
      if (capture?.changes && base && treeData) {
        if (cachedChat !== base.record) throw new ChatConflict();
        changedNodes = await this.applyChanges(
          capture.changes,
          base.nodes,
          staged,
        );
      } else if (treeData) {
        processedTree = await this._processTreeForSave(
          treeData,
          cachedChat?.chatService?.tree,
          staged,
        );
      }
      const processedMessages = !treeData
        ? await this._processMessagesForSave(finalMessages, staged)
        : [];

      // Prepare chat data for storage
      const chatRecord: ChatRecord = {
        chatId,
        title: finalTitle,
        chatService: processedTree,
        messages: processedMessages,
        messageCount: capture?.count ?? finalMessages.length,
        metadata: {
          ...metadata,
          charCount:
            capture?.characters ??
            finalMessages.reduce(
              (sum: number, msg: ChatMessage) =>
                sum + (msg.content?.length || 0),
              0,
            ),
          hasTree: !!processedTree,
          writeId: staged.operation,
        },
        createdAt: cachedChat?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Save to storage via proxy (works in both modes)
      // Once the write is dispatched a lost acknowledgment can hide a successful commit.
      try {
        const expected = cachedChat?.metadata?.writeId;
        const result = await this.storageProxy.chatSave(
          chatId,
          chatRecord,
          typeof expected === "string" ? expected : null,
          changedNodes,
        );
        if (result === false)
          throw new Error("Chat storage rejected the write");
      } catch (error) {
        this.evict(chatId);
        if (error instanceof ChatConflict) throw error;
        // A lost reply can hide a committed write. Leave its files intact.
        ids.length = 0;
        const latest = (await this.storageProxy
          .chatLoad(chatId)
          .catch(() => null)) as ChatRecord | null;
        if (latest?.metadata?.writeId !== chatRecord.metadata.writeId) {
          // A failed draft must not turn the terminal save into a new-chat insert.
          // Restore only the verified prior head, never another writer's revision.
          if (
            latest &&
            cachedChat &&
            latest.metadata?.writeId === cachedChat.metadata?.writeId
          )
            this.cache.chats.set(chatId, latest);
          throw error;
        }
      }

      this.cache.chats.set(chatId, chatRecord);
      if (capture && processedTree?.tree && trackChanges) {
        const nodes =
          changedNodes && base ? base.nodes : new Map<string, TreeNode>();
        if (!changedNodes)
          for (const node of chatNodes(chatRecord))
            if (node.id) nodes.set(node.id, node);
        this.working = { record: chatRecord, token: capture.token, nodes };
      }

      Logger.log(
        "ChatHistoryService",
        "Chat saved:",
        chatId,
        "with title:",
        finalTitle,
        "Tree:",
        !!processedTree,
      );
      return chatId;
    } catch (error) {
      await Promise.allSettled(
        ids.map((id) => this.storageProxy.fileRemove(id)),
      );
      Logger.error("ChatHistoryService", "Failed to save chat:", error);
      throw error;
    }
  }

  // Mutate only the private working snapshot, inside the per-chat write queue.
  // All media writes and link checks finish before previous node objects change.
  private async applyChanges(
    changes: NonNullable<Capture["changes"]>,
    nodes: Map<string, TreeNode>,
    staged: AttachmentBatch,
  ) {
    const additions = new Map<string, TreeNode>();
    for (const { fields } of changes) {
      const previous = nodes.get(fields.id);
      await this._processNodeForSave(fields, previous, staged);
      if (!previous) additions.set(fields.id, {});
    }
    const updates = changes.map(({ fields, children }) => ({
      target: nodes.get(fields.id) ?? additions.get(fields.id)!,
      fields,
      branches: children.map((id) => {
        const child = nodes.get(id) ?? additions.get(id);
        if (!child) throw Error("Missing saved chat branch");
        return child;
      }),
    }));
    for (const [id, node] of additions) nodes.set(id, node);
    for (const { target, fields, branches } of updates) {
      for (const key of Object.keys(target))
        Reflect.deleteProperty(target, key);
      Object.assign(target, fields, { branches });
    }
    return updates.map(({ target }) => target);
  }

  /**
   * Process message tree and save associated media files
   * @private
   */
  async _processTreeForSave(
    treeData: TreeData | null,
    previous: TreeNode | undefined,
    staged: AttachmentBatch,
  ): Promise<TreeData | null> {
    if (!treeData || !treeData.tree) return null;

    // The caller owns an isolated snapshot. Touch only nodes with media.
    const pending: Array<[TreeNode, TreeNode | undefined]> = [
      [treeData.tree, previous],
    ];
    while (pending.length) {
      const [node, old] = pending.pop()!;
      const saved = node.id && node.id === old?.id ? old : undefined;
      if (
        node.images?.length ||
        node.audios?.length ||
        saved?.imageFileIds?.length ||
        saved?.audioFileIds?.length
      )
        await this._processNodeForSave(node, saved, staged);
      if (node.branches) {
        for (let i = node.branches.length - 1; i >= 0; i--)
          pending.push([node.branches[i]!, saved?.branches?.[i]]);
      }
    }
    return treeData;
  }

  /**
   * Save media on an isolated node
   * @private
   */
  async _processNodeForSave(
    node: TreeNode,
    previous: TreeNode | undefined,
    staged: AttachmentBatch,
  ): Promise<void> {
    // Edits append a new sibling with its own ID. Existing nodes keep their attachments.
    const saved = node.id && node.id === previous?.id ? previous : undefined;
    const result = node;
    if (saved?.imageFileIds?.length) {
      result.imageFileIds = [...saved.imageFileIds];
      delete result.images;
    }
    if (saved?.audioFileIds?.length) {
      result.audioFileIds = [...saved.audioFileIds];
      delete result.audios;
    }
    if (result.images?.length) {
      result.imageFileIds = [];
      for (const image of result.images) {
        result.imageFileIds.push(
          await this._saveMediaFile(
            image,
            "image",
            `${node.id}_img_${result.imageFileIds.length}`,
            staged,
          ),
        );
        staged.ids.push(result.imageFileIds[result.imageFileIds.length - 1]!);
      }
      delete result.images;
    }
    if (result.audios?.length) {
      result.audioFileIds = [];
      for (const audio of result.audios) {
        result.audioFileIds.push(
          await this._saveMediaFile(
            audio,
            "audio",
            `${node.id}_audio_${result.audioFileIds.length}`,
            staged,
          ),
        );
        staged.ids.push(result.audioFileIds[result.audioFileIds.length - 1]!);
      }
      delete result.audios;
    }
  }

  async _processMessagesForSave(
    messages: ChatMessage[],
    staged: AttachmentBatch,
  ): Promise<ChatMessage[]> {
    for (const message of messages) {
      await this._processNodeForSave(message, undefined, staged);
    }
    return messages;
  }

  /**
   * Save a media file (image or audio) to storage
   * @private
   */
  async _saveMediaFile(
    dataUrl: string | Blob,
    type: "image" | "audio",
    fileId: string,
    { chat, operation }: AttachmentWrite,
  ): Promise<string> {
    try {
      // Convert data URL to blob if needed
      let data = dataUrl;
      if (typeof dataUrl === "string" && dataUrl.startsWith("data:")) {
        data = await this._dataUrlToBlob(dataUrl);
      }

      // Save to files storage with metadata via proxy
      const fullFileId = `${type}_${fileId}_${crypto.randomUUID()}`;
      const stored = await this.storageProxy.fileSave(
        fullFileId,
        {
          data,
          type,
          size: typeof data === "string" ? data.length : data.size,
          savedAt: new Date().toISOString(),
        },
        type,
        { chat, operation },
      );

      if (stored === false)
        throw new Error("Attachment storage rejected the write");
      Logger.log("ChatHistoryService", "Media file saved:", fullFileId);
      return fullFileId;
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to save media file:", error);
      throw error;
    }
  }

  /**
   * Convert data URL to Blob
   * @private
   */
  async _dataUrlToBlob(dataUrl: string): Promise<Blob> {
    const response = await fetch(dataUrl);
    return await response.blob();
  }

  /**
   * Load a chat by ID
   * @param {string} chatId
   * @returns {Promise<Object>} chat data with tree/messages and media restored
   */
  async loadChat(chatId: string): Promise<ChatRecord> {
    try {
      await this.saves.get(chatId);
      // Check cache first
      if (this.cache.chats.has(chatId)) {
        const cached = this.cache.chats.get(chatId);
        if (cached) {
          return await this._restoreMediaInChat(cached);
        }
      }

      // Load from storage via proxy
      const chatData = (await this.storageProxy.chatLoad(
        chatId,
      )) as ChatRecord | null;
      if (!chatData) {
        throw new Error(`Chat not found: ${chatId}`);
      }

      if (!this.saves.has(chatId) && !this.cache.chats.has(chatId)) {
        this.cache.chats.set(chatId, chatData);
      }
      const restoredChat = await this._restoreMediaInChat(chatData);

      Logger.log(
        "ChatHistoryService",
        `Chat loaded: ${chatId}. Has tree: ${String(!!chatData.chatService)}`,
      );
      return restoredChat;
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to load chat:", error);
      throw error;
    }
  }

  /**
   * Restore media files in chat (supports both tree and flat messages)
   * @private
   */
  async _restoreMediaInChat(chatData: ChatRecord): Promise<ChatRecord> {
    const restored: ChatRecord = { ...chatData };

    const tree = restored.chatService ?? restored.messageTree;
    if (tree?.tree) {
      const snapshot = snapshotTree(tree);
      const pending = [snapshot.tree!];
      while (pending.length) {
        const node = pending.pop()!;
        if (node.imageFileIds?.length || node.audioFileIds?.length)
          await this._restoreNodeMedia(node);
        for (const child of node.branches ?? []) pending.push(child);
      }
      restored.chatService = snapshot;
      restored.chatServiceData = snapshot;
    }

    // Restore flat messages (backward compatibility)
    if (restored.messages && restored.messages.length > 0) {
      restored.messages = await this._restoreMessagesMedia(restored.messages);
      Logger.log("ChatHistoryService", "Restored flat messages");
    }

    return restored;
  }

  /**
   * Restore media on a detached snapshot node
   * @private
   */
  async _restoreNodeMedia(node: TreeNode): Promise<TreeNode> {
    const restored = node;

    // Restore images
    if (node.imageFileIds && node.imageFileIds.length > 0) {
      restored.images = [];
      for (const fileId of node.imageFileIds) {
        try {
          const fileData = (await this.storageProxy.fileLoad(fileId)) as {
            data?: string | Blob;
          } | null;
          if (fileData && fileData.data) {
            const imageUrl =
              fileData.data instanceof Blob
                ? await this._blobToDataUrl(fileData.data)
                : fileData.data;
            restored.images.push(imageUrl);
          }
        } catch (error) {
          Logger.warn(
            "ChatHistoryService",
            "Failed to restore image:",
            fileId,
            error,
          );
        }
      }
      delete restored.imageFileIds;
    }

    // Restore audios
    if (node.audioFileIds && node.audioFileIds.length > 0) {
      restored.audios = [];
      for (const fileId of node.audioFileIds) {
        try {
          const fileData = (await this.storageProxy.fileLoad(fileId)) as {
            data?: string | Blob;
          } | null;
          if (fileData && fileData.data) {
            const audioUrl =
              fileData.data instanceof Blob
                ? await this._blobToDataUrl(fileData.data)
                : fileData.data;
            restored.audios.push(audioUrl);
          }
        } catch (error) {
          Logger.warn(
            "ChatHistoryService",
            "Failed to restore audio:",
            fileId,
            error,
          );
        }
      }
      delete restored.audioFileIds;
    }

    return restored;
  }

  /**
   * Restore media files in flat messages array
   * @private
   */
  async _restoreMessagesMedia(messages: ChatMessage[]): Promise<ChatMessage[]> {
    const restored: ChatMessage[] = [];

    for (const msg of messages) {
      const restoredMsg = { ...msg };

      // Restore images
      if (msg.imageFileIds && msg.imageFileIds.length > 0) {
        restoredMsg.images = [];
        for (const fileId of msg.imageFileIds) {
          try {
            const fileData = (await this.storageProxy.fileLoad(fileId)) as {
              data?: string | Blob;
            } | null;
            if (fileData && fileData.data) {
              const imageUrl =
                fileData.data instanceof Blob
                  ? await this._blobToDataUrl(fileData.data)
                  : fileData.data;
              restoredMsg.images.push(imageUrl);
            }
          } catch (error) {
            Logger.warn(
              "ChatHistoryService",
              "Failed to restore image:",
              fileId,
              error,
            );
          }
        }
        delete restoredMsg.imageFileIds;
      }

      // Restore audios
      if (msg.audioFileIds && msg.audioFileIds.length > 0) {
        restoredMsg.audios = [];
        for (const fileId of msg.audioFileIds) {
          try {
            const fileData = (await this.storageProxy.fileLoad(fileId)) as {
              data?: string | Blob;
            } | null;
            if (fileData && fileData.data) {
              const audioUrl =
                fileData.data instanceof Blob
                  ? await this._blobToDataUrl(fileData.data)
                  : fileData.data;
              restoredMsg.audios.push(audioUrl);
            }
          } catch (error) {
            Logger.warn(
              "ChatHistoryService",
              "Failed to restore audio:",
              fileId,
              error,
            );
          }
        }
        delete restoredMsg.audioFileIds;
      }

      restored.push(restoredMsg);
    }

    return restored;
  }

  /**
   * Update a chat's title
   * @param {string} chatId - Chat ID to update
   * @param {string} newTitle - New title for the chat
   * @returns {Promise<void>}
   */
  async updateChatTitle(chatId: string, newTitle: string): Promise<void> {
    return this.writeChat(chatId, () =>
      this.renameChatRecord(chatId, newTitle),
    );
  }

  private async renameChatRecord(
    chatId: string,
    newTitle: string,
  ): Promise<void> {
    try {
      // Load existing chat
      const chatData = (await this.storageProxy.chatLoad(
        chatId,
      )) as ChatRecord | null;
      if (!chatData) {
        throw new Error(`Chat not found: ${chatId}`);
      }

      const cached = this.cache.chats.get(chatId);
      if (cached && cached.metadata?.writeId !== chatData.metadata?.writeId) {
        this.evict(chatId);
        throw new ChatConflict();
      }
      // Update title
      chatData.title = newTitle.trim().substring(0, 100); // Limit to 100 chars
      chatData.updatedAt = new Date().toISOString();

      // Save back to storage
      const previous = chatData.metadata?.writeId;
      chatData.metadata = {
        ...chatData.metadata,
        writeId: crypto.randomUUID(),
      };
      await this.storageProxy.chatSave(
        chatId,
        chatData,
        typeof previous === "string" ? previous : null,
      );

      this.cache.chats.set(chatId, chatData);

      Logger.log("ChatHistoryService", "Chat title updated:", chatId, newTitle);
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to update chat title:", error);
      throw error;
    }
  }

  /**
   * Convert Blob to Data URL
   * @private
   */
  async _blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          resolve(reader.result);
          return;
        }
        reject(new Error("Failed to convert blob to data URL"));
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Delete a chat and all associated media files
   * @param {string} chatId
   */
  async deleteChat(chatId: string): Promise<void> {
    return this.writeChat(chatId, () => this.deleteChatRecord(chatId));
  }

  private async deleteChatRecord(chatId: string): Promise<void> {
    try {
      if (await this.storageProxy.chatOwnsAttachments?.()) {
        await this.storageProxy.chatRemove(chatId);
        this.evict(chatId);
        return;
      }
      // Stores without an ownership index still need to check shared media.
      const chatData = (await this.storageProxy.chatLoad(
        chatId,
      )) as ChatRecord | null;

      const removable = chatData ? mediaIds(chatData) : new Set<string>();
      if (removable.size) {
        const records = (await this.storageProxy.chatGetAll()) as Record<
          string,
          ChatRecord
        >;
        for (const [id, record] of Object.entries(records)) {
          if (id === chatId) continue;
          for (const shared of mediaIds(record)) removable.delete(shared);
        }
      }
      await this.storageProxy.chatRemove(chatId);
      await this.removeMedia(removable);

      // Remove from cache
      this.evict(chatId);

      Logger.log("ChatHistoryService", "Chat deleted:", chatId);
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to delete chat:", error);
      throw error;
    }
  }

  private async removeMedia(ids: Set<string>) {
    for (const id of ids) {
      try {
        await this.storageProxy.fileRemove(id);
      } catch (error) {
        Logger.warn(
          "ChatHistoryService",
          "Failed to remove attachment",
          id,
          error,
        );
      }
    }
  }

  async getHistoryPage(limit: number, offset = 0) {
    const page = await this.storageProxy.chatHistoryPage?.(limit, offset);
    return (
      (page as
        | Pick<
            ChatRecord,
            | "chatId"
            | "title"
            | "messageCount"
            | "createdAt"
            | "updatedAt"
            | "metadata"
          >[]
        | undefined) ?? this.getAllChats(limit, offset)
    );
  }

  /**
   * Get all chats with pagination
   * @param {number} limit - max items per page
   * @param {number} offset - items to skip
   * @returns {Promise<Array>} sorted by updatedAt (newest first)
   */
  async getAllChats(limit = 20, offset = 0): Promise<ChatRecord[]> {
    try {
      const allChats = (await this.storageProxy.chatGetAll()) as Record<
        string,
        ChatRecord
      >;

      // Convert to array and sort by updatedAt (newest first)
      const chatsArray = Object.values(allChats).sort(
        (a: ChatRecord, b: ChatRecord) => {
          const timeA = new Date(a.updatedAt || a.createdAt).getTime();
          const timeB = new Date(b.updatedAt || b.createdAt).getTime();
          return timeB - timeA; // Descending order
        },
      );

      // Apply pagination
      const paginated = chatsArray.slice(offset, offset + limit);

      Logger.log(
        "ChatHistoryService",
        `Retrieved ${paginated.length} chats (limit: ${limit}, offset: ${offset})`,
      );
      return paginated;
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to get all chats:", error);
      throw error;
    }
  }

  /**
   * Search chats by title or message content
   * @param {string} query - search term
   * @returns {Promise<Array>} matching chats sorted by relevance
   */
  async searchChats(query: string): Promise<ChatRecord[]> {
    try {
      if (!query || query.trim() === "") {
        return await this.getAllChats(100);
      }

      const lowerQuery = query.toLowerCase();
      const allChats = (await this.storageProxy.chatGetAll()) as Record<
        string,
        ChatRecord
      >;

      const results = Object.values(allChats)
        .filter((chat: ChatRecord) => {
          // Search in title
          if (chat.title?.toLowerCase().includes(lowerQuery)) {
            return true;
          }

          for (const node of chatNodes(chat)) {
            if (
              typeof node.content === "string" &&
              node.content.toLowerCase().includes(lowerQuery)
            )
              return true;
          }
          return false;
        })
        .sort((a: ChatRecord, b: ChatRecord) => {
          const timeA = new Date(a.updatedAt || a.createdAt).getTime();
          const timeB = new Date(b.updatedAt || b.createdAt).getTime();
          return timeB - timeA;
        });

      Logger.log(
        "ChatHistoryService",
        `Found ${results.length} chats matching: "${query}"`,
      );
      return results;
    } catch (error) {
      Logger.error("ChatHistoryService", "Search failed:", error);
      throw error;
    }
  }

  /**
   * Check if a chat is temporary
   * @param {string} chatId
   * @returns {Promise<boolean>}
   */
  async isTempChat(chatId: string): Promise<boolean> {
    try {
      const tempChats = (await this.storageProxy.dataGetByCategory(
        "tempChats",
      )) as Record<string, boolean> | null;
      return !!(tempChats && tempChats[chatId] === true);
    } catch (error) {
      Logger.error(
        "ChatHistoryService",
        "Failed to check temp chat status:",
        error,
      );
      return false;
    }
  }

  /**
   * Mark a chat as temporary (won't be saved)
   * @param {string} chatId
   * @param {boolean} isTemp
   */
  async markAsTempChat(chatId: string, isTemp = true): Promise<void> {
    try {
      if (isTemp) {
        await this.storageProxy.dataSave(chatId, true, "tempChats");
        Logger.log("ChatHistoryService", "Chat marked as temporary:", chatId);
      } else {
        await this.storageProxy.dataRemove(chatId);
        Logger.log("ChatHistoryService", "Chat unmarked as temporary:", chatId);
      }
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to mark temp chat:", error);
      throw error;
    }
  }

  /**
   * Generate a meaningful chat title from messages
   * Uses LLM to create a short, descriptive title
   * Fallback to truncated first message if generation fails
   * @private
   */
  async _generateTitleFromMessages(messages: ChatMessage[]): Promise<string> {
    try {
      if (!messages || messages.length === 0) {
        return "New Chat";
      }

      // Find first user message
      const firstUserMsg = messages.find(
        (msg: ChatMessage) => msg.role === "user",
      );
      if (!firstUserMsg) {
        return "New Chat";
      }

      // Try to generate title using LLM
      try {
        // Use a timeout to avoid hanging
        const titlePromise = (async () => {
          const prompt = `Generate a very short title (max 50 characters) for this chat based on the first user message. Only return the title, nothing else.

User message: "${firstUserMsg.content}"

/no_think`;

          Logger.log(
            "ChatHistoryService",
            "Sending prompt to AIService for title generation",
          );
          const ai =
            this.aiService ??
            (await import("../proxies/AIServiceProxy")).default;
          const response = await ai.sendMessage(
            [{ role: "user", content: prompt }],
            null,
            { disableRouting: true },
          ); // Disable routing for title generation
          Logger.log("ChatHistoryService", "AIService response:", response);
          return response;
        })();

        // Wait with a 5 second timeout
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Title generation timeout")), 5000),
        );

        const response = (await Promise.race([
          titlePromise,
          timeoutPromise,
        ])) as {
          success?: boolean;
          response?: string;
        };

        if (response?.success && response?.response) {
          const title = response.response.trim().substring(0, 50);
          Logger.log("ChatHistoryService", "Generated title:", title);
          return title;
        } else {
          Logger.warn(
            "ChatHistoryService",
            `LLM returned no text: ${JSON.stringify(response)}`,
          );
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        Logger.warn(
          "ChatHistoryService",
          "LLM title generation failed, using fallback:",
          errorMessage,
        );
      }

      // Fallback: use truncated first message
      const fallbackTitle = (firstUserMsg.content ?? "")
        .substring(0, 50)
        .trim();
      Logger.log("ChatHistoryService", "Using fallback title:", fallbackTitle);
      return fallbackTitle || "New Chat";
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to generate title:", error);
      return "New Chat";
    }
  }

  /**
   * Get chat count
   * @returns {Promise<number>}
   */
  async getChatCount(): Promise<number> {
    try {
      const allChats = (await this.storageProxy.chatGetAll()) as Record<
        string,
        ChatRecord
      >;
      return Object.keys(allChats).length;
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to get chat count:", error);
      return 0;
    }
  }

  /**
   * Clear all chats and their attachments
   * Warning: This is destructive and cannot be undone
   */
  async clearAll(): Promise<void> {
    try {
      Logger.warn(
        "ChatHistoryService",
        "Clearing all chats and their attachments...",
      );
      const removable = new Set<string>();
      if (!(await this.storageProxy.chatOwnsAttachments?.())) {
        const records = (await this.storageProxy.chatGetAll()) as Record<
          string,
          ChatRecord
        >;
        for (const record of Object.values(records))
          for (const id of mediaIds(record)) removable.add(id);
      }
      await this.storageProxy.chatClear();
      await this.removeMedia(removable);
      this.working = undefined;
      this.cache.chats.clear();
      Logger.log("ChatHistoryService", "All chats cleared");
    } catch (error) {
      Logger.error("ChatHistoryService", "Failed to clear all chats:", error);
      throw error;
    }
  }

  /**
   * Clear cache (for memory management)
   */
  clearCache() {
    this.working = undefined;
    this.cache.chats.clear();
  }
}

// Create singleton instance
export const chatHistoryService = new ChatHistoryService();

export default chatHistoryService;
