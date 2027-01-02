import { approvalModes, serviceTiers, type AiResult, type ServiceTier, type ApprovalMode, type AiTaskModelSelection } from './ai.ts'
import { normalizeTaskModelSelection } from './chatModelPreference.ts'
import type { ComposerDraft } from './composerMentions'

export const attachmentByteLimit = 8 * 1024 * 1024
export interface ChatAttachment { path: string; name: string; kind: 'file'; mediaType: string }

export interface ChatComposerSettings {
  model: AiTaskModelSelection | null
  approvalMode: ApprovalMode
  serviceTier: ServiceTier
}

export function normalizeChatComposerSettings(value:unknown):ChatComposerSettings|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined
  const input=value as Partial<ChatComposerSettings>
  const model=input.model===null?null:normalizeTaskModelSelection(input.model)
  if(input.model!==null&&!model||!approvalModes.includes(input.approvalMode as ApprovalMode)||!serviceTiers.includes(input.serviceTier as ServiceTier))return undefined
  return {model,approvalMode:input.approvalMode!,serviceTier:input.serviceTier!}
}

export interface ChatThreadMetadata {
  id: string; title: string; projectId: string; updatedAt: number; providerProfileId: string; pinned: boolean; archived: boolean; composerSettings?: ChatComposerSettings
}
export interface SavedChatActivity { reasoning: string; reasoningSegments?: import('./reasoningTimeline').ReasoningSegment[]; toolReceipts?: import('./ai').WorkspaceToolReceipt[] }
export interface StoredChatMessage {
  role: 'user' | 'assistant'; text: string
  turnId?: string
  draft?: ComposerDraft
  live?: { id: string; status: 'running' | 'completed' | 'cancelled' | 'error'; activityDeferred?: true; reasoning: string; reasoningSegments?: import('./reasoningTimeline').ReasoningSegment[]; textSegments?: import('./reasoningTimeline').AssistantTextSegment[]; model: string; startedAt: number; reasoningStartedAt?: number; firstTextAt?: number; finishedAt?: number; error?: string; contextEstimate?: import('./ai').AiContextEstimate; toolReceipts?: import('./ai').WorkspaceToolReceipt[]; usage?: { inputTokens: number; outputTokens: number } }
}
export interface FollowUpEntry {
  id: string; threadId: string; runId: string; projectId: string
  text: string; draft: ComposerDraft; behavior: 'queue' | 'steer'
  profileId: string; model: string; effort?: string; serviceTier?: ServiceTier; approvalMode: import('./ai').ApprovalMode
  contextCompaction?: import('./contextCompaction').ContextCompactionSettings
}
export interface ChatStartRequest {
  id: string; threadId: string; projectId: string; title: string; profileId: string; model: string; effort?: string; text: string
  draft?: ComposerDraft
  approvalMode?: import('./ai').ApprovalMode
  serviceTier?: ServiceTier
  contextCompaction?: import('./contextCompaction').ContextCompactionSettings
  followUpId?: string
  /** Original thread provider, supplied only after explicit transfer confirmation. */
  switchFromProfileId?: string
  replace?: { turnId: string; expectedTailId: string; revertId?: string }
}
export type ChatThreadPatch = { title: string } | { pinned: boolean } | { archived: boolean } | { composerSettings: ChatComposerSettings }
export interface ChatHistoryBridge {
  attachImage(threadId:string,input:{name:string;bytes:Uint8Array}):Promise<AiResult<ChatAttachment>>
  discardAttachments(threadId:string,aliases:string[]):Promise<AiResult<void>>
  listAttachments(threadId:string):Promise<AiResult<ChatAttachment[]>>
  attachmentPreview(threadId:string,alias:string):Promise<AiResult<import('./projectPreview').ProjectImage>>
  list(): Promise<AiResult<ChatThreadMetadata[]>>
  read(id: string, deferActivity?: boolean): Promise<AiResult<StoredChatMessage[]>>
  readActivity(id: string, runId: string): Promise<AiResult<SavedChatActivity>>
  branch(id: string, turnId: string): Promise<AiResult<ChatThreadMetadata>>
  update(id: string, patch: ChatThreadPatch): Promise<AiResult<ChatThreadMetadata>>
  deleteArchived(id: string): Promise<AiResult<void>>
}
