# 예제 · 요청 제한 시간

JavaScript 저장소에서 코드 변경 한 건과 관련 문서 변경 한 건을 검토합니다. [ChangeInbox를 설치](../README.md#내-코드-검토하기)한 뒤 Git, Python 3.9 이상, Node.js가 있는 터미널에서 실행하세요.

```sh
git clone https://github.com/lgyEthan/changeinbox.git
cd changeinbox
python examples/create_demo.py ../changeinbox-demo
```

예제는 `changeinbox` 옆에 새 폴더를 만듭니다. 같은 이름의 폴더가 있으면 다른 새 경로를 지정하세요.

| 카드 | 검토할 내용 |
| --- | --- |
| C-001 | `timeoutMs()`의 기본값을 1초에서 3초로 늘릴지 결정합니다. 같은 입력의 실행 출력에서 직접 지정한 500ms가 유지되는 것도 확인할 수 있습니다. |
| C-002 | 문서에 기본값과 재정의 방법을 알립니다. C-001을 전제로 작성됐으므로 리뷰 지도에서 그 의존 관계를 확인할 수 있습니다. |

1. VS Code에서 `changeinbox-demo` 폴더를 열고 **ChangeInbox: Import AI Review**로 `.change-review/ai/changes.json`을 선택합니다.
2. C-001에서 코드 안내를 눌러 `src/client.mjs`로 이동합니다. **Evidence → Raw output**에서 동일한 두 호출의 전후 출력을 확인합니다.
3. 카드를 읽고 C-001을 승인합니다. C-002는 문구를 고쳐 달라는 메모를 남겨 별도의 수정 요청을 기록해 봅니다.
4. 코드를 다시 편집해 저장한 다음 이전 승인에 재검토가 표시되는지 확인합니다.

예제 probe는 기준 커밋과 작업 파일을 Node.js에서 실제로 호출합니다. 관측값은 다음과 같습니다.

```json
{"before":{"default":1000,"override":500},"after":{"default":3000,"override":500}}
```

이 실행은 제한 시간 함수의 반환값을 확인합니다. 원하는 AI로 설명을 받아 보려면 `python examples/create_demo.py ../changeinbox-demo-ai --prepare-only`를 실행하고, 새 예제의 `.change-review/ai/`에 있는 `REQUEST.md`, `review-input.json`, `changes.schema.json`을 전달합니다.
