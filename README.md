# ChangeInbox

AI가 **무엇을 왜 바꿨는지** VS Code에서 코드 옆에 놓고 읽으세요. 변경마다 승인하거나 수정 요청을 남길 수 있습니다.

[VSIX 다운로드](https://github.com/lgyEthan/changeinbox/releases/latest) · [예제로 먼저 써 보기](examples/README.md)

## 설치

VS Code 1.100 이상, Git, Python 3.9 이상이 필요합니다. 다운로드한 `.vsix`를 VS Code의 **Extensions → … → Install from VSIX…**에서 선택하세요. 업데이트도 같은 방법입니다.

## 내 코드 검토하기

1. **검토 준비** · AI가 수정한 저장소를 열고 명령 팔레트에서 **ChangeInbox: Prepare AI Review**를 실행하세요. 아직 커밋하지 않았다면 `HEAD`, 이미 커밋했다면 수정 전 커밋을 기준으로 선택하세요.
2. **AI에게 설명 요청** · `.change-review/ai/`의 `REQUEST.md`, `review-input.json`, `changes.schema.json`을 사용 중인 AI에게 전달하고 `changes.json`을 받으세요.
3. **읽고 결정** · **ChangeInbox: Import AI Review**에서 `changes.json`을 여세요. 카드에서 바뀐 코드와 실행한 검증을 보고 **Approve** 또는 **Request revision**을 선택하세요. 승인 뒤 코드가 바뀌면 재검토가 표시됩니다.

Codex를 쓰면 [스킬 폴더](.agents/skills/changeinbox)를 `~/.agents/skills/`에 복사하고 `$changeinbox`로 설명 작성을 요청할 수 있습니다.

Python을 찾을 수 없다는 오류가 나면 VS Code 설정에서 `changeReview.python`을 Python 실행 파일의 절대 경로로 지정하세요.

[CLI·빌드](DEVELOPMENT.md) · [MIT 라이선스](LICENSE)
