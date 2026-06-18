import type { QuizCard, StudyMode, WorkbookStats } from "./types";

export function shuffleCards(cards: QuizCard[]) {
  return [...cards].sort(() => Math.random() - 0.5);
}

export function buildStudyQueue(cards: QuizCard[], mode: StudyMode) {
  const source = mode === "sequential" ? [...cards].sort((a, b) => a.number - b.number) : shuffleCards(cards);
  return source.map((card) => card.id);
}

export function nextCycleQueue(cards: QuizCard[], previousQueue: string[]) {
  const failed = new Set(
    cards
      .filter((card) => card.lastQuality === "wrong" || card.lastQuality === "skipped" || card.lastQuality === "unseen")
      .map((card) => card.id)
  );
  const retained = previousQueue.filter((id) => failed.has(id));
  return retained.length > 0 ? retained : cards.map((card) => card.id);
}

export function computeStats(cards: QuizCard[]): WorkbookStats {
  const attempts = cards.reduce((sum, card) => sum + card.attempts, 0);
  const correct = cards.reduce((sum, card) => sum + card.correct, 0);
  const timeAttempts = cards.filter((card) => card.totalTimeMs > 0 && card.attempts > 0);
  const totalTime = timeAttempts.reduce((sum, card) => sum + card.totalTimeMs, 0);
  const distribution = [1, 2, 3, 4, 5].map((level) => cards.filter((card) => card.difficulty === level).length);

  return {
    accuracy: attempts === 0 ? 0 : Math.round((correct / attempts) * 100),
    averageTimeMs: timeAttempts.length === 0 ? 0 : Math.round(totalTime / attempts),
    difficultyDistribution: distribution,
    totalAttempts: attempts
  };
}

export function formatTime(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}
