# ChangeInbox

**AI가 바꾼 코드를 VS Code에서 설명과 함께 검토하고, 변경마다 승인·수정 요청·반려·보류를 기록합니다.**

ChangeInbox가 Git 차이로 검토 자료를 만들고, 평소 쓰는 AI가 그 자료를 읽어 설명을 작성합니다. 설명을 가져오면 **무엇이 바뀌었는지, 왜 바꿨는지, 내가 무엇을 판단해야 하는지**를 실제 코드 옆에서 읽을 수 있습니다. 결정은 검토자가 내립니다.

[VS Code 확장 받기](https://github.com/lgyEthan/changeinbox/releases/latest) · [내 코드 검토하기](#내-코드-검토하기) · [AI 스킬 설치](#codex에서-changeinbox-스킬-설치하기) · [예제 먼저 보기](examples/README.md)

## 내 코드 검토하기

### 1. VS Code 확장 설치

1. [GitHub Releases](https://github.com/lgyEthan/changeinbox/releases/latest)의 **Assets**에서 `changeinbox-*.vsix` 파일을 다운로드합니다.
2. VS Code의 **Extensions → … → Install from VSIX…**에서 파일을 선택합니다.
3. AI가 코드를 수정한 Git 저장소 폴더를 VS Code에서 엽니다.

필요한 환경은 **VS Code 1.100 이상, Git, Python 3.9 이상**입니다. VS Code 명령 팔레트는 macOS에서 `⌘⇧P`, Windows·Linux에서 `Ctrl+Shift+P`로 엽니다.

### 2. AI에게 보낼 자료 준비

명령 팔레트에서 **ChangeInbox: Prepare AI Review**를 실행합니다. 처음 준비할 때 **AI가 수정하기 직전의 Git 상태**를 기준으로 고릅니다.

| 현재 상태 | 기준에 입력할 값 |
| --- | --- |
| 검토할 수정이 전부 커밋 전 | `HEAD` |
| AI가 수정 일부 또는 전부를 이미 커밋함 | AI가 수정하기 직전 커밋의 SHA |

명령을 실행하면 안내문 `REQUEST.md`가 열리고, 저장소의 `.change-review/ai/`에 다음 세 파일이 생깁니다.

| 파일 | AI가 읽는 내용 |
| --- | --- |
| `REQUEST.md` | 이번 검토에서 작성할 설명과 제출 방법 |
| `review-input.json` | 기준 커밋, 실제 Git 차이, 변경 구간 ID |
| `changes.schema.json` | 가져올 설명의 JSON 형식 |

### 3. 사용 중인 AI에게 설명 요청

AI가 같은 저장소를 읽을 수 있으면 아래 문구를 복사해 보냅니다. 채팅에서만 사용할 때는 **2단계의 파일 세 개를 첨부**하고, 결과를 `changes.json` 파일로 받습니다. 스킬 설치는 선택입니다.

```text
이번 Git 변경을 ChangeInbox에서 검토할 수 있도록 설명을 작성해줘.

.change-review/ai/의 REQUEST.md, review-input.json, changes.schema.json을 읽어줘.
변경마다 무엇이 바뀌었는지, 내 코드에 어떤 영향이 있는지, 승인 전에
내가 답해야 할 질문을 먼저 써줘. 설명을 실제 변경 구간 ID에 연결하고,
직접 실행해서 확인한 결과와 아직 확인하지 못한 내용을 구분해줘.

이번에는 리뷰 설명만 작성해줘. 소스와 Git 상태는 건드리지 말고,
결과를 .change-review/ai/changes.json 한 파일로 저장해줘.
첨부 파일로 작업 중이면 내려받을 수 있는 changes.json으로 돌려줘.
```

### 4. 결과 가져오기와 결정

1. VS Code에서 **ChangeInbox: Import AI Review**를 실행하고 AI가 반환한 `changes.json`을 선택합니다.
2. 리뷰 지도에서 변경을 고릅니다. 카드의 코드 번호를 누르면 해당 줄로 이동합니다. 파일 전체의 전후 비교가 필요하면 소스 탭을 활성화하고 **ChangeInbox: Compare with BASE**를 실행합니다.
3. **Approve**로 승인하고, **Request revision**으로 고칠 내용을 메모합니다. **Reject**와 **Hold**로 반려·보류도 기록할 수 있습니다. 승인했던 코드가 바뀌면 재검토로 표시됩니다.

카드 설명만 고칠 때는 같은 AI에 변경 ID와 메모를 보내고 돌아온 JSON을 다시 가져옵니다. 코드까지 고쳤다면 **Prepare AI Review**를 다시 실행해 새 자료를 AI에 보냅니다. GitHub에 올리는 작업은 검토를 끝낸 뒤 평소 방식으로 진행합니다.

## Codex에서 ChangeInbox 스킬 설치하기

스킬은 **AI에게 리뷰 설명 작성법을 알려주는 `SKILL.md` 파일**입니다. VS Code 확장은 리뷰 화면을 제공하고, 스킬은 Codex가 `changes.json`을 작성할 때 사용합니다.

1. [ChangeInbox 스킬 파일](https://github.com/lgyEthan/changeinbox/blob/v0.1.0/.agents/skills/changeinbox/SKILL.md)을 열고 GitHub의 **Download raw file** 버튼으로 `SKILL.md`를 받습니다.
2. 검토할 저장소 안에 `.agents/skills/changeinbox/` 폴더를 만들어 `SKILL.md`를 넣습니다. 여러 저장소에서 쓸 때는 사용자 홈 폴더의 `.agents/skills/changeinbox/SKILL.md`에 저장합니다.
3. 같은 저장소를 연 Codex에서 `$changeinbox`를 선택하고 **3단계 요청문**을 보냅니다. 목록에 보이지 않으면 Codex를 다시 시작합니다. [Codex 스킬 공식 안내](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

## 예제와 설치 문제

- **작동 화면부터 보고 싶다면** [실행 예제](examples/README.md)를 따라가세요. JavaScript의 기본 요청 제한 시간을 **1초에서 3초**로 바꾼 변경과 원본 측정 결과가 들어 있어, 준비된 `changes.json`을 바로 가져올 수 있습니다.
- **Python을 찾지 못하면** `python3 --version` 또는 `python --version`으로 확인하고, VS Code 설정 `changeReview.python`에 Python 실행 파일의 경로를 지정합니다.
- **ChangeInbox 명령이 보이지 않으면** 확장 설치 여부와 저장소 폴더를 열었는지 확인합니다. Restricted Mode에서는 신뢰하는 저장소로 표시된 폴더에서 확장을 사용할 수 있습니다.

<details>
<summary>실제 VS Code에서 소스와 설명을 함께 보는 화면</summary>

![왼쪽 변경 목록, 가운데 JavaScript 코드, 오른쪽 ChangeInbox의 변경 판단과 승인 버튼](docs/images/review-card.webp)

</details>

[터미널에서 사용하기](DEVELOPMENT.md#터미널에서-사용) · [MIT 라이선스](LICENSE)
