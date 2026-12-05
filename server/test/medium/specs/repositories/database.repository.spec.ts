import { Kysely, sql } from 'kysely';
import { DatabaseExtension, VectorIndex } from 'src/enum.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { getKyselyDB } from 'test/utils.js';

let db: Kysely<DB>;
let sut: DatabaseRepository;

const randomVector = () => `[${Array.from({ length: 512 }, () => Math.random() - 0.5).join(',')}]`;

const insertRandomEmbeddings = (count: number) =>
  sql`
    INSERT INTO smart_search ("assetId", embedding)
    SELECT gen_random_uuid(), (SELECT array_agg(random() - 0.5)::real[] FROM generate_series(1, 512 + g * 0))::vector
    FROM generate_series(1, ${sql.lit(count)}) g
  `.execute(db);

const insertedSinceBuild = async () => {
  const { rows } = await sql<{
    inserted: string;
  }>`SELECT inserted_since_build AS inserted FROM pinecone.index_drift('clip_index'::regclass)`.execute(db);
  return Number(rows[0].inserted);
};

beforeAll(async () => {
  db = await getKyselyDB();
  sut = new DatabaseRepository(db, LoggingRepository.create(), new ConfigRepository());
  await sql`ALTER TABLE smart_search DROP CONSTRAINT IF EXISTS "smart_search_assetId_fkey"`.execute(db);
});

describe(DatabaseRepository.name, () => {
  describe('pg_pinecone', () => {
    it('should create pinecone indexes over vector columns', async () => {
      await expect(sut.getVectorExtension()).resolves.toBe(DatabaseExtension.Pinecone);

      const { rows: indexes } = await sql<{ indexname: string; indexdef: string }>`
        SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('clip_index', 'face_index') ORDER BY indexname
      `.execute(db);
      expect(indexes).toEqual([
        { indexname: 'clip_index', indexdef: expect.stringContaining('USING pinecone (embedding vector_cosine_ops)') },
        { indexname: 'face_index', indexdef: expect.stringContaining('USING pinecone (embedding vector_cosine_ops)') },
      ]);

      const { rows: columns } = await sql<{ table: string; type: string }>`
        SELECT c.relname AS table, format_type(a.atttypid, a.atttypmod) AS type
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        WHERE c.relname IN ('smart_search', 'face_search') AND a.attname = 'embedding'
        ORDER BY c.relname
      `.execute(db);
      expect(columns).toEqual([
        { table: 'face_search', type: 'vector(512)' },
        { table: 'smart_search', type: 'vector(512)' },
      ]);
    });

    it('should not rebuild an index below the row threshold', async () => {
      await insertRandomEmbeddings(100);

      await sut.reindexVectorsIfNeeded([VectorIndex.Clip]);

      await expect(insertedSinceBuild()).resolves.toBe(100);
    });

    it('should rebuild an index once the table is large enough and has drifted', async () => {
      await insertRandomEmbeddings(12_000);
      await expect(insertedSinceBuild()).resolves.toBe(12_100);

      await sut.reindexVectorsIfNeeded([VectorIndex.Clip]);

      await expect(insertedSinceBuild()).resolves.toBe(0);
    });

    it('should schedule drift maintenance for both indexes', async () => {
      await sut.reindexVectorsIfNeeded([VectorIndex.Clip, VectorIndex.Face]);

      const { rows } = await sql<{ indexName: string; driftThreshold: number }>`
        SELECT index_name AS "indexName", drift_threshold AS "driftThreshold"
        FROM pinecone.maintenance_status() WHERE index_name NOT LIKE '<dropped:%' ORDER BY index_name
      `.execute(db);
      expect(rows).toEqual([
        { indexName: expect.stringMatching(/clip_index$/), driftThreshold: 0.2 },
        { indexName: expect.stringMatching(/face_index$/), driftThreshold: 0.2 },
      ]);
    });

    it('should keep embeddings inline instead of in TOAST', async () => {
      const { rows } = await sql<{ toastBytes: string }>`
        SELECT pg_relation_size(reltoastrelid) AS "toastBytes" FROM pg_class WHERE relname = 'smart_search'
      `.execute(db);
      expect(Number(rows[0].toastBytes)).toBe(0);
    });

    it('should search with the clustered index', async () => {
      await sql`ANALYZE smart_search`.execute(db);

      await db.connection().execute(async (connection) => {
        await sql`SET enable_seqscan = off`.execute(connection);
        const query = sql`SELECT "assetId" FROM smart_search ORDER BY embedding <=> ${randomVector()}::vector LIMIT 10`;

        const { rows: plan } = await sql<{ 'QUERY PLAN': string }>`EXPLAIN ${query}`.execute(connection);
        expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain('Index Scan using clip_index');

        const { rows } = await query.execute(connection);
        expect(rows).toHaveLength(10);

        const { rows: mode } = await sql<{ mode: string }>`SELECT pinecone.last_scan_mode() AS mode`.execute(
          connection,
        );
        expect(mode[0].mode).toBe('h');
      });
    });
  });
});
