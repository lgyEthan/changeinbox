# ChangeInbox

[English](README.md) · **한국어**

**AI가 고친 코드를 VS Code에서 작업별로 검토하고, 내 판단과 메모를 원래 개발하던 채팅에 돌려보냅니다.**

“미리보기만 고쳐 달랬는데 계산 코드와 테스트, 문서까지 바뀌었네. 테스트는 살리고 이 한 줄만 다시 고쳐 달라고 하려면 어떻게 하지? 나중에 커밋도 따로 하고 싶은데.”

**수정 요청 → 작업별 코드 검토 → 원래 채팅에 메모 전달 → 재검토 → 승인한 작업별로 커밋**

[VS Code 확장 다운로드](https://github.com/lgyEthan/changeinbox/releases/download/v0.3.1/changeinbox-0.3.1.vsix) · [검토 과정 MP4 다운로드](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/docs/images/ko/workflow.mp4) · [예제 실행](#예제-실행) · [내 코드 검토](#내-코드-검토)

[![실제 VS Code에서 미리보기 수정과 계산 결과를 비교하고 한 줄에 메모한 뒤 작업별 검토 결과를 인계하는 과정](docs/images/ko/workflow.gif)](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/docs/images/ko/workflow.mp4)

*실제 VS Code 화면 5장으로 만든 21.5초 영상입니다.* [작업별 검토 화면](docs/images/ko/review-groups.png) · [인계 문서 보기](docs/images/ko/review-handoff.png) · [분자 움직임 비교로 이동](#코드-한-줄만-보고-판단하기-어려울-때)

## 내 코드 검토

**[ChangeInbox 스킬](.agents/skills/changeinbox/SKILL.md)**은 AI가 Git 변경 내역을 어떤 기준으로 묶고 설명할지 정합니다. **VS Code 확장**은 카드 옆에 실제 코드를 열고 내 판단을 기록합니다. **원래 개발하던 채팅**은 앞서 논의한 이유와 내 피드백을 함께 읽고 다음 수정을 맡습니다. 같은 작업 폴더의 파일로 연결되므로 별도 MCP 서버나 새 AI 계정이 필요 없습니다.

### 1. 평소 쓰던 채팅에서 수정을 요청합니다

> 구리 결정 미리보기에 한 변이 3.61 Å인 정육면체가 나오게 고쳐 줘. 같은 문제가 다시 생기면 잡을 테스트도 추가해. 에너지 계산은 그대로 둬. 테스트까지 돌리고 내가 먼저 검토할 수 있게 커밋은 하지 마.

이미 수정한 코드가 많다면 바로 2단계로 가세요. 검토를 끝낼 때까지 처음 수정하기 직전의 커밋을 비교 기준으로 유지합니다.

### 2. 같은 AI에게 작업별로 설명을 부탁합니다

VS Code에서 AI가 수정한 Git 폴더를 열고 명령 팔레트에서 **ChangeInbox: AI 검토 준비**를 실행합니다. 아직 커밋하지 않은 변경만 보려면 `HEAD`를, 이미 커밋한 변경까지 보려면 첫 수정 직전 커밋을 선택합니다. 확장이 `.change-review/ai/`에 변경 내역과 작성 규칙, 스킬을 준비합니다.

**원래 채팅에 붙여 넣을 요청문**

> `.change-review/ai/REQUEST.md`를 읽고 ChangeInbox 스킬의 Mode A에 따라 한국어로 검토 카드를 만들어 줘. 내가 따로 결정할 수 있는 작업끼리 묶고 관련 코드, 테스트, 문서를 연결해. 이전에 무엇이 문제였고 어떻게 고쳤는지, 실제로 뭘 확인했는지 보여 줘. 내가 요청한 범위 밖의 수정은 따로 짚어 줘. `.change-review/ai/changes.json`을 저장하고 검증해. 이번에는 코드와 내 검토 기록을 건드리지 마.

VS Code에서 **ChangeInbox: AI 검토 가져오기**로 위 `changes.json`을 선택하세요. **전체 변경**에서 원하는 작업을 고르고 **파일 전체 비교**로 코드를 봅니다. 연결된 구간을 원하는 순서로 읽어도 됩니다. 다음 변경은 **Alt+J**, 이전은 **Alt+K**, 다음 미검토 변경은 **Alt+U**입니다.

### 3. 괜찮은 부분은 남기고, 걸리는 줄에만 메모합니다

[구리 미리보기 예제](examples/README.ko.md)에서 정육면체는 잘 나왔습니다. 그런데 에너지 계산에 들어가는 원자도 **1개에서 4개로** 늘었습니다. 테스트가 통과한 이유는 원자당 에너지만 비교하기 때문입니다. 이 테스트로는 계산에 원자가 몇 개 들어갔는지 알 수 없습니다.

| 내가 내린 판단 | VS Code에서 할 일 |
| --- | --- |
| 미리보기 수정과 새 테스트는 모두 좋다 | C-001과 C-002를 승인합니다. |
| 에너지 테스트는 좋지만 계산 코드 한 줄은 고쳐야 한다 | C-003의 테스트 구간은 **구간 확인**을 누릅니다. `energy.py` 7행에 **메모 → 수정 요청**을 남깁니다. |
| 계산 방식을 정한 뒤 문서를 다시 보겠다 | C-004를 **보류**합니다. 반려할 때는 AI가 이유를 알 수 있도록 메모도 남깁니다. |

> 화면에는 원자 4개가 든 정육면체를 써도 돼. 에너지 계산만 원자 1개짜리 셀로 돌려 줘. 에너지 테스트는 유지해.

![에너지 테스트는 확인했고 계산 코드 7행에만 수정 요청을 남긴 실제 VS Code 화면](docs/images/ko/review-line-note.png)

**한 줄이 왜 이렇게 바뀌었는지만 궁금하다면** 메모에 질문을 적고 **설명 요청문 복사**를 누릅니다. 같은 폴더를 읽을 수 있는 채팅에 붙여 넣으세요. VS Code에서 새로 연 채팅은 코드와 근거를 볼 수 있지만 이전 설계 논의는 모를 수 있습니다. **ChangeInbox: AI 답변 가져오기**로 `feedback-reply.json`을 열고, 납득한 뒤 직접 해결 표시를 합니다.

### 4. 원래 채팅으로 돌아가 추가 수정을 맡깁니다

파일을 저장하고 **개발 채팅 인계**를 누릅니다. 확장이 `.change-review/handoff/`에 이번 검토 기록을 저장하고 요청문을 복사합니다. **복사된 내용을 같은 작업 폴더를 읽을 수 있는 원래 개발 채팅에 붙여 넣으세요.** 확장이 채팅에 메시지를 자동 전송하지는 않습니다.

![작업별 승인과 보류, 구간별 확인 상태, 7행 수정 요청이 함께 담긴 인계 문서](docs/images/ko/review-handoff.png)

첫 요청은 **논의만** 하도록 되어 있습니다. AI가 인계 이후 파일이 바뀌었는지 확인하고, 무엇을 유지할지, 어디를 다시 고칠지, 아직 결정할 게 무엇인지 정리합니다. 범위가 맞으면 그때 수정을 허용합니다.

> 그 방향으로 계산 부분만 다시 고쳐 줘. 승인한 미리보기와 내가 확인한 테스트는 유지해. 계산기에 실제로 원자 1개가 들어가는지 검사하는 테스트를 추가하고, 문서에도 두 셀의 용도를 구분해 줘. 테스트를 돌린 뒤 관련 카드를 갱신하고 내가 다시 볼 부분을 알려 줘. 승인과 커밋, 푸시는 하지 마.

**다시 VS Code에서 확인합니다.** 기존 카드에 대한 답변은 **AI 답변 가져오기**로 `feedback-reply.json`을 엽니다. 새 카드를 포함한 전체 검토본을 받았다면 **AI 검토 가져오기**를 사용합니다. 바뀐 구간과 그 영향을 받는 카드, 미분류 변경을 확인합니다. 답변이 도착해도 메모는 직접 해결할 때까지 남습니다. 더 고칠 부분이 있다면 다시 인계하세요.

### 5. 검토를 마친 뒤 작업별로 커밋을 요청합니다

**승인은 내 검토 기록입니다.** 승인 버튼을 눌러도 Git에 파일이 스테이징되거나 커밋되지 않습니다. 반려한 코드도 작업 폴더에 남습니다. 재검토를 마치면 **개발 채팅 인계**를 한 번 더 눌러 최신 판단을 전달하세요. 원래 채팅에서 그 기록을 확인한 뒤 커밋을 별도로 요청합니다.

> 승인한 미리보기 수정과 회귀 테스트를 한 커밋으로 묶어 줘. 계산 수정과 테스트, 문서는 세 가지 모두 최신 상태로 승인됐을 때만 두 번째 커밋으로 만들어. 커밋마다 스테이징한 diff를 확인해. 내가 미리 올려 둔 다른 변경은 보존하고 보류·반려·미검토 부분과 `.change-review/`는 제외해. 같은 파일에서 안전하게 분리할 수 없으면 멈추고 어디가 겹치는지 알려 줘. 커밋별 해시와 테스트 결과, 남은 변경을 보고해. 푸시는 하지 마.

커밋은 요청을 받은 개발 AI가 Git으로 수행합니다. 이미 커밋된 변경이라면 어떤 브랜치에서 정리할지 먼저 합의하세요. [인계, 답변, 후보 브랜치 동작 방식](DEVELOPMENT.md#two-ways-to-continue-a-review)

## 코드 한 줄만 보고 판단하기 어려울 때

> 계산은 수렴했는데 CO가 붙어도 구리 위 분자가 꼼짝하지 않아. 구리 기판만 고정하고 위의 분자는 움직일 수 있게 고쳐 줘.

![실제 VS Code에서 migration.py의 변경 전후와 검토 카드의 두 결합 경로를 비교하는 화면](docs/images/ko/cotpp-diff.png)

기존 코드는 마지막 두 원자만 남기고 모두 고정했습니다. CO는 접근할 수 있었지만 그 아래 분자에 속한 **원자 77개가 전부 고정**됐습니다. 가운데 코발트 원자에는 **0.891 eV/Å**의 힘이 남아 있었는데도 최적화기가 받은 값은 0이었습니다.

```diff
- atoms.set_constraint(FixAtoms(indices=range(len(atoms) - 2)))
+ atoms.set_constraint(FixAtoms(mask=[a.symbol == "Cu" for a in atoms]))
```

[![v_ase로 렌더링한 두 경로. 오른쪽에서는 초록색 코발트가 올라오고 양쪽 모두 구리는 제자리에 있습니다.](examples/cotpp/media/ko/comparison.gif)](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/examples/cotpp/media/ko/comparison.mp4)

**마지막 확대 장면에서 초록색 원자를 보세요.** 구리만 고정한 오른쪽에서는 코발트가 처음보다 **0.431 Å** 올라옵니다. 구리 300개는 그대로입니다. 17장은 예시 모델의 결합 경로 순서입니다. 이 수치는 고정 조건이 계산을 어떻게 바꾸는지 보여 주며, 실제 물질의 변위를 예측하는 데 쓸 수 없습니다.

[전후 비교 MP4 다운로드](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/examples/cotpp/media/ko/comparison.mp4) · [모델과 측정값, 해석 범위](examples/cotpp/README.ko.md)

**이제 원래 채팅에 무엇을 다시 부탁할까요?** 수정된 고정 조건을 선택하고 아래처럼 메모한 뒤 인계합니다.

> Cu 300개는 계속 고정해 주세요. CoTPP가 다시 고정되면 실패하는 테스트를 추가해 주세요.

![VS Code에서 고정 조건을 바꾼 줄에 회귀 테스트 추가 요청을 저장한 화면](docs/images/ko/cotpp-note.png)

[요청을 반영한 테스트](examples/cotpp/followup/test_constraints.py)는 기존 코드에서 실패하고 수정한 코드에서 통과합니다. 예제를 다시 실행해 답변을 가져오니 C-001에 테스트가 두 번째 구간으로 추가됐습니다. 카드는 사람이 판단하도록 미검토 상태로 남았습니다.

## 예제 실행

[0.3.1 릴리스](https://github.com/lgyEthan/changeinbox/releases/tag/v0.3.1)에서 VSIX를 받아 VS Code 확장 보기의 **… → VSIX에서 설치**로 설치하세요. 두 예제는 VS Code 1.100 이상, Git, 활성화한 **Python 3.11 이상** 가상환경에서 실행합니다. 확장 자체는 Python 3.9 이상에서 동작합니다. 예제에는 검토 카드와 렌더링한 영상이 들어 있습니다.

```sh
git clone --depth 1 https://github.com/lgyEthan/changeinbox.git
cd changeinbox
python -m pip install . ase==3.30.0
python -B examples/create_demo.py ../copper-cell --locale ko
python -B examples/cotpp/create_demo.py ../co-binding --locale ko
code ../copper-cell
```

분자 영상 예제는 `../co-binding`을 여세요. 두 폴더 모두 **ChangeInbox: AI 검토 가져오기**에서 `.change-review/ai/changes.json`을 선택합니다. `code` 명령이 없으면 **파일 → 폴더 열기**를 사용하세요. 필요하면 `changeReview.python`에 가상환경의 Python 경로를 지정합니다.

VSIX에는 해당 릴리스의 스킬이 들어 있습니다. 위의 `pip install .` 명령은 개발 채팅에서 사용할 CLI와 [저장소의 최신 스킬](.agents/skills/changeinbox/SKILL.md)을 설치합니다. 최신 스킬로 준비하려면 VS Code의 검토 준비 명령 대신 검토 대상 폴더에서 `python -m change_review prepare --base HEAD --locale ko`를 실행하세요. 비교 기준은 2단계에 맞게 바꾸세요.

검토 파일에는 코드, 경로, 메모, 명령 출력이 들어갈 수 있습니다. 외부에 공유하기 전에 내용을 확인하세요. 검증된 AI 답변 자동 반영은 기본적으로 꺼져 있습니다. 첫 검토본과 카드 분할·병합은 직접 가져와야 합니다.

[CLI와 개발 안내](DEVELOPMENT.md) · [MIT 라이선스](LICENSE) · [외부 도구와 예제 출처](THIRD_PARTY.md)
