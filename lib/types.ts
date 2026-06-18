export type StudyMode = "sequential" | "random" | "multi-random";

export type CardQuality = "unseen" | "correct" | "wrong" | "skipped";

export type QuizCard = {
  id: string;
  workbookId: string;
  number: number;
  problemImage: string;
  solutionImage?: string;
  difficulty: number;
  attempts: number;
  correct: number;
  wrong: number;
  totalTimeMs: number;
  lastQuality: CardQuality;
  createdAt: number;
  updatedAt: number;
};

export type Workbook = {
  id: string;
  title: string;
  sourceName: string;
  pageCount: number;
  cardCount: number;
  unmatchedProblems: number[];
  unmatchedSolutions: number[];
  createdAt: number;
  updatedAt: number;
};

export type WorkbookStats = {
  accuracy: number;
  averageTimeMs: number;
  difficultyDistribution: number[];
  totalAttempts: number;
};

export type ProcessingProgress = {
  phase: "loading" | "rendering" | "detecting" | "cropping" | "saving" | "done";
  current: number;
  total: number;
  message: string;
};

export type ProcessedWorkbook = {
  workbook: Workbook;
  cards: QuizCard[];
};

export type PageRender = {
  pageNumber: number;
  width: number;
  height: number;
  dataUrl: string;
};

export type AnchorKind = "problem" | "solution";

export type PdfAnchor = {
  kind: AnchorKind;
  number: number;
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  column: 0 | 1;
};
