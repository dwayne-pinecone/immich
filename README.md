> [!IMPORTANT]
> **This is an unofficial fork of [Immich](https://github.com/immich-app/immich) that runs its vector search on [pg_pinecone](https://github.com/pinecone-io/pg_pinecone) instead of pgvector.**
> It is a one-off demonstration of Immich on pg_pinecone, not a supported Immich release. The Immich team doesn't maintain or support it, so please don't report its issues upstream. The original Immich README follows the pg_pinecone section below.

## pg_pinecone in this fork

Immich uses vector search for smart search (by text, and **View similar photos**), facial recognition, sorting people by similarity, and duplicate detection. Upstream Immich runs those searches on pgvector or VectorChord. This fork runs them on pg_pinecone's native engine, which is Pinecone's vector search engine running inside Postgres.

### Why replace pgvector with pg_pinecone

| | This fork: pg_pinecone native engine | Upstream: pgvector HNSW |
|---|---|---|
| Where search runs | Pinecone's search engine, inside Postgres. No API key, no network calls, no extra service. | Inside Postgres. |
| Index size, 1M × 768-d vectors | 136 MB | 2.0 GB (16-bit vectors), 4.1 GB (32-bit vectors) |
| Median latency at recall@10 of 0.99, one client | 2.3 ms | 4.5 ms (16-bit), 6.5 ms (32-bit) |
| How recall is set | Each index measures its own probe count and rescore pool when it is built, to reach a target recall (0.95 by default). | `ef_search` tuned by hand. |
| SQL | Same `vector` type and `<=>` operator, so Immich's search queries are unchanged. | `vector` / `halfvec` and `<=>` |
| Growth path | Can move a table's search to a Pinecone serverless index, or filter inside the search on a key such as a user ID, without changing queries. This fork doesn't use either feature yet. | One Postgres server. |

The fork changes about a dozen files.

The benchmark figures come from pg_pinecone's own [benchmark report](https://github.com/pinecone-io/pg_pinecone/blob/main/bench/vector/REPORT-halfvec.md). That run used pg_pinecone 0.10.0, 1 million text embeddings with L2 distance, and one AWS server, not Immich data. This fork runs pg_pinecone 0.13.0.

### What this fork has measured

On a local development stack with 32,707 photos (2,707 personal photos plus 30,000 from the [COCO](https://cocodataset.org) dataset) and 25,912 detected faces:

- Every photo and face embedding went into a pg_pinecone index, and neither the server nor the Postgres logs recorded a pg_pinecone error.
- At server startup both indexes rebuilt as clustered indexes in under 10 seconds and calibrated themselves above the 0.95 recall target without tuning. Smart search, facial recognition, and duplicate detection all run through them.

A benchmark on copies of the same embeddings (100 held-out queries, top 10, against an exact search):

| Data | Engine | Recall@10 | Median latency | Index size | Build time |
|---|---|---|---|---|---|
| Photos, 32,607 × 768 | pg_pinecone native | 0.980 | 0.13 ms | 5.4 MB | 1.7 s |
| | pgvector HNSW, `ef_search` 40 (Immich's setting) | 1.000 | 0.29 ms | 127 MB | 23.3 s |
| Faces, 25,812 × 512 | pg_pinecone native | 0.956 | 0.49 ms | 3.2 MB | 0.9 s |
| | pgvector HNSW, `ef_search` 40 (Immich's setting) | 0.790 | 0.58 ms | 67 MB | 17.3 s |
| | pgvector HNSW, `ef_search` 100 | 0.913 | 1.45 ms | 67 MB | (same index) |

The HNSW indexes in this benchmark store 32-bit vectors; upstream Immich's 16-bit `halfvec` HNSW index would be about half that size. The pg_pinecone indexes are still more than 10 times smaller. Facial recognition uses the 3 nearest faces, so the face recall gap matters: missed neighbors can split one person into several.

### Trade-offs

- Embeddings are stored as 32-bit `vector` instead of Immich's 16-bit `halfvec`, because pg_pinecone has no `halfvec` operator class. That costs about 350 MB more per 100,000 photos, with no change in search quality.
- pg_pinecone needs PostgreSQL 17 or 18, and Immich's bundled database image is PostgreSQL 14. An existing install needs a major-version upgrade first.
- A native index built on fewer than 10,000 rows scans every row. This fork rebuilds the index at server startup once its table has at least 10,000 rows and 20% of them arrived after the last build.

### What changed

- `DB_VECTOR_EXTENSION=pinecone` selects pg_pinecone. pgvector and VectorChord still work.
- Indexes are built with `CREATE INDEX ... USING pinecone (embedding vector_cosine_ops) WITH (mode = 'local')`.
- At startup the server installs pgvector before pg_pinecone, and it never drops pgvector while pg_pinecone is in use.
- The development stack (`docker/docker-compose.dev.yml`) and the server's medium tests use the `pineconeteam/pg_pinecone:0.13.0-pg17` image.
- A new medium test, `server/test/medium/specs/repositories/database.repository.spec.ts`, runs against a real pg_pinecone database. It checks the index and column types, the startup rebuild, inline storage, and clustered index scans.

### Running it

Start the development stack as upstream Immich documents it (`mise run //:dev`). It uses the pg_pinecone database image and sets `DB_VECTOR_EXTENSION=pinecone` for the server.

The production compose files (`docker/docker-compose.yml` and the others) still use Immich's PostgreSQL 14 image. To try pg_pinecone there, change the database image to `pineconeteam/pg_pinecone:0.13.0-pg17` and add `DB_VECTOR_EXTENSION=pinecone` to the server's environment. Start from a new database, or move an existing one to PostgreSQL 17 with `pg_dump` and `pg_restore`. Only the development stack has been tested.

---

<p align="center"> 
  <br/>
  <a href="https://opensource.org/license/agpl-v3"><img src="https://img.shields.io/badge/License-AGPL_v3-blue.svg?color=3F51B5&style=for-the-badge&label=License&logoColor=000000&labelColor=ececec" alt="License: AGPLv3"></a>
  <a href="https://discord.immich.app">
    <img src="https://img.shields.io/discord/979116623879368755.svg?label=Discord&logo=Discord&style=for-the-badge&logoColor=000000&labelColor=ececec" alt="Discord"/>
  </a>
  <br/>
  <br/>
</p>

<p align="center">
  <picture>
    <img
      src="design/immich-logo-stacked-light.svg"
      alt="Immich Logo"
      width="300"
    />
  </picture>
</p>
<h3 align="center">High performance self-hosted photo and video management solution</h3>
<br/>
<a href="https://immich.app">
<img src="design/immich-screenshots.png" title="Main Screenshot">
</a>
<br/>

<p align="center">
  <a href="readme_i18n/README_ca_ES.md">Català</a>
  <a href="readme_i18n/README_es_ES.md">Español</a>
  <a href="readme_i18n/README_fr_FR.md">Français</a>
  <a href="readme_i18n/README_it_IT.md">Italiano</a>
  <a href="readme_i18n/README_ja_JP.md">日本語</a>
  <a href="readme_i18n/README_ko_KR.md">한국어</a>
  <a href="readme_i18n/README_de_DE.md">Deutsch</a>
  <a href="readme_i18n/README_nl_NL.md">Nederlands</a>
  <a href="readme_i18n/README_tr_TR.md">Türkçe</a>
  <a href="readme_i18n/README_zh_CN.md">简体中文</a>
  <a href="readme_i18n/README_zh_TW.md">正體中文</a>
  <a href="readme_i18n/README_uk_UA.md">Українська</a>
  <a href="readme_i18n/README_ru_RU.md">Русский</a>
  <a href="readme_i18n/README_bg_BG.md">Български</a>
  <a href="readme_i18n/README_pl_PL.md">Polski</a>
  <a href="readme_i18n/README_pt_BR.md">Português Brasileiro</a>
  <a href="readme_i18n/README_sv_SE.md">Svenska</a>
  <a href="readme_i18n/README_ar_JO.md">العربية</a>
  <a href="readme_i18n/README_vi_VN.md">Tiếng Việt</a>
  <a href="readme_i18n/README_th_TH.md">ภาษาไทย</a>
  <a href="readme_i18n/README_ml_IN.md">മലയാളം</a>
</p>


> [!WARNING]
> ⚠️ Always follow [3-2-1](https://www.backblaze.com/blog/the-3-2-1-backup-strategy/) backup plan for your precious photos and videos!
> 
 

> [!NOTE]
> You can find the main documentation, including installation guides, at https://immich.app/.

## Links

- [Documentation](https://docs.immich.app/)
- [About](https://docs.immich.app/overview/introduction)
- [Installation](https://docs.immich.app/install/requirements)
- [Roadmap](https://immich.app/roadmap)
- [Demo](#demo)
- [Features](#features)
- [Translations](https://docs.immich.app/developer/translations)
- [Contributing](https://docs.immich.app/overview/support-the-project)

## Demo

Access the demo [here](https://demo.immich.app). For the mobile app, you can use `https://demo.immich.app` for the `Server Endpoint URL`.

### Login credentials

| Email           | Password |
| --------------- | -------- |
| demo@immich.app | demo     |

## Features

| Features                                     | Mobile | Web |
| :------------------------------------------- | ------ | --- |
| Upload and view videos and photos            | Yes    | Yes |
| Auto backup when the app is opened           | Yes    | N/A |
| Prevent duplication of assets                | Yes    | Yes |
| Selective album(s) for backup                | Yes    | N/A |
| Download photos and videos to local device   | Yes    | Yes |
| Multi-user support                           | Yes    | Yes |
| Album and Shared albums                      | Yes    | Yes |
| Scrubbable/draggable scrollbar               | Yes    | Yes |
| Support raw formats                          | Yes    | Yes |
| Metadata view (EXIF, map)                    | Yes    | Yes |
| Search by metadata, objects, faces, and CLIP | Yes    | Yes |
| Administrative functions (user management)   | No     | Yes |
| Background backup                            | Yes    | N/A |
| Virtual scroll                               | Yes    | Yes |
| OAuth support                                | Yes    | Yes |
| API Keys                                     | N/A    | Yes |
| LivePhoto/MotionPhoto backup and playback    | Yes    | Yes |
| Support 360 degree image display             | No     | Yes |
| User-defined storage structure               | Yes    | Yes |
| Public Sharing                               | Yes    | Yes |
| Archive and Favorites                        | Yes    | Yes |
| Global Map                                   | Yes    | Yes |
| Partner Sharing                              | Yes    | Yes |
| Facial recognition and clustering            | Yes    | Yes |
| Memories (x years ago)                       | Yes    | Yes |
| Offline support                              | Yes    | No  |
| Read-only gallery                            | Yes    | Yes |
| Stacked Photos                               | Yes    | Yes |
| Tags                                         | No     | Yes |
| Folder View                                  | Yes    | Yes |

## Translations

Read more about translations [here](https://docs.immich.app/developer/translations).

<a href="https://hosted.weblate.org/engage/immich/">
<img src="https://hosted.weblate.org/widget/immich/immich/multi-auto.svg" alt="Translation status" />
</a>

## Repository activity

![Activities](https://repobeats.axiom.co/api/embed/9e86d9dc3ddd137161f2f6d2e758d7863b1789cb.svg "Repobeats analytics image")

## Contributors

<a href="https://github.com/immich-app/immich/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=immich-app/immich" width="100%"/>
</a>
