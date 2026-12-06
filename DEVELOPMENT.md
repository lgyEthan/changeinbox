# CLI와 개발

## 터미널에서 사용

소스 루트에서 `python -m pip install .`을 실행한 뒤 검토 대상 Git 저장소에서 아래 명령을 실행합니다.

```sh
python -m change_review prepare --base HEAD
python -m change_review validate --input .change-review/ai/changes.json
python -m change_review import .change-review/ai/changes.json
python -m change_review status
```

`prepare`가 만든 `.change-review/ai/` 파일을 AI에게 전달해 `changes.json`을 받습니다. `export-revise`는 수정 요청을 모으고, `apply`는 승인된 변경을 로컬 후보 브랜치로 만듭니다. 전체 명령은 `python -m change_review --help`에서 볼 수 있습니다.

`python -m change_review export-feedback --change C-001 --change C-003`은 지정한 카드, 판단, 줄별 메모와 현재 diff를 AI 요청으로 저장합니다. `--change`를 생략하면 미해결 요청을 모읍니다. `python -m change_review import feedback-reply.json --feedback`은 해당 카드의 설명과 답변을 기존 리뷰에 병합합니다.

여러 소스 버전을 함께 열어야 하는 로컬 검토 폴더에는 `config.json`의 `review_collection: true`를 사용할 수 있습니다. 카드가 같은 hunk를 이해를 돕는 자료로 공유할 수 있고, `walkthrough[].line`은 해당 hunk 안의 구체적인 줄을 가리킵니다. 이 모드에서 `apply`는 배포 후보를 만들 수 없으며, 일반 Git 검토의 hunk 소유 및 전체 분류 검사는 그대로 적용됩니다.

작성 지침의 원본은 `.agents/skills/changeinbox/SKILL.md`입니다. CLI 패키지와 VSIX에 같은 파일이 들어가고, 첫 요청과 줄별 피드백 요청에 그 사본이 담깁니다. `walkthrough[].landmarks`에는 한 hunk 안의 추가 줄과 역할을 넣을 수 있습니다. `release_reason`에는 함께 반영해야 하는 이유를 적습니다.

## VSIX 빌드와 테스트

Node.js 22 이상과 `pytest`가 필요합니다.

```sh
python -m pytest -q
cd extension
npm ci
npm run typecheck
npm run package
```

생성된 `.vsix`를 VS Code의 **Install from VSIX…**로 설치합니다. 통합 테스트는 `VSCODE_EXECUTABLE`에 Electron 실행 파일 경로를 지정하고 `extension/`에서 `npm run test:integration`으로 실행합니다. 테스트는 임시 저장소와 편집기 프로필을 사용합니다.

## 초안 근거를 직접 확인하기

`validate --input`의 JSON 출력에서 `evidence_capture`를 확인할 수 있습니다. `ready`는 현재 체크아웃에서 열 수 있는 probe 수입니다. 실제 통과 횟수는 해당 명령의 보관된 결과에서 확인합니다. 예를 들어 아래 명령은 카드 초안의 첫 검증을 보여 주고 실행 여부를 묻습니다. 승인 판단은 기록하지 않습니다.

```sh
python -m change_review probe C-001 verified 1 --input .change-review/ai/changes.json
```

`evidence.ref`에는 실행할 단일 명령을 적습니다. 측정 probe의 stdout에 실제 수치가 담긴 `before`, `after`를 같은 단위와 구조로 기록합니다. 초안과 probe 파일을 다른 체크아웃에 전달할 때에는 두 파일의 상대 위치를 유지합니다.

관련 변경에서 `related`를 쓰면 다른 작업의 입력이나 소비자로 곧바로 이동할 수 있습니다. `requires`는 한쪽을 채택할 때 필요한 코드, `release_unit`은 같이 반영해야 하는 코드에 사용합니다. 검토자는 어느 카드부터도 읽고 판단할 수 있습니다.

`related[].when`에는 확장 기능이 필요한 입력이나 옵션을 적습니다. 예를 들어 압축 파일 출력을 고를 때만 압축기를 불러온다면 두 카드를 각각 검토할 수 있습니다. 양쪽 카드에서 어떤 선택이 이 연결을 작동시키는지 확인할 수 있습니다.

## 0.2.0 피드백 왕복

카드 스키마는 v2입니다. 비교 파일은 snapshot_version 1을 사용하며 0.1.8과 0.1.9 파일도 같은 BASE와 파일 내용이면 읽습니다. 요청 폴더의 review-feedback.json에서 request_id를 복사해 답변 최상위에 넣습니다. 자동 반영은 기본으로 꺼져 있습니다. 수동 가져오기와 자동 가져오기 중 하나만 사용하세요.

원복·분할·병합은 SKILL.md의 transitions 형식으로 제안합니다. 후속 카드와 의존 관계를 검토한 뒤 `python -m change_review import <reply> --feedback --accept-transitions`로 적용합니다. 이전 카드·메모·판정·비교는 .change-review/history/에 보관됩니다. 자동 반영은 이 경로를 거부합니다. 현재 자료가 바뀐 경우 요청을 새로 생성하세요.

`node --test extension/test/model.cjs extension/test/watcher.cjs`로 상태 모델과 호스트 이벤트를 검사합니다. watcher 시험은 VS Code API를 모의하고 실제 Git 무시 규칙을 적용합니다.

### 답변 사전 검증과 연결

`python -m change_review validate-reply <draft.json> --json`은 현재 소스와 기존 카드를 기준으로 병합을 미리 계산합니다. 설치된 검토 파일이나 이력을 바꾸지 않습니다. 성공 후 요청 폴더에서 draft.json을 feedback-reply.json으로 원자적으로 교체합니다. manual_required이면 수동 검토가 필요합니다. 가져오기 직전 다시 검증합니다.

요청의 open_note_ids가 새 답변 대상입니다. 이전 답변은 그대로 두고 추가 질문은 새 UUID와 parent_id로 연결합니다. requested_id는 사용자가 요청문을 복사한 시점을 기록합니다. 이전 요청의 응답이 늦게 오면 최신 답변을 덮어쓰지 않습니다. 미해결 질문과 코드 확인은 각각 별개로 집계합니다. 구간별 재검토는 변경 전 범위가 한 곳에만 대응할 때 연결합니다.

테스트 그림과 예제에는 공개 가능한 합성 자료만 사용합니다. `tests/test_review_rounds.py`에서 스킬의 예시 5개를 합성 요청에 연결해 사전 검사와 실제 병합을 모두 실행합니다.
