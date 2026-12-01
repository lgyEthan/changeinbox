# 예제 · 요청 제한 시간

작은 JavaScript 저장소에 코드 변경 한 건과 문서 변경 한 건을 생성합니다. 예제 생성기는 새 경로만 받습니다.

```sh
python examples/create_demo.py /tmp/change-review-demo
```

| 카드 | 검토할 내용 |
| --- | --- |
| C-001 | `timeoutMs()`의 기본값을 1초에서 3초로 늘릴지 결정합니다. 같은 입력의 실행 출력에서 직접 지정한 500ms가 유지되는 것도 확인할 수 있습니다. |
| C-002 | 문서에 기본값과 재정의 방법을 알립니다. C-001을 전제로 작성됐으므로 리뷰 지도에서 그 의존 관계를 확인할 수 있습니다. |

1. VS Code에서 `/tmp/change-review-demo`를 열고 **ChangeInbox: Import AI Review**로 `.change-review/ai/changes.json`을 선택합니다.
2. C-001에서 코드 안내를 눌러 `src/client.mjs`로 이동합니다. **Evidence → Raw output**에서 동일한 두 호출의 전후 출력을 확인합니다.
3. 카드를 읽고 C-001을 승인합니다. C-002는 문구를 고쳐 달라는 메모를 남겨 별도의 수정 요청을 기록해 봅니다.
4. 코드를 다시 편집해 저장한 다음 이전 승인에 재검토가 표시되는지 확인합니다.

예제 probe는 기준 커밋과 작업 파일을 Node.js에서 실제로 호출합니다. 관측값은 다음과 같습니다.

```json
{"before":{"default":1000,"override":500},"after":{"default":3000,"override":500}}
```

실제 HTTP 연결의 경과 시간은 이 예제에서 측정하지 않습니다. 원하는 AI로 같은 실습을 하려면 기존 예제와 별도의 경로에서 `python examples/create_demo.py /tmp/change-review-demo-ai --prepare-only`를 실행하고, 그 저장소의 `.change-review/ai/` 세 파일을 전달합니다.
