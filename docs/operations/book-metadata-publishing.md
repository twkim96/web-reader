# Web Reader 공개 도서 메타데이터 게시

## 역할 경계

- `file_check`가 크롤링·검증한 플랫폼 메타데이터의 원본은
  `/Users/twkim/Documents/GitHub/python/test/file_check/.dedup_state/dedup_decisions.sqlite3`이다.
- Web Reader 게시기는 이 SQLite를 `mode=ro`로 열어 SELECT만 수행한다.
- 게시기는 `file_check` 크롤러, backfill, schema migration을 실행하지 않는다.
- Firestore에는 상세 정보용 `publicBookMetadataV1`과 서재 기본 카탈로그의 게시 원본인
  `publicBookCatalogIndexV1`을 게시한다.
- 요청형 `publicBookMetadataOnDemandV1`과 `publicBookCatalogDeltaV1`은 삭제하거나 덮어쓰지 않는다.

## 미리보기와 게시

게시기는 기본 dry-run이며 원본 SQLite를 읽기 전용으로 열고 외부 쓰기를 하지 않습니다. 먼저 저장소 루트에서 `python3 scripts/publish-book-metadata.py --database <원본-SQLite-경로>`로 projection을 확인합니다. CLI 옵션과 기본 원본 경로는 [publish-book-metadata.py](../../scripts/publish-book-metadata.py)가 기준입니다. 실제 게시에는 `--apply --project <대상-project-id>`와 Admin 권한이 필요합니다. 인증 변수의 설정 방법은 [개발 가이드](../development/setup-and-checks.md)에 있습니다.

## 도서 탐색 인덱스

로컬에서 공개 탐색 인덱스를 생성합니다.

```bash
python3 scripts/publish-book-metadata.py \
  --discovery-output public/catalog/discovery.v1.json \
  --shelf-manifest-output public/catalog/shelf-manifest.v1.json
```

게시기는 같은 SQLite 읽기 스냅샷에서 공개 작품 키·제목·작가명·표지 URL·플랫폼 링크·장르·태그·정렬 수치를 뽑습니다. 로컬 파일명 별칭과 독서 기록은 출력 범위 밖입니다.

게시 대상 제목과 별칭의 기본 정규화 버전은 `1.3.4`입니다. 원본과 버전이 다르면 공개 작품 수가 급감할 수 있으므로 게시 전 미리보기의 전체 수와 AI 판정 수를 확인합니다.

게시기는 `source_conn`·`link_holds`·`provider_holds`·`exclusion_counts`를 받는 file_check 버전과 함께 사용합니다. `--skip-catalog`도 상세 연결 보류를 적용합니다. 실제 게시·서재 manifest 생성은 슬롯 DB가 없으면 중단하고, 카탈로그를 만들 때 공개 가능한 AI 판정이 0건이어도 중단합니다. `aiExclusions`는 링크와 그룹 충돌 처리 전 제목별 AI 제외 사유를 한 번씩 집계합니다. `missing_evidence`는 구형 검수 증거 누락이며 미판정(`unjudged`)과 구분합니다. `withheldTitles`와 `withheldProviderLinks`는 각각 제외한 제목과 플랫폼 연결 수입니다. 동일 플랫폼 URL로 연결된 작품들의 주·부 판정이 다르면 미판정이 섞인 경우까지 그룹 전체의 AI 태그를 제외하고 `conflictingAiGroups`에 집계합니다. 빌드에서 탐색 인덱스 내용 해시와 서재 조각 체크섬, 작품별 슬롯을 대조합니다.

인덱스에는 `file_check`의 태그 관계 사전(`tagGraph`)과 AI 슬롯 사전·작품별 슬롯 값(`tagSlots`·`aiSlots`)도 실립니다. 게시기는 장르 규칙(`backend/genre_flattening.py`)과 같은 방식으로 원본 SQLite 옆 저장소의 `backend/tag_graph.py`와 `backend/tag_slots.py`·`backend/tag_slot_store.py`를 불러오며, `tag_graph`가 `backend/tag_relations.json`을, `tag_slots`가 `backend/tag_slots.json`을 검증합니다. `tagGraph` 형식은 `{version, synonymWeight, concepts: [[대표 표기, [별칭], [[대상 개념 순번, 2(하위)|3(관련), 가중치]]]]}`이고, `tagSlots` 형식은 `{version, searchRulesVersion: 2, slots: [[이름, 최대수, 검색가능]], values: [[칸순번, 표기, [검색키], [하위부모키]]]}`이며, 사전·규칙의 소유·편집은 `file_check` 사양을 따릅니다. AI 슬롯 DB(`--slots-database`, 미지정 시 `--database` 옆 `ai_tag_slots.sqlite3`)가 있으면 `export_public_slots_tiered()`로 공개 작품 키에 해당하는 인덱스만 읽기 전용으로 추출해 `discovery.v1.json`(`tagSlots`·주 `aiSlots`·부 `aiSecondary`)과 `publicBookCatalogIndexV1`(shard 0의 `tagSlots`·`tagGraph`, 레코드별 주 `a`·부 `b` 배열)에 함께 싣습니다. 부 태그가 없는 기존 자료도 읽습니다. 부만 있는 작품은 주를 빈 배열로 저장합니다. 빌드 시 두 목록을 각각 대조합니다. Firestore의 두 사전 필드는 중첩 배열을 담은 JSON 문자열로 저장하며, 앱이 파싱하고 검증합니다. 미판정 작품은 `null`/`a` 생략을 유지하고, 사유·소장 전용 작품·나무위키 원문은 공개 산출물에 넣지 않습니다. 요약의 `tagGraphVersion`·`tagSlotsVersion`·`aiJudgedTitles`·`aiJudgedBooks`로 실린 사전 판과 반영 건수를 확인합니다. 사전·판정이 바뀌면 generation도 바뀝니다. `schemaVersion`은 파일 형식, `generation`은 공개 인덱스 내용의 해시입니다. 출력 내용이 같으면 생성 시각이 달라도 같은 파일이 나옵니다. 요약에 표시되는 generation, 작품 수와 크기를 확인합니다.

작가명과 소개글은 게시 대상 플랫폼에서 수집한 값만 사용합니다. 필드마다 네이버 시리즈, 카카오페이지, 노벨피아 순으로 확인해 작품당 값 하나를 선택합니다. 소개글은 기존 인기 점수 내림차순으로 묶어 탐색 인덱스 옆 `synopses/`에 파일당 약 48 KB로 출력합니다. 탐색 인덱스에는 파일과 작품을 연결하는 참조만 담습니다. 상세 페이지에서 필요한 파일을 Vercel에서 받아 브라우저 캐시로 재사용합니다. Firestore 요약·상세 문서에는 소개글을 넣지 않습니다.

탐색 인덱스를 다시 생성할 때 소개글 파일도 같은 읽기 스냅샷에서 갱신합니다. 파일명은 내용 해시로 정하며, 인기 순서나 내용이 바뀌어 묶음 구성이 달라지면 해당 파일의 주소도 바뀝니다. 인덱스와 파일을 함께 배포하며 참조가 사라진 파일은 새 산출물에서 제거합니다. 이전 주소가 404를 반환하면 플랫폼 작품 키가 최신 인덱스의 작품 하나로 연결될 때 그 작품의 소개글 주소를 사용합니다. 연결이 없거나 여러 작품으로 갈라지면 소개글을 생략합니다. 정적 파일과 게시 브랜치는 공개 범위에 있으므로 배포 대상에는 공개·재게시할 수 있는 소개글을 사용합니다.

실제 배포용 데이터 갱신은 위 명령에 `--apply --project web-novel-viewer`를 더해 실행합니다. Firestore 게시 성공 후 탐색 인덱스, 소개글 파일, `shelf-manifest.v1.json`을 함께 커밋합니다. `npm run build`는 고정된 Firestore shard 24개를 공개 읽기 API로 가져와 체크섬과 탐색 세대를 대조하고, 서재용 정적 파일 하나를 생성합니다. 브라우저는 그 파일을 읽고 요청형 변경분을 Firestore에서 합칩니다. 생성된 서재 파일에는 기존 공개 Firestore의 별칭 해시가 들어 있어 Git에서 제외합니다. 고정한 Firestore 세대 문서는 이전 커밋을 재빌드할 때도 필요합니다. PWA는 탐색·서재 파일을 처음 받아 해당 배포의 정적 캐시에 보관합니다.

## Control Server 경로

`http://127.0.0.1:9000`의 `Services` 탭에서 `Web Reader` Action Group을 엽니다.

1. **도서 메타데이터 게시 미리보기**로 문서 수, 충돌 수, generation과 최대 문서 크기를 확인합니다.
2. 프리뷰 브랜치에 서재 manifest와 부 태그 지원이 있는지 확인합니다. **도서 메타데이터 게시 + 프리뷰 배포**는 프리뷰 배포 전에 공유 Firestore를 변경합니다. [프리뷰 게시 스크립트](../../scripts/publish-book-metadata-preview.py)가 Firestore의 `web-novel-viewer` 프로젝트에 게시하고, 같은 SQLite 읽기 스냅샷으로 탐색 인덱스·소개글·서재 카탈로그 manifest를 생성합니다.
3. Firestore 게시가 성공하면 산출물을 로컬에 보관하고, 별도 작업 공간에서 `preview/mypage`에 커밋·푸시합니다. 서재 카탈로그 manifest를 사용하는 프리뷰에는 같은 세대의 manifest도 포함합니다. 파일이 동일하면 새 커밋을 만들지 않습니다. Vercel 빌드가 성공하고 대상 커밋이 여전히 프리뷰 브랜치의 최신이면 완료를 기록합니다.
4. 정적 서재 카탈로그를 지원하는 프리뷰에서는 지정한 세대를 빌드에 포함합니다. 마이페이지 도서목록은 [프리뷰](https://twreader-git-preview-mypage-twkims-projects-b9c7f5a3.vercel.app/#mypage)의 새 인덱스를 읽습니다.

Action은 로컬 `/Users/twkim/Documents/web_reader`의 게시 스크립트를 실행합니다. Firestore 인증 환경변수는 실제 게시 프로세스에 전달하며 Git·GitHub CLI에서는 제외합니다. `FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON`에 서비스 계정 JSON을 넣거나 `GOOGLE_APPLICATION_CREDENTIALS`에 로컬 서비스 계정 JSON의 절대 경로를 설정합니다. 실행 계정에는 GitHub 프리뷰 브랜치 푸시 권한과 `gh` 로그인이 필요합니다.

Firestore 게시 뒤 프리뷰 푸시나 배포 확인이 실패하면 같은 버튼으로 보관한 인덱스와 소개글 파일에서 재개합니다. 현재 SQLite를 다시 읽어 탐색 파일과 서재 세대가 모두 같을 때만 Firestore 재게시 없이 진행합니다. 다르면 보관본을 유지하고 재게시 여부를 검토합니다. 보관 파일이 없고 Firestore 게시를 별도로 마쳤다면 다음 명령으로 현재 SQLite에서 프리뷰 인덱스를 갱신할 수 있습니다. 이 명령도 프리뷰 브랜치에 푸시합니다. 두 단계 사이에 원본이 바뀌었다면 통합 게시를 실행합니다.

```bash
/opt/anaconda3/bin/python3 -u scripts/publish-book-metadata-preview.py --preview-only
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

`npm run test:publisher`의 [test_public_book_catalog.py](../../tests/test_public_book_catalog.py)는 [public_book_catalog.py](../../scripts/public_book_catalog.py)와 게시 스크립트를 직접 불러 projection 생성·게시 계약을 검사합니다. dry-run·fixture 검사와 실제 Firestore 게시 성공은 구분합니다. 공개 API와 base/delta 소유권은 [연동 계약](../integrations/book-metadata.md), 운영 진입점은 [문서 지도](../SPEC.md)에 있습니다.
