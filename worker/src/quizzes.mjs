// 완성된 퀴즈를 저장하고 다시 꺼낸다.
// 조회는 누구나, 삭제는 주인만 한다. 로그인이 없으므로 "같은 Upstage 키를 가진 사람"을 주인으로 본다. 키는 해시만 남긴다(길고 무작위라 되돌릴 수 없다).
const MAX_PER_OWNER = 50;

async function ownerOf(apiKey) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`quiz-owner-v1|${apiKey}`));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function saveQuiz(db, apiKey, id, quiz) {
  const owner = await ownerOf(apiKey);
  await db.batch([
    db.prepare("INSERT INTO quizzes (id, owner, created_at, title, pages, question_count, quiz_json) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, owner, new Date().toISOString(), quiz.title, quiz.pages, quiz.questions.length, JSON.stringify(quiz)),
    db.prepare("DELETE FROM quizzes WHERE owner = ?1 AND id NOT IN (SELECT id FROM quizzes WHERE owner = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2)")
      .bind(owner, MAX_PER_OWNER)
  ]);
}

// 목록과 퀴즈는 키 없이 누구나 본다. owner는 내보내지 않는다.
export async function listQuizzes(db) {
  const { results } = await db.prepare(
    "SELECT id, title, pages, question_count AS questionCount, created_at AS createdAt FROM quizzes ORDER BY created_at DESC, rowid DESC LIMIT 50"
  ).all();
  return results;
}

// PDF에서 읽은 글 전체(source)는 공개하지 않는다. 형식이 깨지지 않게 빈 글로 둔다.
export async function getQuiz(db, id) {
  const row = await db.prepare("SELECT quiz_json FROM quizzes WHERE id = ?").bind(id).first();
  return row ? { ...JSON.parse(row.quiz_json), source: "" } : null;
}

export async function deleteQuiz(db, apiKey, id) {
  const { meta } = await db.prepare("DELETE FROM quizzes WHERE id = ? AND owner = ?").bind(id, await ownerOf(apiKey)).run();
  return meta.changes > 0;
}
