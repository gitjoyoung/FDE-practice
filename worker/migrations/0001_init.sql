-- 생성 프롬프트 버전. stage: summary | quiz | meta(개선기 자신)
CREATE TABLE prompt_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stage TEXT NOT NULL,
  body TEXT NOT NULL,
  parent_id INTEGER,
  score REAL,
  active INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX prompt_active ON prompt_versions (stage, active);

-- 검사 기준(벨리데이션 정보). 생성 프롬프트 뒤에 붙어서 모델이 미리 알고 쓰게 한다.
CREATE TABLE validation_rules (
  id TEXT PRIMARY KEY,
  stage TEXT NOT NULL,
  text TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT,
  pages INTEGER,
  summary_attempts INTEGER,
  quiz_attempts INTEGER,
  summary_prompt_id INTEGER,
  quiz_prompt_id INTEGER,
  error_code TEXT
);

-- 검사에서 떨어진 기록. consumed=1이면 이미 개선에 쓴 것.
CREATE TABLE failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  stage TEXT NOT NULL,
  attempt INTEGER,
  problem TEXT NOT NULL,
  prompt_id INTEGER,
  consumed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX failures_stage ON failures (stage, consumed);

-- 자가개선 평가에 쓰는 통과 기록(원문과 통과한 요약). 최근 것만 남긴다.
CREATE TABLE samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  source TEXT NOT NULL,
  summary_json TEXT NOT NULL
);

CREATE TABLE improvements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  stage TEXT NOT NULL,
  from_id INTEGER,
  to_id INTEGER,
  from_score REAL,
  to_score REAL,
  accepted INTEGER NOT NULL,
  changes TEXT,
  calls INTEGER
);

CREATE TABLE state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO validation_rules (id, stage, text, updated_at) VALUES
  ('sum-evidence-verbatim', 'summary', 'evidence는 원문에서 글자 그대로 이어 옮긴 10~120자 구절이다. 말줄임표나 짜깁기는 쓰지 않는다.', datetime('now')),
  ('sum-concepts-distinct', 'summary', 'concepts 5개는 서로 다른 개념이고, 근거 구절도 개념마다 서로 달라야 한다.', datetime('now')),
  ('sum-no-invention', 'summary', 'purpose, content, concepts의 모든 문장은 원문으로 확인돼야 한다. 숫자나 관계를 바꾸거나 원문에 없는 말을 더하지 않는다.', datetime('now')),
  ('sum-no-cover', 'summary', '표지, 저작권, 쪽 번호, 로고, 날짜는 개념으로 고르지 않는다.', datetime('now')),
  ('quiz-prompt-length', 'quiz', '문제(prompt)는 한 가지만 묻는 45자 안쪽 한 문장이다.', datetime('now')),
  ('quiz-four-options', 'quiz', '선택지는 정답 1개와 오답 3개, 모두 35자 안쪽이며 길이와 말투를 맞춘다. 같은 선택지는 두 번 쓰지 않는다.', datetime('now')),
  ('quiz-single-answer', 'quiz', '요약만 읽고 정답을 하나로 고를 수 있어야 한다. "모두 맞다", "정답 없음" 같은 선택지는 쓰지 않는다.', datetime('now')),
  ('quiz-no-leak', 'quiz', '문제 글에 정답을 그대로 적지 않는다. 해설은 쉬운 비유를 넣어 2~3문장으로 쓴다.', datetime('now'));
