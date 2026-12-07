# 구리 미리보기 한 줄을 고쳤더니 계산 입력도 바뀌었다

[English](README.md) · [한국어 사용 안내](../README.ko.md) · [예제 설치와 실행](../README.ko.md#예제-실행)

이 예제의 요구사항은 **FCC 구리를 한 변이 3.61 Å인 정육면체로 표시하는 것**입니다. 아래 두 그림은 같은 격자상수로 만든 셀을 v_ase에서 같은 시점과 축척으로 그린 결과입니다.

| [변경 전](before/src/copper.py) · 원시 셀 | [변경 후](after/src/copper.py) · 관용 셀 |
| --- | --- |
| ![모서리가 60도로 만나는 구리 원시 셀](images/primitive.png) | ![꼭짓점과 면 중심에 구리가 놓인 정육면체 관용 셀](images/cubic.png) |
| `bulk("Cu", "fcc", a=A)` | `bulk("Cu", "fcc", a=A, cubic=True)` |
| 변 길이 2.552655 Å · 각도 60° | 변 길이 3.61 Å · 각도 90° |
| 꼭짓점 8개 × ⅛ = **1원자** | 꼭짓점 8개 × ⅛ + 면 중심 6개 × ½ = **4원자** |

**그림에는 왜 원자가 8개와 14개 보일까요?** 셀의 경계를 알아볼 수 있도록 옆 셀과 맞닿는 원자도 표시했습니다. 꼭짓점 하나는 여덟 셀이, 면 중심 하나는 두 셀이 공유합니다. 계산할 때는 그림에 보이는 경계 복사본을 넣지 않습니다.

`fcc`만 지정하면 [ASE](https://docs.ase-lib.org/_modules/ase/build/bulk.html)는 가장 작은 반복 단위인 원시 셀을 선택합니다. 왼쪽을 돌려도 셀의 각도는 변하지 않습니다. 오른쪽처럼 정육면체로 보려면 생성 단계에서 `cubic=True`를 지정해야 합니다. 셀 부피와 원자 수가 함께 네 배가 되므로 원자당 부피는 양쪽 모두 11.76147025 Å³입니다.

[VS Code에서 본 코드 차이](../docs/images/ko/review-diff.png) · [에너지 테스트가 놓친 입력 확인](../docs/images/ko/review-metrics.png) · [검토 과정 영상](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/docs/images/ko/workflow.mp4)

## 무엇을 승인할까?

1. **C-001 · 미리보기**에서 코드를 비교하고 카드 상단의 **검증 1건**을 엽니다. 60°가 90°로 바뀌었음을 확인하고 승인합니다.
2. **C-002 · 재발 방지**에서 [기존 테스트](before/test/test_copper.py)와 [새 테스트](after/test/test_copper.py)를 비교합니다. 두 셀 모두 구리입니다. 원소만 검사하면 같은 문제가 반복되므로 원자 수, 각도와 세 변의 길이를 검사하는 변경도 승인합니다.
3. **C-003 · 에너지 계산**에서 [변경 전](before/src/energy.py)에는 계산용 원시 셀을 따로 만들던 자리에 [미리보기 함수 호출](after/src/energy.py#L7)이 들어간 것을 확인합니다. **검증 1건**을 열면 EMT에 넘긴 원자는 1개에서 4개로 늘었습니다. 에너지를 원자 수로 나눈 결과는 10⁻⁸ eV 이내로 일치합니다. [에너지 테스트](after/test/test_energy.py)는 유지할 가치가 있지만 입력 크기는 검사하지 않습니다. 테스트 구간만 확인하고 7행에 “계산에만 원시 셀을 다시 써 주세요”라고 수정 요청을 남깁니다.
4. **C-004 · 문서**는 [두 곳에 같은 셀을 쓴다는 설명](after/README.md)이 계산 방식에 달려 있으므로 보류합니다.

**개발 채팅 인계**를 누르고 복사된 요청문을 원래 AI 채팅에 붙여 넣습니다. 첫 대화에서 “C-003의 테스트를 유지하면서 계산에만 원시 셀을 써도 될까?”라고 물을 수 있습니다. 실제 수정은 범위를 정한 뒤 별도로 요청합니다.

## 직접 실행해서 확인하기

설치 후 생성한 `copper-cell` 폴더에서 아래 두 명령을 실행합니다. [셀 검사](cell_probe.py)와 [계산 검사](energy_probe.py)는 각각 Git 기준 버전과 작업 폴더의 코드를 별도 Python 프로세스에서 실행합니다. 아래 결과는 제공된 수정안을 그대로 둔 상태의 값입니다.

```sh
python .change-review/ai/cell_probe.py
python .change-review/ai/energy_probe.py
```

| 직접 확인한 항목 | 변경 전 | 수정안 |
| --- | ---: | ---: |
| 미리보기 원자 수 | 1 | 4 |
| 원자당 부피(Å³) | 11.76147025 | 11.76147025 |
| EMT에 전달한 원자 수 | 1 | 4 |
| 원자당 에너지(eV) | −0.0056815114 | −0.0056815114 |

원자 수가 네 배라는 결과만으로 실행 시간이나 메모리 증가량을 알 수는 없습니다. 수정 요청을 반영하면 계산 검사의 기대값도 새 요구사항에 맞춰 바꿔야 합니다.

ChangeInbox 저장소 루트에서 아래 명령을 실행하면 변경 전후 테스트와 렌더링용 좌표를 재현할 수 있습니다.

```sh
(cd examples/before && python -B -m unittest discover -s test -v)
(cd examples/after && python -B -m unittest discover -s test -v)
python -B examples/render_inputs.py ../copper-render-inputs
```

[회귀 검사](../tests/test_python_demo.py)는 임시 복사본에서 예전 미리보기 함수에 새 테스트가 실패하는지, 미리보기 수정은 유지하고 계산 함수만 원복했을 때 네 테스트가 모두 통과하는지 확인합니다.

[렌더링 입력 생성기](render_inputs.py)는 그림용 좌표만 별도 파일로 저장합니다. v_ase 0.3.8에서 760×760 직교 투영으로 두 그림을 만들었습니다. 이 예제는 ChangeInbox를 위해 작성했으며 ASE 자체의 결함을 다루지 않습니다. [출처](../THIRD_PARTY.md)
