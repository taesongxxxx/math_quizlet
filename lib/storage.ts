import type { ProcessedWorkbook, QuizCard, Workbook } from "./types";

const DB_NAME = "math-quizlet-db";
const DB_VERSION = 1;
const WORKBOOKS = "workbooks";
const CARDS = "cards";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(WORKBOOKS)) {
        db.createObjectStore(WORKBOOKS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(CARDS)) {
        const cards = db.createObjectStore(CARDS, { keyPath: "id" });
        cards.createIndex("workbookId", "workbookId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function saveProcessedWorkbook(payload: ProcessedWorkbook) {
  const db = await openDb();
  const tx = db.transaction([WORKBOOKS, CARDS], "readwrite");
  tx.objectStore(WORKBOOKS).put(payload.workbook);
  payload.cards.forEach((card) => tx.objectStore(CARDS).put(card));
  await txDone(tx);
  db.close();
}

export async function listWorkbooks(): Promise<Workbook[]> {
  const db = await openDb();
  const request = db.transaction(WORKBOOKS, "readonly").objectStore(WORKBOOKS).getAll();
  const result = await promisify<Workbook[]>(request);
  db.close();
  return result.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getCards(workbookId?: string): Promise<QuizCard[]> {
  const db = await openDb();
  let request: IDBRequest<QuizCard[]>;
  if (workbookId) {
    request = db.transaction(CARDS, "readonly").objectStore(CARDS).index("workbookId").getAll(workbookId);
  } else {
    request = db.transaction(CARDS, "readonly").objectStore(CARDS).getAll();
  }
  const result = await promisify<QuizCard[]>(request);
  db.close();
  return result.sort((a, b) => a.number - b.number);
}

export async function updateCard(card: QuizCard) {
  const db = await openDb();
  const tx = db.transaction(CARDS, "readwrite");
  tx.objectStore(CARDS).put({ ...card, updatedAt: Date.now() });
  await txDone(tx);
  db.close();
}

export async function deleteWorkbook(workbookId: string) {
  const db = await openDb();
  const cards = await getCards(workbookId);
  const tx = db.transaction([WORKBOOKS, CARDS], "readwrite");
  tx.objectStore(WORKBOOKS).delete(workbookId);
  cards.forEach((card) => tx.objectStore(CARDS).delete(card.id));
  await txDone(tx);
  db.close();
}

function promisify<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
