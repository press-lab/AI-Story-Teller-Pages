export const VECTOR_STORAGE_LOCK = "aist-semantic-storage";

export interface StoryCardVector {
  adventureId: string;
  storyCardId: string;
  chunkIndex: number;
  contentHash: string;
  modelId: string;
  modelRevision: string;
  embedding: Float32Array;
}

export interface VectorCandidate {
  storyCardId: string;
  score: number;
}

export interface VectorSettings {
  mode: "disabled" | "enabled" | "shadow";
  maxCandidates: number;
  minSimilarity: number;
  historyMessages: number;
  waitMs: number;
}

export type ModelState = "absent" | "installing" | "installed";

export interface IndexProgress {
  indexed: number;
  pending: number;
}

export interface RetrievalDiagnostics {
  mode: "enabled" | "shadow";
  durationMs: number;
  candidates: VectorCandidate[];
  error?: string;
}

export interface IndexCard {
  id: string;
  heading: string;
  content: string;
}

export interface IndexSnapshot {
  adventureId: string;
  cards: IndexCard[];
}

export type WorkerRequest =
  | { type: "snapshot"; snapshot?: IndexSnapshot; visible: boolean; index: boolean }
  | { type: "query"; id: number; adventureId: string; snapshot?: IndexSnapshot; text: string; settings: VectorSettings }
  | { type: "cancel"; id: number };

export type WorkerResponse =
  | { type: "progress"; adventureId: string; progress: IndexProgress }
  | { type: "loaded" }
  | { type: "indexError"; error: string }
  | { type: "query"; id: number; candidates: VectorCandidate[]; error?: string };
