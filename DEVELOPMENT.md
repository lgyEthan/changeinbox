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
