# ChangeInbox

AI가 바꾼 코드를 설명과 함께 받아보고, 변경마다 승인 여부를 결정하는 VS Code 확장입니다. 소스 옆에서 **왜 바꿨는지, 호출자에게 어떤 영향이 있는지, 어떤 검증을 실제로 실행했는지** 볼 수 있습니다.

**Git 변경 추출 → 사용 중인 AI가 설명 작성 → VS Code에서 코드와 설명을 함께 검토**

## 빠르게 시작하기

1. **설치** · 이 저장소의 [Releases](https://github.com/lgyEthan/changeinbox/releases)에서 `changeinbox-0.1.0.vsix`를 받은 뒤 VS Code의 **Extensions → … → Install from VSIX…**를 선택합니다. 소스에서 직접 설치 파일을 만드는 방법은 아래에 있습니다. Git과 Python 3.9 이상이 필요합니다. VS Code가 Python을 찾지 못하면 `changeReview.python`에 Python 실행 파일의 절대 경로를 지정합니다.
2. **검토 자료 만들기** · AI가 수정한 Git 저장소를 VS Code에서 열고 명령 팔레트에서 **ChangeInbox: Prepare AI Review**를 실행합니다. 수정이 아직 커밋되지 않았다면 `HEAD`를 고릅니다. 이미 커밋했다면 수정 전 커밋이나 브랜치·태그를 입력합니다.
3. **AI에 설명 요청하기** · `.change-review/ai/`의 `REQUEST.md`, `review-input.json`, `changes.schema.json`을 사용 중인 AI에게 전달합니다. AI가 같은 워크스페이스를 읽는다면 파일 경로를 알려 주면 됩니다. 채팅에 파일을 첨부하는 경우 내보낸 diff의 범위를 먼저 확인합니다.
4. **설명 가져오기** · **ChangeInbox: Import AI Review**로 AI가 돌려준 `changes.json`을 엽니다. 확장이 설명과 현재 Git 변경 구간(hunk)의 ID를 대조한 뒤 리뷰 지도를 엽니다.
5. **한 변경씩 판단하기** · 카드에서 코드 위치를 열고 **Approve**(승인), **Request revision**(수정 요청), **Reject**(반려), **Hold**(보류)를 선택합니다. 승인한 코드를 다시 저장하면 변경 해시를 대조해 재검토 상태로 표시합니다.

확장은 Git diff와 설명 파일을 로컬에서 읽습니다. 설명 작성에는 이미 사용 중인 AI를 그대로 쓸 수 있습니다.

### VSIX 업데이트

[Releases](https://github.com/lgyEthan/changeinbox/releases)에서 새 버전의 VSIX를 받은 뒤 **Install from VSIX…**를 다시 실행합니다. 기존 저장소의 검토 기록은 그 저장소의 `.change-review/`에 있습니다.

## 실행 가능한 예제

JavaScript 클라이언트의 기본 제한 시간을 **1초에서 3초로 변경**하는 사례입니다. 첫 카드는 기본값 변화와 직접 지정한 500ms가 유지되는지 비교합니다. 두 번째 카드는 첫 변경에 의존하는 문서 수정입니다.

프로젝트 루트에서 아래 명령을 실행합니다. 예제에는 Git, Python 3.9 이상, Node.js가 필요합니다. 출력 경로는 새 디렉터리여야 합니다.

```sh
python examples/create_demo.py /tmp/change-review-demo
```

생성한 `/tmp/change-review-demo`를 VS Code에서 열고 **ChangeInbox: Import AI Review**로 `.change-review/ai/changes.json`을 선택합니다. C-001의 **Evidence → Raw output**을 펼치면 기준 버전과 작업 파일의 실제 호출 결과를 볼 수 있습니다. C-001을 승인하고 C-002에 수정 요청을 남겨 두 결정이 따로 기록되는지 확인할 수 있습니다.

직접 AI에게 설명을 받아 보려면 새 경로를 지정하고 `--prepare-only`를 추가합니다. 같은 코드 변경과 전달 파일로 시작하며 완성 카드 작성은 AI에게 맡길 수 있습니다. [예제 상세 절차](examples/README.md)

## Codex 스킬로 쓰기

[ChangeInbox 스킬](.agents/skills/changeinbox/SKILL.md) 디렉터리를 검토할 저장소의 `.agents/skills/` 또는 사용자 스킬 디렉터리에 복사한 뒤 `$changeinbox`를 호출합니다. 스킬은 전달 파일에서 범위와 Git 기준점을 읽고 변경 설명을 작성합니다. 다른 AI는 `REQUEST.md`에 담긴 같은 지시를 사용할 수 있습니다.

## 터미널에서 사용하기

VSIX에는 편집기용 CLI가 들어 있습니다. 쉘에서 직접 실행하려면 도구 소스의 루트에서 `python -m pip install .`으로 설치한 뒤, 검토 대상 Git 저장소에서 실행합니다.

```sh
python -m change_review prepare --base HEAD
python -m change_review validate --input .change-review/ai/changes.json
python -m change_review import .change-review/ai/changes.json
python -m change_review status
```

`probe`는 명시적으로 확인한 Python 검증 파일의 출력과 hunk 해시를 보관합니다. `export-revise`는 수정 요청 메모를 모읍니다. `apply`는 승인된 변경만 담은 **로컬 후보 브랜치**를 만들며 GitHub에 올리는 명령은 결과 보고서에 표시합니다.

## 빌드와 테스트

Node.js 22 이상을 사용합니다. Python 테스트에는 `pytest`가 필요합니다.

```sh
python -m pytest -q
cd extension
npm ci
npm run typecheck
npm run package
```

생성된 `extension/changeinbox-0.1.0.vsix`를 **Install from VSIX…**에서 선택합니다. 실제 VS Code 통합 테스트는 `VSCODE_EXECUTABLE`에 Electron 실행 파일 경로를 지정하고 `extension/`에서 `npm run test:integration`으로 실행합니다. 테스트는 임시 JavaScript 저장소와 임시 편집기 프로필을 사용합니다.

## 라이선스

[MIT](LICENSE)
