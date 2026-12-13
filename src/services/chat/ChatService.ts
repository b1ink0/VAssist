/**
 * ChatService - chat conversation management
 */

import type { ContextUsage } from "../../types/contextUsage";
import Logger from "../common/LoggerService";

export type ChatRole = "system" | "user" | "assistant";
export type ChatAttachment = string | Blob | File;

export type GenerationKind = "text" | "voice" | "edit" | "regenerate";
export type GenerationOutcome =
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";
export interface GenerationAttempt {
  id: string;
  kind: GenerationKind;
  startedAt: number;
  status: "accepted" | GenerationOutcome;
  endedAt?: number;
  replyId?: string;
}

export interface ChatNode {
  generations?: GenerationAttempt[];
  id: string;
  parentId: string | null;
  content: string | null;
  role: ChatRole;
  branches: ChatNode[];
  currentBranchIndex: number;
  timestamp: number;
  images?: ChatAttachment[];
  audios?: ChatAttachment[];
  thinking?: string;
  contextUsage?: ContextUsage | undefined;
  imageFileIds?: string[];
  audioFileIds?: string[];
  responseState?: "draft" | "failed" | "cancelled" | "interrupted";
  isEdit?: boolean;
  originalId?: string;
}

interface BranchInfo {
  currentIndex: number;
  totalBranches: number;
  parentId: string;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface FlatChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  images: ChatAttachment[];
  audios: ChatAttachment[];
  imageFileIds: string[];
  audioFileIds: string[];
  thinking?: string;
  contextUsage?: ContextUsage | undefined;
  timestamp: number;
  parentId: string | null;
  branchInfo: BranchInfo | null;
}

export interface ExportedChatTree {
  tree: ChatNode;
  activePath: string[];
  version: number;
}

export type ChatMessageInput = {
  role: ChatRole;
  content: string;
  images?: ChatAttachment[];
  audios?: ChatAttachment[];
};

type ImportTreeData = {
  tree?: ChatNode | object;
  activePath?: string[];
  version?: number;
  [key: string]: unknown;
};

export class ChatService {
  private tree: ChatNode;
  private nodes = new Map<string, ChatNode>();
  private activePath: string[];
  private maxMessages: number;
  private checkpoint = Symbol();
  private readonly changed = new Set<ChatNode>();

  // A missed, failed or reordered snapshot invalidates the previous token.
  captureChanges(previous?: symbol) {
    const incremental = previous === this.checkpoint;
    const changes = incremental
      ? Array.from(this.changed, ({ branches, ...fields }) => ({
          fields: structuredClone(fields),
          children: branches.map((child) => child.id),
        }))
      : undefined;
    this.changed.clear();
    this.checkpoint = Symbol();
    let count = 0;
    let characters = 0;
    let firstUser: string | undefined;
    for (const id of this.activePath) {
      const node = this.nodes.get(id);
      if (!node || node.role === "system") continue;
      count++;
      characters += node.content?.length ?? 0;
      if (node.role === "user") firstUser ??= node.content ?? "";
    }
    return { token: this.checkpoint, changes, count, characters, firstUser };
  }

  constructor() {
    this.tree = this._createRoot();
    this.nodes = new Map([["root", this.tree]]);
    this.activePath = ["root"]; // IDs of messages in current conversation

    // Context limits
    this.maxMessages = 20;
  }

  /**
   * Create root node
   * @private
   */
  _createRoot(): ChatNode {
    return {
      id: "root",
      parentId: null,
      content: null,
      role: "system",
      branches: [],
      currentBranchIndex: 0,
      timestamp: Date.now(),
    };
  }

  /**
   * Generate unique message ID
   * @private
   */
  _generateId(): string {
    return `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Find node by ID
   * @private
   */
  _findNode(nodeId: string): ChatNode | null {
    return this.nodes.get(nodeId) ?? null;
  }

  // ========================================
  // CHATMANAGER-COMPATIBLE METHODS
  // ========================================

  /**
   * Add a message to the active conversation
   * @param {string} role - 'user' or 'assistant'
   * @param {string} content - Message content
   * @param {Array} images - Optional image attachments
   * @param {Array} audios - Optional audio attachments
   * @returns {string} New message ID
   */
  addMessage(
    role: ChatRole,
    content: string,
    images: ChatAttachment[] | null = null,
    audios: ChatAttachment[] | null = null,
    thinking: string | null = null,
  ): string {
    const parentId = this.activePath[this.activePath.length - 1] ?? "root";
    const parent = this._findNode(parentId);

    if (!parent) {
      throw new Error(`Parent node ${parentId} not found`);
    }

    const newMessage = {
      id: this._generateId(),
      parentId,
      role,
      content,
      images: images || [],
      audios: audios || [],
      imageFileIds: [],
      audioFileIds: [],
      thinking: thinking || "",
      branches: [],
      currentBranchIndex: 0,
      timestamp: Date.now(),
    };

    const attempt = parent.generations?.at(-1);
    if (role === "assistant" && attempt?.status === "accepted")
      attempt.replyId = newMessage.id;
    parent.branches.push(newMessage);
    this.changed.add(parent).add(newMessage);
    this.nodes.set(newMessage.id, newMessage);
    parent.currentBranchIndex = parent.branches.length - 1;
    this.activePath.push(newMessage.id);

    const imageInfo =
      images && images.length > 0 ? ` with ${images.length} image(s)` : "";
    const audioInfo =
      audios && audios.length > 0 ? ` with ${audios.length} audio(s)` : "";
    Logger.log("ChatService", `Added ${role} message${imageInfo}${audioInfo}`);

    return newMessage.id;
  }

  /**
   * Get active conversation as flat array (ChatManager compatible)
   * @returns {Array} Array of message objects
   */
  getMessages(start = 1): FlatChatMessage[] {
    const messages: FlatChatMessage[] = [];

    for (let i = start; i < this.activePath.length; i++) {
      const nodeId = this.activePath[i];
      if (!nodeId) {
        continue;
      }
      const node = this._findNode(nodeId);
      if (node && node.role !== "system") {
        messages.push(this.toMessage(node));
      }
    }

    return messages;
  }

  private toMessage(node: ChatNode): FlatChatMessage {
    return {
      id: node.id,
      role: node.role,
      content: node.content ?? "",
      images: node.images || [],
      audios: node.audios || [],
      imageFileIds: node.imageFileIds || [],
      audioFileIds: node.audioFileIds || [],
      thinking: node.thinking || "",
      contextUsage: node.contextUsage,
      timestamp: node.timestamp,
      parentId: node.parentId,
      branchInfo: this._getBranchInfo(node),
    };
  }

  /**
   * Keep each attempt on its user node, including retries that produce no reply.
   */
  beginGeneration(kind: GenerationKind) {
    const user = this.nodes.get(this.activePath[this.activePath.length - 1]!);
    if (user?.role !== "user")
      throw Error("A generation needs an active user turn");
    const attempt: GenerationAttempt = {
      id: crypto.randomUUID(),
      kind,
      startedAt: Date.now(),
      status: "accepted",
    };
    (user.generations ??= []).push(attempt);
    this.changed.add(user);
    return {
      id: attempt.id,
      finish: (status: GenerationOutcome) => {
        if (attempt.status !== "accepted" || this.nodes.get(user.id) !== user)
          return false;
        const last = this.nodes.get(
          this.activePath[this.activePath.length - 1]!,
        );
        if (last?.role === "assistant" && last.parentId === user.id)
          attempt.replyId = last.id;
        attempt.status = status;
        attempt.endedAt = Date.now();
        this.changed.add(user);
        return true;
      },
    };
  }

  setResponseState(state: "draft" | "failed" | "complete"): void {
    const node = this.nodes.get(this.activePath[this.activePath.length - 1]!);
    if (node?.role !== "assistant") return;
    this.changed.add(node);
    if (state === "complete") delete node.responseState;
    else node.responseState = state;
  }

  finishDraft(state: "cancelled" | "failed") {
    const node = this.nodes.get(this.activePath[this.activePath.length - 1]!);
    if (node?.responseState !== "draft") return;
    node.responseState = state;
    this.changed.add(node);
  }

  setLastContextUsage(usage: ContextUsage): void {
    const lastId = this.activePath[this.activePath.length - 1];
    const node = lastId ? this._findNode(lastId) : null;
    if (node?.role === "assistant") {
      this.changed.add(node);
      node.contextUsage = usage;
    }
  }

  updateLastMessage(content: string, thinking?: string): void {
    if (this.activePath.length < 2) {
      Logger.warn("ChatService", "No messages to update");
      return;
    }

    const lastId = this.activePath[this.activePath.length - 1];
    if (!lastId) {
      return;
    }
    const node = this._findNode(lastId);

    if (node) {
      this.changed.add(node);
      node.content = content;
      if (thinking !== undefined) {
        node.thinking = thinking;
      }
      node.timestamp = Date.now();
    }
  }

  /**
   * Set messages from flat array (for loading from history)
   * @param {Array} messages - Flat array of messages
   */
  setMessages(messages: ChatMessageInput[]): void {
    this.clear();

    for (const msg of messages) {
      this.addMessage(msg.role, msg.content, msg.images, msg.audios);
    }

    Logger.log(
      "ChatService",
      `Set ${messages.length} messages from flat array`,
    );
  }

  /**
   * Get message count
   * @returns {number}
   */
  getMessageCount(): number {
    return this.activePath.length - 1; // Exclude root
  }

  /**
   * Clear all messages
   */
  clearMessages(): void {
    this.clear();
  }

  /**
   * Get formatted messages for AI (ChatManager compatible)
   * @param {string} systemPrompt - System prompt to inject
   * @returns {Array}
   */
  getFormattedMessages(systemPrompt?: string): Array<{
    role: ChatRole;
    content: string;
    images?: ChatAttachment[];
    audios?: ChatAttachment[];
  }> {
    const formatted: Array<{
      role: ChatRole;
      content: string;
      images?: ChatAttachment[];
      audios?: ChatAttachment[];
    }> = [];

    // Add system prompt if provided
    if (systemPrompt) {
      formatted.push({
        role: "system",
        content: systemPrompt,
      });
    }

    for (const id of this.activePath) {
      const node = this.nodes.get(id);
      if (!node || node.role === "system" || node.responseState) continue;
      formatted.push({
        role: node.role,
        content: node.content ?? "",
        ...(node.images?.length ? { images: node.images } : {}),
        ...(node.audios?.length ? { audios: node.audios } : {}),
      });
    }
    return formatted;
  }

  private last(role?: ChatRole): FlatChatMessage | null {
    for (let i = this.activePath.length - 1; i > 0; i--) {
      const node = this.nodes.get(this.activePath[i]!);
      if (node && node.role !== "system" && (!role || node.role === role))
        return this.toMessage(node);
    }
    return null;
  }

  getLastMessage() {
    return this.last();
  }

  getLastUserMessage() {
    return this.last("user");
  }

  getLastAssistantMessage() {
    return this.last("assistant");
  }

  /**
   * Check if conversation is empty
   * @returns {boolean}
   */
  isEmpty(): boolean {
    return this.activePath.length <= 1; // Only root
  }

  /**
   * Trim old messages (not implemented for tree - would be complex)
   * Keeping for ChatManager compatibility
   */
  trimMessages(): void {
    // Tree trimming would require removing old branches
    // For now, keep all history (branching needs it)
    // Could implement later if needed
  }

  // ========================================
  // BRANCHING METHODS (MessageTreeService)
  // ========================================

  /**
   * Edit a user message (creates new branch)
   * @param {string} messageId - ID of message to edit
   * @param {string} newContent - New content
   * @param {Array} newImages - Optional new images array
   * @param {Array} newAudios - Optional new audios array
   * @returns {string} New message ID
   */
  editMessage(
    messageId: string,
    newContent: string,
    newImages: ChatAttachment[] | null = null,
    newAudios: ChatAttachment[] | null = null,
  ): string {
    const node = this._findNode(messageId);
    if (!node || node.role !== "user") {
      throw new Error("Can only edit user messages");
    }

    if (!node.parentId) {
      throw new Error("Cannot edit root/system node");
    }

    const parent = this._findNode(node.parentId);
    if (!parent) {
      throw new Error("Parent node not found");
    }

    // Create new branch with edited content
    const newMessage = {
      id: this._generateId(),
      parentId: node.parentId,
      role: node.role,
      content: newContent,
      images: newImages !== null ? newImages : node.images || [],
      audios: newAudios !== null ? newAudios : node.audios || [],
      imageFileIds: newImages === null ? node.imageFileIds || [] : [],
      audioFileIds: newAudios === null ? node.audioFileIds || [] : [],
      branches: [],
      currentBranchIndex: 0,
      timestamp: Date.now(),
      isEdit: true,
      originalId: messageId,
    };

    parent.branches.push(newMessage);
    this.changed.add(parent).add(newMessage);
    this.nodes.set(newMessage.id, newMessage);
    parent.currentBranchIndex = parent.branches.length - 1;

    // Update active path from this point forward
    const messageIndex = this.activePath.indexOf(messageId);
    if (messageIndex !== -1) {
      this.activePath = this.activePath.slice(0, messageIndex);
      this.activePath.push(newMessage.id);
    }

    Logger.log("ChatService", "Edited message:", messageId, "→", newMessage.id);
    return newMessage.id;
  }

  /**
   * Create regeneration point (removes AI message and everything after)
   * @param {string} messageId - ID of AI message to regenerate
   * @returns {string} Parent message ID
   */
  createRegenerationBranch(messageId: string): string {
    const node = this._findNode(messageId);
    if (!node || node.role !== "assistant") {
      throw new Error("Can only regenerate assistant messages");
    }

    // Remove this AI message and everything after from active path
    const messageIndex = this.activePath.indexOf(messageId);
    if (messageIndex !== -1) {
      this.activePath = this.activePath.slice(0, messageIndex);
    }

    Logger.log("ChatService", "Created regeneration point at:", node.parentId);
    return node.parentId ?? "root";
  }

  /**
   * Switch to a different branch
   * @param {string} nodeId - Parent node ID
   * @param {number} branchIndex - Index of branch to switch to
   */
  switchBranch(nodeId: string, branchIndex: number): void {
    const node = this._findNode(nodeId);
    if (!node) {
      throw new Error(`Node ${nodeId} not found`);
    }

    if (branchIndex < 0 || branchIndex >= node.branches.length) {
      throw new Error(`Invalid branch index ${branchIndex}`);
    }

    this.changed.add(node);
    node.currentBranchIndex = branchIndex;
    const newBranch = node.branches[branchIndex];
    if (!newBranch) {
      throw new Error(`Branch ${branchIndex} not found for node ${nodeId}`);
    }

    // Rebuild active path from root to this branch
    const nodeIndex = this.activePath.indexOf(nodeId);
    if (nodeIndex !== -1) {
      this.activePath = this.activePath.slice(0, nodeIndex + 1);
      this.activePath.push(newBranch.id);

      // Continue with first branch of children recursively
      let current = newBranch;
      while (current.branches.length > 0) {
        const next = current.branches[current.currentBranchIndex];
        if (!next) {
          break;
        }
        current = next;
        this.activePath.push(current.id);
      }
    }

    Logger.log(
      "ChatService",
      "Switched to branch",
      branchIndex,
      "at node",
      nodeId,
    );
  }

  /**
   * Navigate to previous branch
   * @param {string} messageId - Current message ID
   */
  previousBranch(messageId: string): void {
    const node = this._findNode(messageId);
    if (!node) return;

    if (!node.parentId) return;

    const parent = this._findNode(node.parentId);
    if (!parent) return;

    const currentIndex = parent.branches.findIndex(
      (b: ChatNode) => b.id === messageId,
    );
    if (currentIndex > 0) {
      this.switchBranch(parent.id, currentIndex - 1);
    }
  }

  /**
   * Navigate to next branch
   * @param {string} messageId - Current message ID
   */
  nextBranch(messageId: string): void {
    const node = this._findNode(messageId);
    if (!node) return;

    if (!node.parentId) return;

    const parent = this._findNode(node.parentId);
    if (!parent) return;

    const currentIndex = parent.branches.findIndex(
      (b: ChatNode) => b.id === messageId,
    );
    if (currentIndex < parent.branches.length - 1) {
      this.switchBranch(parent.id, currentIndex + 1);
    }
  }

  /**
   * Get branch information for a message
   * @private
   */
  _getBranchInfo(node: ChatNode): BranchInfo | null {
    if (!node.parentId) {
      return null;
    }

    const parent = this._findNode(node.parentId);
    if (!parent || parent.branches.length <= 1) {
      return null;
    }

    const currentIndex = parent.branches.findIndex(
      (b: ChatNode) => b.id === node.id,
    );
    return {
      currentIndex: currentIndex + 1,
      totalBranches: parent.branches.length,
      parentId: parent.id,
      canGoBack: currentIndex > 0,
      canGoForward: currentIndex < parent.branches.length - 1,
    };
  }

  // ========================================
  // PERSISTENCE METHODS
  // ========================================

  /**
   * Export tree for persistence
   * @returns {Object}
   */
  exportTree(): ExportedChatTree {
    return {
      tree: this.tree,
      activePath: this.activePath,
      version: 1,
    };
  }

  /**
   * Import tree from persistence
   * @param {Object} data
   */
  importTree(
    data: Partial<ExportedChatTree> | ImportTreeData | null | undefined,
  ): boolean {
    const typed = data;
    if (!typed || !typed.tree || !typed.activePath) {
      throw new Error("Invalid tree data");
    }

    if (!Array.isArray(typed.activePath)) {
      throw new Error("Invalid activePath data");
    }

    const root = typed.tree as ChatNode;
    const nodes = new Map<string, ChatNode>();
    const pending = [root];
    if (
      root.id !== "root" ||
      root.parentId != null ||
      typed.activePath[0] !== root.id
    ) {
      throw new Error("Invalid chat root");
    }
    while (pending.length) {
      const node = pending.pop()!;
      if (
        !node.id ||
        typeof node.id !== "string" ||
        nodes.has(node.id) ||
        !Array.isArray(node.branches) ||
        (node.branches.length > 0 &&
          (!Number.isInteger(node.currentBranchIndex) ||
            node.currentBranchIndex < 0 ||
            node.currentBranchIndex >= node.branches.length))
      ) {
        throw new Error("Invalid or duplicate chat node");
      }
      nodes.set(node.id, node);
      for (const child of node.branches) {
        if (child?.parentId !== node.id) throw new Error("Invalid chat parent");
        pending.push(child);
      }
    }
    for (let i = 1; i < typed.activePath.length; i++) {
      if (
        nodes.get(typed.activePath[i]!)?.parentId !== typed.activePath[i - 1]
      ) {
        throw new Error("Invalid active chat path");
      }
    }
    this.changed.clear();
    this.checkpoint = Symbol();
    for (const node of nodes.values()) {
      if (node.responseState === "draft") {
        node.responseState = "interrupted";
        this.changed.add(node);
      }
      if (Array.isArray(node.generations)) {
        for (const attempt of node.generations)
          if (attempt?.status === "accepted") {
            attempt.status = "interrupted";
            this.changed.add(node);
          }
      }
    }
    this.nodes = nodes;
    this.tree = root;
    this.activePath = [...typed.activePath];
    Logger.log(
      "ChatService",
      "Imported tree with",
      this.activePath.length - 1,
      "messages",
    );
    return this.changed.size > 0;
  }

  /**
   * Clear the tree
   */
  clear(): void {
    this.changed.clear();
    this.checkpoint = Symbol();
    this.tree = this._createRoot();
    this.nodes = new Map([["root", this.tree]]);
    this.activePath = ["root"];
    Logger.log("ChatService", "Cleared");
  }

  /**
   * Get tree statistics
   */
  getStats(): {
    totalNodes: number;
    totalBranches: number;
    maxDepth: number;
    activePathLength: number;
  } {
    let totalNodes = 0;
    let totalBranches = 0;
    let maxDepth = 0;

    const traverse = (node: ChatNode, depth = 0): void => {
      totalNodes++;
      if (node.branches.length > 1) {
        totalBranches += node.branches.length;
      }
      maxDepth = Math.max(maxDepth, depth);

      for (const branch of node.branches) {
        traverse(branch, depth + 1);
      }
    };

    traverse(this.tree);

    return {
      totalNodes,
      totalBranches,
      maxDepth,
      activePathLength: this.activePath.length - 1,
    };
  }
}

const chatService = new ChatService();

export default chatService;
