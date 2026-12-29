-- 완성된 퀴즈. owner는 만든 사람의 Upstage 키를 해시한 값이다. 키 자체는 저장하지 않는다.
CREATE TABLE quizzes (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  created_at TEXT NOT NULL,
  title TEXT NOT NULL,
  pages INTEGER,
  question_count INTEGER NOT NULL,
  quiz_json TEXT NOT NULL
);
CREATE INDEX quizzes_owner ON quizzes (owner, created_at);
