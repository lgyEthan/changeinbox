# ChangeInbox

AI가 수정한 Git 변경을 소스와 나란히 검토하고 변경별로 승인·수정 요청·반려·보류를 기록하는 VS Code 확장입니다.

1. Git 저장소를 열고 **ChangeInbox: Prepare AI Review**를 실행합니다. 아직 커밋되지 않은 수정에는 `HEAD`, 이미 커밋한 수정에는 변경 전 커밋을 기준으로 선택합니다.
2. `.change-review/ai/`의 `REQUEST.md`, `review-input.json`, `changes.schema.json`을 사용 중인 AI에게 전달합니다.
3. **ChangeInbox: Import AI Review**로 돌아온 `changes.json`을 가져옵니다. 검토 지도에서 변경을 고르고 소스와 설명을 함께 확인합니다.

Git과 Python 3.9 이상이 필요합니다. Python을 찾지 못하면 `changeReview.python`에 실행 파일의 절대 경로를 입력합니다. Codex용 설명 작성 스킬이 VSIX에 포함됩니다.
