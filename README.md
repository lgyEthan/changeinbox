# ChangeInbox

**AI가 바꾼 코드를 설명과 함께 받아보고, 변경별로 승인하는 VS Code 확장입니다.** 사용 중인 AI가 작성한 변경 이유, 영향, 검증 결과를 실제 소스 옆에서 읽을 수 있습니다.

[설치 파일 받기](https://github.com/lgyEthan/changeinbox/releases/latest) · [내 코드 검토하기](#내-코드-검토하기) · [실행 예제](examples/README.md)

![VS Code 왼쪽의 변경 목록, 가운데 수정된 자바스크립트 코드, 오른쪽 ChangeInbox 설명 카드와 승인 버튼](docs/images/review-card.webp)

## 주요 기능

- **설명에서 소스로 이동** · 변경의 이유와 영향을 읽고, 카드의 번호를 눌러 정확한 코드 줄로 이동합니다. 필요한 파일은 수정 전 버전과 나란히 비교할 수 있습니다.
- **검증 결과 확인** · 실제로 실행한 확인과 아직 필요한 확인을 구분합니다. 저장된 실행 기록이 있다면 전후 값과 원본 출력을 열어 볼 수 있습니다.
- **검토 순서 파악** · 리뷰 지도에서 서로 의존하는 변경과 먼저 결정할 질문을 확인합니다. 변경이 많으면 검색하거나 영향 등급으로 좁힐 수 있습니다.
- **변경마다 결정** · `Approve`(승인), `Request revision`(수정 요청), `Reject`(반려), `Hold`(보류)로 판단을 기록합니다. 승인한 코드가 다시 바뀌면 재검토 대상으로 표시합니다.

## 내 코드 검토하기

1. **설치** · VS Code 1.100 이상, Git, Python 3.9 이상을 준비합니다. [Releases](https://github.com/lgyEthan/changeinbox/releases/latest)에서 `.vsix`를 받아 VS Code의 **Extensions → … → Install from VSIX…**에서 엽니다.
2. **검토 범위 선택** · AI가 수정한 Git 저장소를 열고 명령 팔레트(macOS `⌘⇧P`, Windows·Linux `Ctrl+Shift+P`)에서 **ChangeInbox: Prepare AI Review**를 실행합니다. 수정이 커밋 전이면 `HEAD`, 커밋 후라면 수정 전 커밋을 선택합니다.
3. **AI에게 설명 요청** · 생성된 `.change-review/ai/`의 `REQUEST.md`, `review-input.json`, `changes.schema.json`을 AI에 전달하고 `changes.json`을 받습니다. AI가 같은 저장소를 읽을 수 있으면 파일 경로를 알려주면 됩니다.
4. **설명 열고 결정** · **ChangeInbox: Import AI Review**로 `changes.json`을 엽니다. 리뷰 지도에서 변경을 선택하면 소스와 설명 카드가 함께 열립니다.

Python을 찾을 수 없다는 오류가 나면 VS Code 설정의 `changeReview.python`에 Python 실행 파일의 절대 경로를 입력합니다.

## 예제로 먼저 써 보기

[자바스크립트 예제](examples/README.md)에서 요청 제한 시간을 1초에서 3초로 늘린 코드와 관련 문서를 검토해 보세요. 가져오기만 하면 바로 읽을 수 있는 설명과 실행 결과가 들어 있습니다.

![리뷰 지도에 코드 변경 C-001이 문서 변경 C-002보다 먼저 표시되고, 두 변경의 의존 관계와 승인 전에 답할 질문이 보인다](docs/images/review-map.webp)

<details>
<summary>예제의 전후 수치와 원본 출력 보기</summary>

![같은 입력에서 기본 제한 시간이 1000ms에서 3000ms로 바뀌고, 직접 지정한 500ms는 유지된 실행 결과](docs/images/evidence.webp)

</details>

[Codex 스킬](.agents/skills/changeinbox) · [터미널 사용법](DEVELOPMENT.md#터미널에서-사용) · [MIT 라이선스](LICENSE)
