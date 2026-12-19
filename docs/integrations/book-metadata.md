# 공개 메타데이터와 표지 API

## AI 메타데이터의 소유권과 전달

| 바꿀 내용 | 담당 프로젝트와 진입점 |
| --- | --- |
| 태그 사전, AI 판정·검수, 비공개 근거와 공개 가능 여부 | **Folderling (`file_check`)**. `tag_slot_pilot.py`, `tag_metadata_review.py`와 `backend/tag_slot_store.py`의 `export_public_slots_tiered` |
| 공개 대상 선별·변환, 탐색·서재 파일 생성 | **Web Reader**. [가져오기와 작품 묶기](../../scripts/public_book_catalog.py)의 `load_tag_slots_export`·`reconcile_work_tags`, [게시기](../../scripts/publish-book-metadata.py), [탐색 인덱스](../../scripts/public_book_discovery.py) |
| 서재 검색·필터, 탐색·추천, 작품 연결 | **Web Reader**. [서재와 마이페이지](../SPEC/library-and-files.md#책장), [탐색 파서](../../src/lib/bookDiscovery.ts), [서버 작품 판별](../../src/server/mypage/catalog.ts) |

Web Reader는 공개 후보 작품 키를 정렬한 뒤 같은 순서로 주·부 판정을 받습니다. 발행기는 `source_conn`으로 원본을 대조하게 하고 `link_holds`는 작품 전체, `provider_holds`는 해당 플랫폼 연결만 제외합니다. 남은 플랫폼이 없으면 작품도 제외합니다. `exclusion_counts`는 진단용 사유별 집계입니다. **AI 판정이 없다는 것과 작품 연결을 보류했다는 것은 다릅니다.** 전자는 정상 플랫폼 정보만으로 표시할 수 있습니다.

게시 결과의 대응은 다음과 같습니다. 배열 원소는 해당 배포의 슬롯 사전 인덱스입니다.

| 판정 | 탐색 인덱스 | 서재 레코드 |
| --- | --- | --- |
| 주 / 부 | `aiSlots` / `aiSecondary` | `a` / `b` |
| 부만 있음 | 주 `[]`, 부 배열 | `a: []`와 `b` |
| 미판정 | 해당 작품의 주 `null` | `a` 생략 |

기존 부 태그 없는 묶음도 읽습니다. 화면에서 메타데이터를 다시 요청하는 API는 플랫폼 자료를 갱신할 뿐, Folderling의 AI 판정을 새로 만들거나 검수 보류를 해제하지 않습니다. AI 판정 자체가 잘못됐으면 원본을 먼저 고치고 [게시 절차](../operations/book-metadata-publishing.md#도서-탐색-인덱스)를 따릅니다.

## 데이터 흐름

공개 도서 정보는 file_check 원본에서 게시한 상세 `publicBookMetadataV1`과 compact `publicBookCatalogIndexV1`, 앱 요청으로 수집한 `publicBookMetadataOnDemandV1`과 `publicBookCatalogDeltaV1`을 사용합니다. 책장은 Vercel이 배포한 정적 기본 카탈로그에 Firestore의 요청형 변경분을 합칩니다. 정적 파일을 처음 가져올 수 없으면 기존 Firestore 기본 카탈로그를 읽습니다. 각 세대는 manifest와 체크섬으로 검증합니다. 새 세대가 불완전하면 이전 유효 캐시를 유지합니다.

여러 작품 키에 걸치는 별칭은 자동 연결하지 않습니다. 탐색 목록에서 AI 값이 잘못된 행은 해당 행의 AI 분류를 생략하고, 같은 상품 그룹의 주·부 판정이 다르면 그룹 전체에서 AI 분류를 숨깁니다. 서버에서도 파일명 별칭이 서로 다른 작품 그룹에 연결되면 독서 기록을 미확정으로 남깁니다. 기본 또는 추가 카탈로그 세대가 바뀌면 서재와 열린 필터창, 목록 복귀 시 장르·태그·AI 필터의 숫자 선택을 비웁니다. 검색어·파일 형식·출처·제외 태그 이름은 유지합니다.

도서 정보창의 요청 버튼은 현재 카탈로그·메타데이터 상태를 확인해 필요한 경우 표시합니다. metadata 부재·모호한 작품·제공자 오류를 기존 정보로 위장하지 않습니다. 요청형 검색 플랫폼은 네이버 시리즈·카카오페이지·노벨피아입니다. [일반도서](../operations/book-metadata-publishing.md#일반도서-서점-정보)는 정식 게시본에서만 제공하며 조회 수와 플랫폼 태그가 비어 있어도 요청형 검색으로 교체하지 않습니다. 파일명 alias와 query title은 서버에서 정규화하고 기존 신뢰 가능한 상세 제목이 있으면 사용합니다.

도서 정보, 표지, 읽은 책에서 같은 공개 메타데이터 문서를 동시에 읽으면 진행 중 조회를 공유합니다. 서재와 리더는 같은 앱 실행에서 검증한 정적 기본 카탈로그를 재사용합니다. 서버에서 요청형 변경분을 확인한 뒤 1분 내 일반 진입에서는 해당 manifest를 다시 조회하지 않습니다. 명시적 다시 시도, 온라인 복귀, 앱이 요청한 메타데이터 게시 반영 시에는 바로 확인합니다. 확인 실패나 오프라인 응답은 확인 시각을 갱신하지 않습니다. 세대가 바뀌지 않은 delta는 기존 검증 결과를 재사용합니다.

정기 게시의 원본·명령·권한·generation 전환은 [게시 가이드](../operations/book-metadata-publishing.md)가 담당합니다. file_check의 DB/crawler를 Web Reader 요청 API에서 변경하지 않습니다.

마이페이지 서버는 요청 수집 문서에서 이미 게시된 작품으로 연결되는 결과만 인스턴스 내에서 60초간 재사용합니다. 일치하는 작품이 없으면 15초간 재사용하며, 오류나 모호한 결과는 완료 후 보관하지 않습니다. 평가와 위시리스트 변경 대상을 별칭으로 확인할 때는 요청 수집 문서를 다시 읽습니다.

## `POST /api/book-metadata/refresh`

Node runtime API이며 `Content-Type: application/json`과 `Authorization: Bearer <Firebase ID token>`이 필요합니다. 서버는 revoked token도 검증합니다. 본문은 추가 키 없이 `{"fileName":"<도서 파일명>"}`만 받습니다. 서버가 alias/canonical key를 계산하므로 client가 UID·alias·임의 원격 URL을 선택하지 않습니다.

응답에는 `status`와 결과가 있을 때 `document`, `generation`, `cached`가 들어갑니다.

| HTTP | 의미와 다음 행동 |
| --- | --- |
| 200 | `ready`/`not-found`/`ambiguous`/`error` 등 document의 실제 상태 확인; HTTP 성공만으로 정보 존재를 판정하지 않음 |
| 202 | `busy`; 다른 요청이 진행 중이므로 UI에서 완료 상태를 다시 확인 |
| 400/413/415 | 본문/schema·크기·content type 오류 수정 |
| 401 | 유효한 Firebase 로그인/ID token 필요 |
| 429 | `quota` 또는 `cooldown`; 즉시 반복 요청하지 않음 |
| 502 | 수집/게시 복구 실패; 기존 정보 보존 후 재시도 가능 여부 표시 |

UID별 일일 quota, alias별 lease/cooldown과 유효 캐시로 중복 수집을 제어합니다. 트랜잭션에서 저장된 수집 결과가 유효하면 lease와 quota 문서 조회를 건너뜁니다. 진행 중인 요청을 기다리는 경우 유효 기간·제목·크롤러 버전이 맞고 게시까지 끝난 결과를 재사용합니다. 대기 중 같은 요청 조건의 새 수집 오류가 저장되면 해당 오류를 전달합니다. 요청/응답 크기·시간·기간 수치는 [config.ts](../../src/server/bookMetadata/config.ts)의 `BOOK_METADATA_LIMITS`가 기준입니다. `publishPending`이 남은 캐시 요청은 delta 게시 복구를 시도합니다. immutable 문서를 확인한 뒤, 게시 대상 원본이 동일한 경우에만 같은 트랜잭션에서 manifest 전환과 `publishPending` 해제를 수행합니다.

서버의 Firebase Admin 설정은 [개발 가이드](../development/setup-and-checks.md)에 있습니다. 선택적 `NOVELPIA_EMAIL`/`NOVELPIA_PASSWORD`는 요청 수명 동안 인증 session을 제공하며 클라이언트에 노출하지 않습니다. 설정 없음·로그인 제한·제공자 접근 실패와 정상적인 not-found를 구분합니다.

## `POST /api/book-cover/source`

JSON 본문 `{"url":"<허용된 HTTPS 이미지 URL>"}`을 받아 이미지 bytes를 반환합니다. Firebase ID token을 요구하지 않지만 [bookCoverProxy.ts](../../src/server/bookCoverProxy.ts)의 호스트 allowlist와 URL 규칙을 적용합니다. redirect마다 허용 여부를 다시 확인하며 크기/시간을 제한하고 실제 이미지 signature를 판별합니다.

도서 상세 또는 서재 도서 정보창에서 표지를 확대할 때 원본 주소가 있으면 요청 본문에 `temporary: true`를 지정해 `private, no-store`로 받습니다. 확대용 이미지는 기기 저장소에 쓰지 않고 창을 닫을 때 임시 URL을 해제합니다.

잘못된 요청/URL은 400, 과대 요청/응답은 413, content type/비이미지 payload는 415, 원격 실패는 502, timeout은 504입니다. 성공 응답에는 `private` cache control과 `nosniff`가 있으며 Service Worker의 공용 cache에 넣지 않습니다. 허용 도메인을 임의 URL 프록시로 넓히지 않습니다.

## 코드와 검증

- API: [refresh/route.ts](../../src/app/api/book-metadata/refresh/route.ts), [source/route.ts](../../src/app/api/book-cover/source/route.ts)
- 서버: `requestSchema`, `crawlers`, `store`, `boundedFetch`, `firebaseAdmin`
- 클라이언트: `publicBookMetadata`, `publicBookCatalog`, `publicBookCatalogDelta`, `usePublicBookCatalog`, `BookInfoModal`, `metadataBookCover`
- 검증: `test:shelf`, `test:formats`, `test:publisher`, `test:rules`. fixture/emulator 검사로 실제 플랫폼·배포 secret·브라우저 사용 확인을 대체하지 않습니다. 남은 수용 확인은 [TODO](../TODO.md)에 있습니다.
