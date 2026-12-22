export type Grounding = 'command' | 'observed' | 'reported' | 'inferred' | 'summary' | 'legacy';
export type CognitiveKind =
  'episode' | 'belief' | 'procedure' | 'person' | 'interest' | 'goal' | 'note' | 'topic';
export type CognitiveState = 'active' | 'contested' | 'superseded' | 'archived';
export interface CognitionConfig {
  enabled: boolean;
  memoryAgentEnabled?: boolean;
  autonomousSelfIteration?: boolean;
  pythonPath: string;
  modelPath: string;
  embeddingBatch: number;
  reflectionRequests: number;
  reflectionIntervalMinutes: number;
  contextChars: number;
}
export const cognitionDefaults: CognitionConfig = {
  enabled: false,
  pythonPath: '',
  modelPath: '',
  embeddingBatch: 32,
  reflectionRequests: 24,
  reflectionIntervalMinutes: 30,
  contextChars: 10000,
};
export interface CognitiveNode {
  id: string;
  kind: CognitiveKind;
  sourceType: string;
  sourceId: string;
  text: string;
  sourceKind: string;
  grounding: Grounding;
  confidence: number;
  importance: number;
  status: CognitiveState;
  revision: number;
  at: string;
  updatedAt: string;
  hash: string;
  meta: Record<string, any>;
  protected: boolean;
}
export interface CognitiveHit extends CognitiveNode {
  score: number;
  reasons: string[];
  sourceIds: string[];
  scoreParts: {
    semantic: number;
    lexical: number;
    time: number;
    importance: number;
    context: number;
    graph: number;
  };
}
export interface MemoryGraphNode extends Pick<
  CognitiveNode,
  | 'id'
  | 'kind'
  | 'text'
  | 'sourceType'
  | 'sourceKind'
  | 'grounding'
  | 'confidence'
  | 'importance'
  | 'status'
  | 'revision'
  | 'at'
  | 'updatedAt'
  | 'protected'
> {
  label: string;
}
export interface MemoryGraphEdge {
  id: string;
  source: string;
  target: string;
  kind: string;
  weight: number;
  reason: string;
  current: boolean;
  revision?: number | null;
}
export interface MemoryGraphData {
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
  total: number;
  limit: number;
  truncated: boolean;
}
export interface MemoryGraphQuery {
  query?: string;
  kind?: CognitiveKind;
  focus?: string;
  includeHistory?: boolean;
  from?: string;
  to?: string;
}
export interface CognitionContext {
  package?: string;
  personIds?: string[];
  goal?: string;
  conversationId?: string;
}
export interface CognitiveProposal {
  memoryUpdates?: Array<{
    action: 'ADD' | 'UPDATE' | 'CORRECT' | 'REINFORCE';
    id?: string;
    type?: 'episodic' | 'semantic' | 'procedural' | 'interest' | 'goal';
    content: string;
    expectedRevision?: number;
    importance?: number;
    confidence?: number;
    subject?: string;
    predicate?: string;
    occurredAt?: string | null;
    sources: string[];
  }>;
  topics?: Array<{
    title: string;
    category?: 'topic' | 'place' | 'activity' | 'knowledge';
    sources: string[];
  }>;
  beliefs?: Array<{
    text: string;
    kind?: 'semantic' | 'episodic' | 'procedural';
    sources: string[];
    subject?: string;
    predicate?: string;
    replaces?: string;
    importance?: number;
    confidence?: number;
  }>;
  links?: Array<{
    from: string;
    to: string;
    kind: 'related' | 'causal';
    sources: string[];
    reason?: string;
  }>;
  interests?: Array<{
    topic: string;
    stance: 'positive' | 'negative';
    sources: string[];
    explicit?: boolean;
  }>;
  suggestions?: Array<{ title: string; reason: string; sources: string[] }>;
}
export interface ReflectionBatch {
  id: string;
  sources: Array<
    Pick<CognitiveNode, 'id' | 'kind' | 'text' | 'grounding' | 'confidence' | 'meta' | 'at'>
  >;
  hashes: Record<string, string>;
}
