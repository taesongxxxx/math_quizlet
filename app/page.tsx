"use client";

/* eslint-disable @next/next/no-img-element */

import { useEffect, useMemo, useRef, useState } from "react";
import { deleteWorkbook, getCards, listWorkbooks, saveProcessedWorkbook, updateCard } from "@/lib/storage";
import { buildStudyQueue, computeStats, formatTime, nextCycleQueue, shuffleCards } from "@/lib/study";
import type { ProcessingProgress, QuizCard, StudyMode, Workbook } from "@/lib/types";

type View = "home" | "detail" | "study";
const PAGE_SIZE = 40;

export default function Home() {
  const [view, setView] = useState<View>("home");
  const [workbooks, setWorkbooks] = useState<Workbook[]>([]);
  const [cards, setCards] = useState<QuizCard[]>([]);
  const [selectedWorkbook, setSelectedWorkbook] = useState<Workbook | null>(null);
  const [progress, setProgress] = useState<ProcessingProgress | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [queue, setQueue] = useState<string[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [showSolution, setShowSolution] = useState(false);
  const [startedAt, setStartedAt] = useState<number>(Date.now());
  const [elapsed, setElapsed] = useState(0);
  const [cardFilter, setCardFilter] = useState<"all" | "wrong">("all");
  const [visibleCardCount, setVisibleCardCount] = useState(PAGE_SIZE);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    refresh();
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (view !== "study") return;
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt), 500);
    return () => window.clearInterval(timer);
  }, [startedAt, view]);

  const selectedCards = useMemo(() => {
    if (!selectedWorkbook) return [];
    return cards.filter((card) => card.workbookId === selectedWorkbook.id).sort((a, b) => a.number - b.number);
  }, [cards, selectedWorkbook]);

  const wrongCards = useMemo(() => selectedCards.filter((card) => card.wrong > 0), [selectedCards]);
  const visibleCards = cardFilter === "wrong" ? wrongCards : selectedCards;
  const renderedCards = visibleCards.slice(0, visibleCardCount);
  const hasMoreCards = visibleCardCount < visibleCards.length;
  const workbookStats = useMemo(() => computeStats(selectedCards), [selectedCards]);
  const activeCard = useMemo(() => selectedCards.find((card) => card.id === queue[queueIndex]), [queue, queueIndex, selectedCards]);

  useEffect(() => {
    if (view !== "detail" || !hasMoreCards) return;
    const node = loadMoreRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisibleCardCount((count) => Math.min(count + PAGE_SIZE, visibleCards.length));
        }
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMoreCards, view, visibleCards.length]);

  async function refresh() {
    const [nextWorkbooks, nextCards] = await Promise.all([listWorkbooks(), getCards()]);
    setWorkbooks(nextWorkbooks);
    setCards(nextCards);
  }

  async function handleFile(file?: File) {
    if (!file) return;
    setIsProcessing(true);
    setProgress({ phase: "loading", current: 0, total: 1, message: "준비 중" });
    try {
      const { processPdfFile } = await import("@/lib/pdfProcessor");
      const processed = await processPdfFile(file, setProgress);
      setProgress({ phase: "saving", current: 1, total: 1, message: "문제집을 저장하는 중" });
      await saveProcessedWorkbook(processed);
      await refresh();
      setSelectedWorkbook(processed.workbook);
      setView("detail");
    } finally {
      setIsProcessing(false);
      window.setTimeout(() => setProgress(null), 1200);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function openWorkbook(workbook: Workbook) {
    setSelectedWorkbook(workbook);
    setCardFilter("all");
    setVisibleCardCount(PAGE_SIZE);
    setView("detail");
  }

  function startStudy(mode: StudyMode) {
    const source = mode === "multi-random" ? shuffleCards(cards) : selectedCards;
    setQueue(buildStudyQueue(source, mode));
    setQueueIndex(0);
    setShowSolution(false);
    setStartedAt(Date.now());
    setElapsed(0);
    setView("study");
  }

  function startWrongStudy() {
    setQueue(buildStudyQueue(wrongCards, "sequential"));
    setQueueIndex(0);
    setShowSolution(false);
    setStartedAt(Date.now());
    setElapsed(0);
    setView("study");
  }

  function openCardInStudy(cardId: string) {
    const ids = selectedCards.map((card) => card.id);
    const index = Math.max(0, ids.indexOf(cardId));
    setQueue(ids);
    setQueueIndex(index);
    setShowSolution(false);
    setStartedAt(Date.now());
    setElapsed(0);
    setView("study");
  }

  async function gradeActive(correct: boolean) {
    if (!activeCard) return;
    const time = Date.now() - startedAt;
    const updated: QuizCard = {
      ...activeCard,
      attempts: activeCard.attempts + 1,
      correct: activeCard.correct + (correct ? 1 : 0),
      wrong: activeCard.wrong + (correct ? 0 : 1),
      totalTimeMs: activeCard.totalTimeMs + time,
      lastQuality: correct ? "correct" : "wrong",
      updatedAt: Date.now()
    };
    await updateCard(updated);
    const nextCards = cards.map((card) => (card.id === updated.id ? updated : card));
    setCards(nextCards);
    moveNext(nextCards);
  }

  async function skipActive() {
    if (!activeCard) return;
    const time = Date.now() - startedAt;
    const updated: QuizCard = {
      ...activeCard,
      attempts: activeCard.attempts + 1,
      wrong: activeCard.wrong + 1,
      totalTimeMs: activeCard.totalTimeMs + time,
      lastQuality: "skipped",
      updatedAt: Date.now()
    };
    await updateCard(updated);
    const nextCards = cards.map((card) => (card.id === updated.id ? updated : card));
    setCards(nextCards);
    moveNext(nextCards);
  }

  function moveNext(nextCards = cards) {
    const nextIndex = queueIndex + 1;
    if (nextIndex < queue.length) {
      setQueueIndex(nextIndex);
    } else {
      const cycle = nextCycleQueue(nextCards.filter((card) => queue.includes(card.id)), queue);
      setQueue(cycle);
      setQueueIndex(0);
    }
    setShowSolution(false);
    setStartedAt(Date.now());
    setElapsed(0);
  }

  async function setDifficulty(card: QuizCard, difficulty: number) {
    const updated = { ...card, difficulty, updatedAt: Date.now() };
    await updateCard(updated);
    setCards(cards.map((item) => (item.id === card.id ? updated : item)));
  }

  async function removeWorkbook(workbook: Workbook) {
    await deleteWorkbook(workbook.id);
    setSelectedWorkbook(null);
    setView("home");
    await refresh();
  }

  return (
    <main className="shell">
      <header className="topbar">
        <button className="brand" onClick={() => setView("home")} aria-label="홈으로 이동">
          <span className="brand-mark">M</span>
          <span>Math Quizlet</span>
        </button>
        <button className="primary" onClick={() => fileInputRef.current?.click()} disabled={isProcessing}>
          PDF 추가
        </button>
        <input ref={fileInputRef} className="hidden" type="file" accept="application/pdf" onChange={(event) => handleFile(event.target.files?.[0])} />
      </header>

      {progress && (
        <section className="progress-panel" aria-live="polite">
          <div>
            <strong>{progress.message}</strong>
            <span>{progress.current} / {progress.total}</span>
          </div>
          <progress value={progress.current} max={Math.max(1, progress.total)} />
        </section>
      )}

      {view === "home" && (
        <section className="home-grid">
          <div className="summary-band">
            <div>
              <p className="eyebrow">On-device PWA</p>
              <h1>PDF 문제집을 카드로 만들고 틀린 문제만 다시 풉니다.</h1>
            </div>
            <button className="primary large" onClick={() => fileInputRef.current?.click()} disabled={isProcessing}>
              새 문제집 만들기
            </button>
          </div>

          <div className="workbook-list">
            {workbooks.length === 0 ? (
              <div className="empty-state">아직 저장된 문제집이 없습니다.</div>
            ) : (
              workbooks.map((workbook) => {
                const stats = computeStats(cards.filter((card) => card.workbookId === workbook.id));
                return (
                  <button className="workbook-card" key={workbook.id} onClick={() => openWorkbook(workbook)}>
                    <span className="card-title">{workbook.title}</span>
                    <span>{workbook.cardCount}문항 · {workbook.pageCount}페이지</span>
                    <span>정답률 {stats.accuracy}% · 평균 {formatTime(stats.averageTimeMs)}</span>
                  </button>
                );
              })
            )}
          </div>
        </section>
      )}

      {view === "detail" && selectedWorkbook && (
        <section className="detail-layout">
          <div className="detail-head">
            <button className="ghost" onClick={() => setView("home")}>뒤로</button>
            <div>
              <p className="eyebrow">{selectedWorkbook.sourceName}</p>
              <h1>{selectedWorkbook.title}</h1>
            </div>
            <button className="danger" onClick={() => removeWorkbook(selectedWorkbook)}>삭제</button>
          </div>

          <div className="stats-grid">
            <Metric label="카드" value={`${selectedWorkbook.cardCount}`} />
            <Metric label="정답률" value={`${workbookStats.accuracy}%`} />
            <Metric label="평균 시간" value={formatTime(workbookStats.averageTimeMs)} />
            <Metric label="시도" value={`${workbookStats.totalAttempts}`} />
          </div>

          {(selectedWorkbook.unmatchedProblems.length > 0 || selectedWorkbook.unmatchedSolutions.length > 0) && (
            <div className="warning">
              매칭 검수 필요: 해설 없는 문제 {selectedWorkbook.unmatchedProblems.length}개, 문제 없는 해설 {selectedWorkbook.unmatchedSolutions.length}개
            </div>
          )}

          <div className="mode-row">
            <button className="primary" onClick={() => startStudy("sequential")} disabled={selectedCards.length === 0}>순차 풀이</button>
            <button className="secondary" onClick={() => startStudy("random")} disabled={selectedCards.length === 0}>랜덤 풀이</button>
            <button className="secondary" onClick={() => startStudy("multi-random")} disabled={cards.length === 0}>여러 문제집 랜덤</button>
            <button className="danger" onClick={startWrongStudy} disabled={wrongCards.length === 0}>틀린 문제 풀이</button>
          </div>

          <div className="filter-row">
            <button
              className={cardFilter === "all" ? "chip active" : "chip"}
              onClick={() => {
                setCardFilter("all");
                setVisibleCardCount(PAGE_SIZE);
              }}
            >
              전체 {selectedCards.length}
            </button>
            <button
              className={cardFilter === "wrong" ? "chip active" : "chip"}
              onClick={() => {
                setCardFilter("wrong");
                setVisibleCardCount(PAGE_SIZE);
              }}
            >
              틀린 문제 {wrongCards.length}
            </button>
          </div>

          <div className="preview-grid">
            {visibleCards.length === 0 ? (
              <div className="empty-state">표시할 문제가 없습니다.</div>
            ) : renderedCards.map((card) => (
              <button className="mini-card" key={card.id} type="button" onClick={() => openCardInStudy(card.id)}>
                <strong>
                  <span>{card.number}</span>
                  {!card.solutionImage && <em>해설 없음</em>}
                </strong>
                <img src={card.problemImage} alt={`${card.number}번 문제`} />
              </button>
            ))}
          </div>
          {visibleCards.length > 0 && (
            <div className="load-more" ref={loadMoreRef}>
              {hasMoreCards ? `${renderedCards.length} / ${visibleCards.length} 불러오는 중` : `${visibleCards.length}개 모두 표시됨`}
            </div>
          )}
        </section>
      )}

      {view === "study" && activeCard && (
        <section className="study-layout">
          <div className="study-toolbar">
            <button className="ghost" onClick={() => setView("detail")}>나가기</button>
            <strong>{activeCard.number}번</strong>
            <span>{queueIndex + 1} / {queue.length}</span>
            <span>{formatTime(elapsed)}</span>
          </div>

          <div className="study-pane">
            <article className="image-panel">
              <div className="panel-head">문제</div>
              <img src={activeCard.problemImage} alt={`${activeCard.number}번 문제`} />
            </article>
            <article className="image-panel">
              <div className="panel-head">
                <span>해설</span>
                <button className="secondary small" onClick={() => setShowSolution(true)} disabled={!activeCard.solutionImage}>
                  {activeCard.solutionImage ? "답지 보기" : "해설 없음"}
                </button>
              </div>
              {showSolution && activeCard.solutionImage ? (
                <img src={activeCard.solutionImage} alt={`${activeCard.number}번 해설`} />
              ) : (
                <div className="solution-placeholder">
                  {activeCard.solutionImage
                    ? "답지 보기를 누르면 해설이 표시됩니다."
                    : "이 카드에는 매칭된 해설 이미지가 없습니다."}
                </div>
              )}
            </article>
          </div>

          <div className="study-actions">
            <div className="stars" aria-label="난이도">
              {[1, 2, 3, 4, 5].map((level) => (
                <button key={level} className={level <= activeCard.difficulty ? "star active" : "star"} onClick={() => setDifficulty(activeCard, level)}>
                  ★
                </button>
              ))}
            </div>
            <button className="danger" onClick={() => gradeActive(false)}>틀림</button>
            <button className="secondary" onClick={skipActive}>못 풀었음</button>
            <button className="primary" onClick={() => gradeActive(true)}>맞음</button>
          </div>
        </section>
      )}
    </main>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
