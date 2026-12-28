# solar-agents-plan

Solar AI 에이전트를 위한 퀴즈 파이프라인 프로젝트.

PDF 한 개를 업로드하면 Upstage Document Digitization API로 텍스트를 추출하고, Solar 모델로 요약·문제·해설을 만들어 검증된 퀴즈를 발행하는 서버 애플리케이션입니다.

## 프로젝트 구조

```
.
├── server.mjs              # HTTP 서버 (포트 8000)
├── quiz-pipeline.mjs       # 퀴즈 생성 파이프라인 핵심 로직
├── pdf-pages.mjs           # PDF 페이지 렌더링
├── pdf-pages.jxa.js        # macOS 자동화 스크립트
├── index.html              # 웹 UI
├── app/index.html          # 앱 페이지
├── AGENTS.md               # 에이전트 작업 규칙
├── solar-agents-plan.md    # 퀴즈 JSON 형식·7개 에이전트 입출력 설계
├── solar-agents-plan-v2.md # v2 설계 문서
├── .env.example            # 환경변수 예시 (UPSTAGE_API_KEY)
├── .gitignore
└── quiz/                   # 퀴즈 샘플·작업 파일
```

## 퀴즈 파이프라인 흐름

```
PDF 업로드 → 읽기(parse) → 요약 → 요약 검사 → 문제 생성 → 문제 검사 → 발행
```

- 검사에서 떨어지면 이유를 붙여 다시 생성 (최대 3회 재시도)
- 최종 결과물은 `PUBLISHED_SCHEMA` 기준 퀴즈 JSON

## 퀴즈 JSON 형식 (PUBLISHED_SCHEMA)

| 필드 | 설명 |
|---|---|
| version | 스키마 버전 (1) |
| title | 자료 제목 (20자 안팎) |
| pages | PDF 쪽 수 |
| source | PDF 텍스트 |
| summary | purpose(3문장)·content(3문장)·concepts(5개) |
| questions | 5문제 (개념 K1~K5, 선택지 4개, 정답·해설·근거 포함) |
| attempts | 요약·퀴즈 재시도 횟수 |

## 시작하기

1. `.env.example`을 복사해 `.env`를 만들고 `UPSTAGE_API_KEY`를 설정
2. 서버 실행: `node server.mjs` (기본 포트 8000)
3. `index.html` 또는 `app/index.html`에서 PDF 업로드

## 환경변수

| 변수 | 설명 |
|---|---|
| `UPSTAGE_API_KEY` | Upstage API 인증 키 (필수) |
| `PORT` | 서버 포트 (기본 8000) |

## 설계 문서

- `solar-agents-plan.md`: 퀴즈 JSON 필드 구조, 7개 에이전트 입출력·실패 전달표, Solar 모델 예방 지점
- `solar-agents-plan-v2.md`: v2 설계

## 라이선스

이 프로젝트의 라이선스 정보는 저장소 내 LICENSE 파일을 참고하세요.
