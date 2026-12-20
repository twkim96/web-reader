# Web Reader 공개 도서 메타데이터 게시

## 역할 경계

Control Server의 웹리더 미리보기와 게시 작업은 전용 Python 3.14 환경을 사용합니다. 같은 Mac에서 아래 명령을 직접 실행할 때는 먼저 `source "$HOME/.local/share/runtime-envs/webreader-py314/bin/activate"`로 해당 환경을 활성화합니다.

- [Folderling과 Web Reader의 역할](../integrations/book-metadata.md#ai-메타데이터의-소유권과-전달)을 먼저 확인합니다. `--database`는 신뢰하는 `file_check` 저장소의 `.dedup_state/dedup_decisions.sqlite3`입니다. `--slots-database`는 생략하면 그 옆의 `ai_tag_slots.sqlite3`를 사용합니다.
- 게시기는 원본 DB를 읽기 전용으로 열지만 DB의 상위 두 단계에 있는 저장소의 `backend/` 모듈을 **실행**합니다. DB만 복사해서는 같은 판정이 보장되지 않습니다. 크롤러·backfill·스키마 마이그레이션은 실행하지 않습니다.
- Firestore에는 상세 정보용 `publicBookMetadataV1`과 서재 기본 카탈로그의 게시 원본인
  `publicBookCatalogIndexV1`을 게시한다.
- 요청형 `publicBookMetadataOnDemandV1`과 `publicBookCatalogDeltaV1`은 삭제하거나 덮어쓰지 않는다.

## 파일체크 수집 결과 인계

파일체크의 플랫폼 수집과 태그 대조가 끝나면 해당 작업의 비공개 `handoff-ids.json`을 사용합니다. 게시기는 수집 영수증과 검수 결과를 다시 읽어 새 연결의 작품 일치가 확인되지 않으면 AI 전용 항목까지 보류합니다. `collectionLinkHolds`는 그 수입니다. 인계 파일을 지정하면 웹 목록과 표지 색인의 기준 해시, 보류·로컬 전용 작품의 표지와 링크, 최초 표지와 수리·연결 반영 여부를 검사합니다. 삭제된 공개 ID는 별도로 검수 사유를 대조합니다.

1. 새 비공개 작업 폴더에 미리보기를 생성합니다. 아래에서 `HANDOFF`는 인계 파일 경로이고 `BATCH`는 새 작업 이름입니다. 게시 환경에 Pillow와 requests가 필요합니다.
2. 다음 명령으로 변경된 플랫폼 표지만 준비하고 `.superloopy/serial-covers/$BATCH/upload/`의 WebP만 ImageKit의 `web-reader-serial`에 올립니다. 이미 등록된 파일은 건너뜁니다. 후보가 0개이면 준비와 등록을 생략합니다.

```sh
WORK=".superloopy/serial-covers/$BATCH"
PREVIEW="$WORK/dry/discovery.v1.json"
python3 -B scripts/publish-book-metadata.py --handoff "$HANDOFF" --discovery-output "$PREVIEW" --shelf-manifest-output "$WORK/dry/shelf-manifest.v1.json"
python3 -B scripts/serial_covers.py check "$PREVIEW"
python3 -B scripts/serial_covers.py prepare "$PREVIEW" "$BATCH"
```

3. 표지 색인 변경 전에 동일한 게시 명령에 `--expected-generation`과 검토한 `discoveryOutput.generation` 값을 추가합니다. 업로드 후 `python3 -B scripts/serial_covers.py verify "$PREVIEW" "$BATCH"`를 실행하면 검증한 색인이 `$WORK/serialCoverKeys.json`에 준비됩니다. 원본과 CDN 크기·픽셀, 대상 집합, 준비한 WebP 해시가 모두 일치해야 합니다.
4. 운영 게시 시 `--project web-novel-viewer --apply`를 추가하고 두 출력 경로를 새 폴더로 바꿉니다. 생성한 탐색·서재 파일과 소개글 전부를 미리보기와 바이트 단위로 비교합니다. 일치하면 공개 목록을 `public/catalog/`에, 검증한 색인을 `src/lib/serialCoverKeys.json`에 반영하고 함께 배포합니다. 운영 목록의 세대, 누락 수, 세 플랫폼 상세 표지를 확인합니다. 인계 해시가 바뀌었으면 파일체크에서 새 인계를 생성합니다.

## 일반도서 서점 정보

[일반도서 선별기](../../scripts/general_books.py)는 현재 파일과 수집 근거가 일치하는 완료 건에서 알라딘·YES24 상품 URL과 ISBN을 확인합니다. 세 웹소설 플랫폼에 이미 연결된 작품 키는 기존 플랫폼을 유지합니다. 같은 키에 여러 서점 상품이 연결되면 판본을 확정할 때까지 제외합니다. EPUB에서만 얻은 정보와 로컬 표지 경로는 공개하지 않습니다.

기존 서점 상품의 표지·소개글 등 공개 자료 자체를 다시 수집할 때는 저장소 루트에서 `python3 scripts/publish-book-metadata.py --refresh-general`을 실행합니다. 이 작업은 서점 공개 상품 페이지의 ISBN을 대조하고 [공개 상품 자료](../../scripts/general_book_products.json)에 제목·작가·표지 URL·소개글·ISBN만 갱신합니다. 변경분을 검토하고 게시할 인덱스와 함께 커밋합니다. 미리보기와 게시는 새로 확정된 URL·ISBN이 저장된 상품 자료와 다를 때만 해당 상품을 자동 조회합니다. 전체 상품 자료를 갱신하기 전까지는 해당 상품을 게시할 때 다시 대조합니다. 상품 자료와 현재 원본 양쪽에서 확인한 작품에 같은 AI 검수와 연결 보류 규칙을 적용합니다.

## 일반도서 표지 이전

[표지 목록](../../src/lib/generalBookCovers.json)은 공개 작품 ID와 배포용 WebP의 SHA-256만 연결합니다. 플랫폼이 비었거나 일반도서 링크만 있는 작품에 적용합니다. 시리즈·카카오페이지·노벨피아가 연결되면 해당 플랫폼의 기존 표지 처리를 따릅니다. 서점 연결 여부와 태그는 바뀌지 않습니다. 정렬 순서는 상품 연결 작품, 표지가 있는 태그 전용 작품, 표지가 없는 태그 전용 작품입니다.

갱신할 때는 폴더링의 현재 검수 근거와 공개 목록을 대조하고 원본을 로컬에 보관합니다. 부가 정보를 제거한 WebP를 해시 이름으로 ImageKit의 `web-reader-general` 폴더에 올립니다. 공개 주소에서 다운로드한 이미지를 디코딩해 크기와 내용을 대조한 뒤 목록을 갱신하고 앱을 배포합니다. 비공개 파일 ID, 원본 경로, API 키는 게시하지 않습니다. 카탈로그 게시만으로 새 이미지가 업로드되지는 않습니다.

탐색과 정보창은 [전용 경로](../../src/lib/generalBookCover.ts)를 직접 읽으며 실패하면 생성 표지를 사용합니다. 서재는 기존 캐시와 내장 표지를 우선하고, 외부 표지가 필요할 때 ImageKit 다음으로 기존 서점 주소를 시도합니다. 목록에서 해당 항목을 빼고 재배포하면 이전 조회 방식으로 복귀합니다.

## 파일별 검수 표지 게시

파일체크는 원본과 검수 근거를 관리합니다. 웹리더 [게시 도구](../../scripts/file_covers.py)는 신뢰하는 파일체크의 backend 모듈을 실행하고 SQLite를 읽기 전용으로 엽니다. 탐색 인덱스를 만드는 게시 결과의 `discoveryOutput.fileCovers.pendingWorks`가 0보다 크면 해당 인덱스를 체크아웃한 상태로 아래 절차를 실행합니다. 파일체크만 변경된 경우에도 `check`로 점검할 수 있습니다. `unmatchedFiles`는 공개 ID가 없는 파일 수이고 `reviewNeeded`는 출처·제목·기존 상품 연결을 재검토할 파일 수입니다. 두 수치 모두 전체 검수분 기준입니다.

1. 저장소 루트에서 Python 환경에 Pillow와 requests를 설치합니다. 기존 환경이 있으면 재사용합니다. 파일체크 위치가 다르면 각 명령에 `--folderling <저장소>`를 붙입니다.
2. 새 작업 이름으로 후보를 준비합니다. 현재 원본과 일치하는 검수 완료 파일 중 공개 ID가 정확히 일치하고 기존 표지가 없는 작품만 포함합니다. 부 번호(`part_num`)와 권 번호(`volume_num`) 순으로 가장 앞 권을 우선하고 같은 순서에서는 해시를 확인한 공식 표지를 우선합니다. 번호가 없는 항목은 뒤로 보냅니다. 내장 표지를 읽을 수 없으면 다음 권을 시도하고 선택한 부·권과 대체 여부를 로컬 `selection.json`에 남깁니다. 고정 해시가 다르면 보류합니다. 동순위 충돌은 `conflicts/<공개 ID의 SHA-256>/`에 분리합니다. 검수 후 공개 ID를 WebP 해시에 매핑한 로컬 JSON을 `--choices <경로>`로 지정해 새 작업 이름으로 다시 준비하고 게시할 때도 같은 옵션을 사용합니다.
3. `.superloopy/file-covers/<작업 이름>/upload/`의 WebP만 ImageKit 미디어 라이브러리의 `web-reader-general`에 올립니다. 중복은 건너뜁니다. 원본과 검수 자료는 로컬에 유지합니다.
4. `publish`는 검수와 원본을 다시 대조하고 공개 주소 전체의 이미지 크기와 픽셀을 확인한 후 [웹리더 표지 목록](../../src/lib/fileBookCovers.json)만 갱신합니다. 실패하면 목록은 유지됩니다. 다시 `check`로 잔여 후보를 점검하고 변경분을 검토한 뒤 웹리더를 배포합니다. Firestore 쓰기는 필요 없습니다.

```bash
python3 -m venv .superloopy/covers/env
.superloopy/covers/env/bin/python -m pip install Pillow requests
py=.superloopy/covers/env/bin/python
"$py" scripts/file_covers.py check
"$py" scripts/file_covers.py prepare batch-001
# ImageKit에 upload 폴더의 WebP만 올린 뒤 실행
"$py" scripts/file_covers.py publish batch-001
"$py" scripts/file_covers.py check
```

공식 제목의 완결 표식이나 부제 때문에 일치 검사에서 빠진 작품, 기존 AI 검수가 없는 EPUB은 원작과 표지를 개별 확인한 뒤에만 처리합니다. `check`, `prepare`, `publish`에 같은 `--reviewed <비공개 JSON 경로>`를 지정합니다. JSON은 공개 작품 ID별로 `title`(공개 제목), `source`(플랫폼 코드 또는 `epub`), `referenceTitle`(실제 참조명), `product`(공식 상품 URL), `image`(검수한 원본 이미지 URL), `sha256`(원본 바이트의 SHA-256)을 저장합니다. EPUB에서는 두 URL을 모두 `null`로 둡니다. 검수 자료는 로컬에만 보관합니다. 다른 작품의 상품 URL, 변경된 출처나 이미지, 오래된 파일은 허용하지 않습니다. 제목 끝의 완결 표식을 일괄 제거하지 않습니다.

공개 목록에는 작품 ID, 이미지 SHA-256, 검수에서 확인된 연재 플랫폼 코드만 둡니다. 이후 정식 표지가 들어오면 정식 표지를 우선합니다. 잘못 연결된 항목은 목록에서 제거하고 다시 배포합니다. 파일체크의 검수 취소나 표지 변경이 이미 게시한 항목을 자동으로 지우거나 교체하지 않습니다.

## 연재작 표지와 중복 항목

기존 플랫폼 표지 주소를 카탈로그에 그대로 둡니다. [연재작 표지 조회](../../src/lib/serialBookCover.ts)는 원본 주소 전체를 UTF-8로 인코딩한 SHA-256을 파일명으로 사용합니다. WebP를 ImageKit의 `web-reader-serial` 폴더에 올리고 공개 주소의 크기와 이미지를 대조합니다. 검증한 해시 앞 12자를 중복 없이 정렬해 [조회 목록](../../src/lib/serialCoverKeys.json)에 반영합니다. 실제 요청 주소는 전체 해시를 사용합니다. 새 주소와 미등록 주소는 기존 경로로 읽으며, 미러를 읽지 못해도 기존 플랫폼의 표지 조회를 다시 시도합니다. 주소가 그대로인 이미지의 교체는 원본 비교와 별도 갱신이 필요합니다.

탐색에서 작가명이 앞에 붙은 AI 전용 항목은 정규화한 작가명(2자 이상)과 전체 제목(4자 이상)이 일치하는 연결 작품이 하나일 때 그 작품으로 표시합니다. 기존 ID로도 상세 화면이 열리며 원본 문서와 독서 기록은 변경하지 않습니다.

## AI 태그만 있는 일반도서

세 플랫폼과 확정된 서점 상품이 없어도 현재 원본과 검수 상태를 확인한 주·부 태그가 하나 이상 있으면 정제한 제목과 태그로 게시합니다. 상품 연결 보류, 검수에서 제외한 판정, 타 작품이 점유하거나 여러 후보가 공유하는 별칭은 제외합니다. 이때 플랫폼 링크 배열은 비우고 서재의 일반도서 비트를 사용합니다. 작가, 표지 URL, 소개글이나 조회 수를 추정하지 않습니다. 게시 미리보기의 `aiOnlyTitles`로 수를 확인합니다.

파일체크의 변경은 다음 카탈로그 게시와 앱 배포에 반영됩니다. 같은 작품 키에 정식 플랫폼이나 확정한 서점 정보가 생기면 정식 정보를 우선합니다. 직전 탐색 파일에 있는 기존 작품 ID를 우선하므로 미리보기와 게시에 같은 기준 파일을 사용합니다.

## 로컬 파일명 표준화 호환

파일체크의 파일명 표준화는 같은 로컬 파일 ID와 작품 키를 보존합니다. 게시기는 선택적 `filename_standardization_history` 원장에서 같은 활성 작품·확인된 원본 SHA의 예전 **파일명 조회 해시**를 기존 우선순위로 이어받습니다. 새 이름은 파일 변경이 완료된 뒤 공식·서점·AI 조회를 차지하지 않는 보조 해시로만 사용합니다. 보조 해시가 이미 예약되거나 여러 작품에 걸리면 추가하지 않습니다. 중단된 작업의 새 이름은 게시하지 않고, 원래 파일명이나 로컬 경로·파일 ID·검수 원장은 출력하지 않습니다. 원장이 없으면 기존 게시 결과가 유지됩니다.

이름 정리 자체로 표지·태그·공개 작품 ID를 바꾸거나 게시하지 않습니다. 적용을 확인할 때 같은 기준 시각의 읽기 전용 게시 미리보기에서 기존 조회 ID와 기존 payload가 유지되는지 대조합니다.

## 미리보기와 게시

게시기는 기본 dry-run이며 원본 SQLite를 읽기 전용으로 열고 외부 쓰기를 하지 않습니다. 먼저 저장소 루트에서 `python3 scripts/publish-book-metadata.py --database <원본-SQLite-경로>`로 projection을 확인합니다. CLI 옵션과 기본 원본 경로는 [publish-book-metadata.py](../../scripts/publish-book-metadata.py)가 기준입니다. 실제 게시에는 `--apply --project <대상-project-id>`와 Admin 권한이 필요합니다. 인증 변수의 설정 방법은 [개발 가이드](../development/setup-and-checks.md)에 있습니다.

## 도서 탐색 인덱스

로컬에서 공개 탐색 인덱스를 생성합니다. 아래 명령은 Firestore에 쓰지 않지만 체크아웃의 인덱스·소개글·manifest를 갱신합니다. 비교만 할 때는 두 출력 경로를 같은 임시 디렉터리 아래로 지정합니다.

```bash
python3 scripts/publish-book-metadata.py \
  --discovery-output public/catalog/discovery.v1.json \
  --shelf-manifest-output public/catalog/shelf-manifest.v1.json
```

게시기는 같은 SQLite 읽기 스냅샷에서 공개 작품 키·제목·작가명·표지 URL·플랫폼 링크·장르·태그·정렬 수치를 뽑습니다. 로컬 파일명 별칭과 독서 기록은 출력 범위 밖입니다.

게시 대상 제목과 별칭의 기본 정규화 버전은 `1.3.4`입니다. 원본과 버전이 다르면 공개 작품 수가 급감할 수 있으므로 게시 전 미리보기의 전체 수와 AI 판정 수를 확인합니다.

게시기는 `source_conn`·`link_holds`·`provider_holds`·`exclusion_counts`를 받는 file_check 버전과 함께 사용합니다. `--skip-catalog`도 상세 연결 보류를 적용합니다. `--apply` 또는 서재 manifest 생성은 슬롯 DB가 없으면 중단합니다. 이때 카탈로그를 만들면 작품 키와 반환 판정의 개수가 다르거나 보류·충돌 처리 후 유효한 AI 판정이 0건일 때도 쓰기 전에 중단합니다. 출력 경로를 주지 않은 일반 미리보기만으로 이 조건을 확인할 수는 없습니다. `aiExclusions`는 링크와 그룹 충돌 처리 전 제목별 AI 제외 사유를 한 번씩 집계합니다. `missing_evidence`는 구형 검수 증거 누락이며 미판정(`unjudged`)과 구분합니다. `withheldTitles`와 `withheldProviderLinks`는 각각 제외한 제목과 플랫폼 연결 수입니다. 동일 플랫폼 URL로 연결된 작품들의 주·부 판정이 다르면 미판정이 섞인 경우까지 그룹 전체의 AI 태그를 제외하고 `catalog.conflictingAiGroups`에 집계합니다. 빌드에서 탐색 인덱스 내용 해시와 서재 조각 체크섬, 작품별 슬롯을 대조합니다.

[사전 변환기](../../scripts/public_book_catalog.py)는 `backend/genre_flattening.py`와 `tag_graph.py`·`tag_slots.py`·`tag_slot_store.py`를 불러옵니다. `tag_graph`는 `tag_relations.json`을, `tag_slots`는 `tag_slots.json`을 검증합니다. 탐색 인덱스의 `tagGraph`와 `tagSlots`는 서재 조각 0에도 JSON 문자열로 담깁니다. 각 형식은 `compact_tag_graph`와 `compact_tag_slots`, 주·부 판정은 [전달 계약](../integrations/book-metadata.md#ai-메타데이터의-소유권과-전달)을 따릅니다. 파일명 원문·경로·본문·판정 사유·나무위키 원문은 공개 산출물에 넣지 않습니다.

**게시 전 대조**

1. `tagGraphVersion`·`tagSlotsVersion`과 `catalog.aiJudgedTitles`·`discoveryOutput.aiJudgedBooks`를 직전 묶음과 비교합니다. 판정 일부가 빠져도 0건 방어는 통과하므로, 급감 시 `aiExclusions`와 보류 수, `catalog.conflictingAiGroups`를 먼저 확인합니다. 원인별 집계는 적용 단계가 달라 단순 합산하지 않습니다.
2. `schemaVersion`은 형식이고 `generation`은 내용 지문입니다. `shelf-manifest.v1.json`의 `discoveryGeneration`은 탐색 파일의 `generation`과 같아야 합니다. `manifest.generation`은 **서재 조각의 별도 지문**입니다. 두 종류의 지문끼리 같은 값을 요구하지 않습니다.
3. [빌드 검사](../../scripts/prepare-shelf-catalog.mjs)는 탐색 내용 해시, 조각별 체크섬, 사전, 작품별 주·부 배열을 대조합니다. 기존 묶음에서 원시 배열이 일치해도 한 상품 그룹 안에서 서로 다를 수 있습니다. 충돌한 그룹은 새 묶음에서 서재와 탐색 양쪽 모두 AI 값이 빠졌는지 별도로 확인합니다.

작가명과 소개글은 게시 대상 플랫폼에서 수집한 값만 사용합니다. 일반도서는 대조한 서점 자료를 사용하며 웹소설은 필드마다 네이버 시리즈, 카카오페이지, 노벨피아 순으로 확인해 작품당 값 하나를 선택합니다. 소개글은 기존 인기 점수 내림차순으로 묶어 탐색 인덱스 옆 `synopses/`에 파일당 약 48 KB로 출력합니다. 탐색 인덱스에는 파일과 작품을 연결하는 참조만 담습니다. 상세 페이지에서 필요한 파일을 Vercel에서 받아 브라우저 캐시로 재사용합니다. Firestore 요약·상세 문서에는 소개글을 넣지 않습니다.

탐색 인덱스를 다시 생성할 때 소개글 파일도 같은 읽기 스냅샷에서 갱신합니다. 파일명은 내용 해시로 정하며, 인기 순서나 내용이 바뀌어 묶음 구성이 달라지면 해당 파일의 주소도 바뀝니다. 인덱스와 파일을 함께 배포하며 참조가 사라진 파일은 새 산출물에서 제거합니다. 이전 주소가 404를 반환하면 플랫폼 작품 키가 최신 인덱스의 작품 하나로 연결될 때 그 작품의 소개글 주소를 사용합니다. 연결이 없거나 여러 작품으로 갈라지면 소개글을 생략합니다. 정적 파일과 게시 브랜치는 공개 범위에 있으므로 배포 대상에는 공개·재게시할 수 있는 소개글을 사용합니다.

실제 배포용 데이터 갱신은 위 명령에 `--apply --project web-novel-viewer`를 더해 실행합니다. Firestore 게시 성공 후 탐색 인덱스, 소개글 파일, `shelf-manifest.v1.json`을 함께 커밋합니다. `npm run build`는 고정된 Firestore shard 24개를 공개 읽기 API로 가져와 체크섬과 탐색 세대를 대조하고, 서재용 정적 파일 하나를 생성합니다. 브라우저는 그 파일을 읽고 요청형 변경분을 Firestore에서 합칩니다. 생성된 서재 파일에는 기존 공개 Firestore의 별칭 해시가 들어 있어 Git에서 제외합니다. 고정한 Firestore 세대 문서는 이전 커밋을 재빌드할 때도 필요합니다. PWA는 탐색·서재 파일을 처음 받아 해당 배포의 정적 캐시에 보관합니다.

## Control Server 경로

`http://127.0.0.1:9000`의 `Services` 탭에서 `Web Reader` Action Group을 엽니다.

1. **도서 메타데이터 게시 미리보기**로 문서 수, 충돌 수, generation과 최대 문서 크기를 확인합니다.
2. 프리뷰 브랜치에 서재 manifest와 부 태그 지원이 있는지 확인합니다. **도서 메타데이터 게시 + 프리뷰 배포**는 프리뷰 배포 전에 공유 Firestore를 변경합니다. [프리뷰 게시 스크립트](../../scripts/publish-book-metadata-preview.py)가 Firestore의 `web-novel-viewer` 프로젝트에 게시하고, 같은 SQLite 읽기 스냅샷으로 탐색 인덱스·소개글·서재 카탈로그 manifest를 생성합니다.
3. Firestore 게시가 성공하면 산출물을 로컬에 보관하고, 별도 작업 공간에서 `preview/mypage`에 커밋·푸시합니다. 대상 브랜치에 서재 manifest와 `aiSecondary` 지원이 없으면 공유 Firestore에 쓰기 전에 중단합니다. 지원하는 브랜치에는 탐색 파일과 짝이 맞는 서재 manifest를 반드시 포함합니다. 파일이 동일하면 새 커밋을 만들지 않습니다. Vercel 빌드가 성공하고 대상 커밋이 여전히 프리뷰 브랜치의 최신이면 완료를 기록합니다.
4. 정적 서재 카탈로그를 지원하는 프리뷰에서는 지정한 세대를 빌드에 포함합니다. 마이페이지 도서목록은 [프리뷰](https://twreader-git-preview-mypage-twkims-projects-b9c7f5a3.vercel.app/#mypage)의 새 인덱스를 읽습니다.

Action은 로컬 Web Reader 체크아웃의 게시 스크립트를 실행합니다. Firestore 인증 환경변수는 실제 게시 프로세스에 전달하며 Git·GitHub CLI에서는 제외합니다. `FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON`에 서비스 계정 JSON을 넣거나 `GOOGLE_APPLICATION_CREDENTIALS`에 로컬 서비스 계정 JSON의 절대 경로를 설정합니다. 실행 계정에는 GitHub 프리뷰 브랜치 푸시 권한과 `gh` 로그인이 필요합니다.

Firestore 게시 뒤 프리뷰 푸시나 배포 확인이 실패하면 같은 버튼으로 보관한 인덱스와 소개글 파일에서 재개합니다. 현재 SQLite를 다시 읽어 탐색 파일과 서재 세대가 모두 같을 때만 Firestore 재게시 없이 진행합니다. 다르면 보관본을 유지하고 재게시 여부를 검토합니다. 보관 파일이 없고 Firestore 게시를 별도로 마쳤다면 다음 명령으로 현재 SQLite에서 프리뷰 인덱스를 갱신할 수 있습니다. 이 명령도 프리뷰 브랜치에 푸시합니다. 두 단계 사이에 원본이 바뀌었다면 통합 게시를 실행합니다.

```bash
python3 -u scripts/publish-book-metadata-preview.py --preview-only
```

Vercel 빌드가 실패하면 로그에 표시된 커밋을 Vercel에서 재배포한 뒤 버튼을 다시 눌러 완료를 확인합니다. 상태 조회의 일시 오류는 기존 확인 시간 안에서 재시도합니다.

기존 운영 기록에는 256개 상세 bucket이 생성되어 있다. 실제 대상의 기존 문서를 확인한 정기 갱신에서는 `--allow-create`를 사용하지 않는다. 최초 생성이 필요하면 dry-run 결과와 대상 프로젝트를 먼저 확인한다.
compact catalog는 새 immutable generation을 생성·검증한 뒤 manifest를 마지막에 전환한다.

## `file_check` 원본을 먼저 갱신해야 할 때

Control Server의 `file_check` Action Group은 SQLite 원본을 갱신하는 별도 작업이다.

- `플랫폼 인기 DB 업데이트`: 신규 작품과 미수집 플랫폼·장르·태그 수집
- `기존 플랫폼 인기값 갱신`: 이미 성공한 작품의 증가한 조회·다운로드·추천 수 갱신
- `플랫폼 실패 결과 재검사`: 명시적으로 실패 상태를 다시 조회할 때만 실행

원본이 이미 최신이면 이 작업들은 생략하고 Web Reader 게시만 실행한다.

## 검증과 문서

프리뷰 게시기는 하위 게시기도 같은 Python으로 실행합니다. 해당 환경에서 Folderling 모듈이 로드되는지 먼저 확인합니다. `npm run test:publisher`의 [test_public_book_catalog.py](../../tests/test_public_book_catalog.py)는 [public_book_catalog.py](../../scripts/public_book_catalog.py)와 게시 스크립트를 직접 불러 projection 생성·게시 계약을 검사합니다. dry-run·fixture 검사와 실제 Firestore 게시 성공은 구분합니다. 공개 API와 base/delta 소유권은 [연동 계약](../integrations/book-metadata.md), 운영 진입점은 [문서 지도](../SPEC.md)에 있습니다.
