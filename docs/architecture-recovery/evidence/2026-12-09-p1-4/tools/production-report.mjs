/* 只读盘点生产库的模型迁移报告；不打开写事务，不修改生产库。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createSealer } from '../../../../../studio/db.mjs';
import { modelMigrationApi } from '../../../../../studio/modelMigration.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const runtime = process.env.PROD_RUNTIME ?? 'E:\\抖音流水线\\.studio-runtime';
const db = new DatabaseSync(join(runtime, 'studio.sqlite'), { readOnly: true });
const key = readFileSync(join(runtime, 'settings.key'), 'utf8').trim();
const sealer = createSealer(Buffer.from(key, 'hex'));
const response = modelMigrationApi('GET', '/api/model-migration/report', undefined, { db, sealer });
const evidence = { generatedAt: new Date().toISOString(), runtime, readOnly: true, report: response.body };
writeFileSync(join(here, '..', 'migration-report-production.json'), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({
  inventory: response.body.inventory,
  legacySources: response.body.legacySources.length,
  jobsWithoutSnapshot: response.body.jobsWithoutSnapshot.length,
  rolesWithoutBinding: response.body.rolesWithoutBinding,
}, null, 2));
